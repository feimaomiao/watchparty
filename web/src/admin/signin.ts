import { createStore, type Readable } from '../ui/store.ts';
import { adminPath, here } from './path.ts';
import { ADMIN_MARK, keepSignIn } from '../shared/sign-in.ts';
import { homeToken, openSession } from './session.ts';

export interface SignInState {
  readonly note: string;
  readonly bad: boolean;
  readonly asking: boolean;
  readonly quick: boolean;
  readonly busy: boolean;
  readonly at: { readonly field: 'name' | 'password'; readonly select?: boolean } | null;
}

export interface SignIn {
  readonly store: Readable<SignInState>;
  readonly start: () => Promise<void>;
  readonly submit: (name: string, password: string) => Promise<void>;
  readonly quickConnect: () => void;
}

function mark(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {}
}
function gotIn(): number {
  try {
    const at = Number(sessionStorage.getItem('wp_admin_in')) || 0;
    sessionStorage.removeItem('wp_admin_in');
    return at;
  } catch {
    return 0;
  }
}

/**
 * A navigation of this page's own sends the session's cookie even when a link on another site led here. To the same
 * address with a #page a browser only scrolls and loads nothing, so the #page is kept aside.
 */
function enter() {
  mark('wp_admin_in', String(Date.now()));
  if (location.hash) mark('wp_admin_at', location.hash);
  location.replace(here() + location.search);
}

export function createSignIn({ jellyfin, quick }: { jellyfin: boolean; quick: boolean }): SignIn {
  const path = adminPath();
  const store = createStore<SignInState>({
    note: '',
    bad: false,
    asking: false,
    quick: false,
    busy: false,
    at: null
  });
  const say = (note: string, bad = false) => store.set({ note, bad });
  const ask = (note: string, bad = false, known = false) =>
    store.set({ note, bad, asking: true, quick: quick && !known, at: { field: jellyfin ? 'name' : 'password' } });

  const live = () =>
    fetch(path + '/session', { cache: 'no-store' }).then(
      r => r.ok,
      () => false
    );

  return {
    store,
    async start() {
      if (Date.now() - gotIn() < 15000)
        return ask("Signed in, but this browser didn't keep it. Are cookies blocked for this site?", true);
      const token = homeToken();
      say('Signing in…');
      if (await live()) return enter();
      if (!token || !jellyfin) return ask('');
      const r = await openSession(path, { token }).catch(() => null);
      if (r?.ok) return enter();
      if (r?.status === 403)
        return ask("The Jellyfin account signed in on this site isn't an administrator. Sign in as one:", false, true);
      if (r?.status === 503)
        return ask("Jellyfin can't be reached to check your sign-in. Try again in a moment.", true, true);
      if (r?.status === 401) keepSignIn(null);
      ask('');
    },
    async submit(typed, password) {
      const name = jellyfin ? typed.trim() : '';
      if (store.get().busy) return;
      if (jellyfin && !name) {
        say('Enter your Jellyfin user name.', true);
        return store.set({ at: { field: 'name' } });
      }
      if (!password) {
        say('Enter your password.', true);
        return store.set({ at: { field: 'password' } });
      }
      store.set({ busy: true });
      say('Signing in…');
      const r = await openSession(path, { name, password }).catch(() => null);
      if (r?.ok) return enter();
      store.set({ busy: false });
      if (!r) return say("The server can't be reached.", true);
      if (r.status === 429)
        return say(`Too many wrong sign-ins: try again in ${r.headers.get('Retry-After') || 'a few'} s.`, true);
      if (r.status === 503) return say("Jellyfin can't be reached to check this sign-in. Try again in a moment.", true);
      say(jellyfin ? "That isn't a Jellyfin administrator's name and password." : 'Wrong password.', true);
      store.set({ at: { field: 'password', select: true } });
    },
    quickConnect() {
      mark(ADMIN_MARK, JSON.stringify({ t: Date.now(), at: location.hash }));
      location.href = path.replace(/\/admin$/, '') + '/';
    }
  };
}
