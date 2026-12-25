// The calls going on, asked for again every 10 s.
import { thrown } from '../shared/errors.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { readCalls, type Calls } from './calls.ts';
import { adminPath } from './path.ts';
import type { Session } from './session.ts';

export interface CallsState {
  /** null: not asked yet. */
  readonly calls: Calls | null;
  readonly failed: string;
}

/** Asks now and every 10 s, until `stop`: after that the store stays as it is, whatever is still under way. */
export function watchCalls(session: Session): { readonly store: Readable<CallsState>; readonly stop: () => void } {
  const store = createStore<CallsState>({ calls: null, failed: '' });
  let on = true;
  const say = (now: Partial<CallsState>) => {
    if (on) store.set(now);
  };
  async function ask() {
    try {
      const r = await session.fetch(adminPath() + '/calls.json', { cache: 'no-store' });
      if (r.status === 401) throw new Error('your sign-in here ended: reload the page');
      if (!r.ok) throw new Error(String(r.status));
      const calls = readCalls(await r.json());
      if (!calls) throw new Error('not what was asked for');
      say({ calls, failed: '' });
    } catch (e) {
      say({ failed: thrown(e).message });
    }
  }
  void ask();
  const again = setInterval(() => void ask(), 10000);
  return {
    store,
    stop() {
      on = false;
      clearInterval(again);
    }
  };
}
