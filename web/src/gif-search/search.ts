// KLIPY's rules want each search to come from the viewer's own browser.
import { shape, text } from '../shared/shape.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { answerOf, searchUrl, type Answer, type Found, type Refusal } from './klipy.ts';

type NoAnswer = { say: Refusal | 'off' | 'signedout' | 'server' };
type Say = NoAnswer['say'] | '' | 'busy' | 'filter';

export interface SearchShown {
  readonly on: boolean;
  readonly run: number;
  readonly q: string;
  readonly filter: string;
  readonly page: number;
  readonly items: readonly Found[];
  readonly more: boolean;
  readonly say: Say;
}
export interface GifSearch {
  store: Readable<SearchShown>;
  search: (words: string) => void;
  next: () => void;
  keyIs: (id: string | null | undefined) => void;
  filterIs: (filter: string | null | undefined) => void;
}

const SAY: Readonly<Record<Say, string>> = {
  '': 'KLIPY sees what you search for and your IP address.',
  busy: 'Searching…',
  many: 'This server has used up its searches for now. Try again later.',
  refused: "KLIPY refused this server's key. Whoever runs the server can set another.",
  away: "Can't reach KLIPY. Check your connection or your ad blocker, and try again.",
  server: "Can't reach the server. Try again in a moment.",
  signedout: 'You are signed out. Reload the page to sign in again.',
  off: 'GIF search was turned off on this server.',
  filter: "The room's GIF filter changed. Search again."
};
export function sayOf(at: Pick<SearchShown, 'q' | 'filter' | 'items' | 'say'>): string {
  if (at.say || !at.filter) return SAY[at.say];
  return at.items.length ? '' : `KLIPY found nothing for “${at.q}”.`;
}

const readKey = shape({ key: text, id: text }, {});
const FILTER = 'medium';

export function createSearch(askKey: () => Promise<Response>, fetch: typeof window.fetch): GifSearch {
  const store = createStore<SearchShown>({
    on: false,
    run: 0,
    q: '',
    filter: '',
    page: 0,
    items: [],
    more: false,
    say: ''
  });
  let key = '',
    keyId: string | null = null,
    serverKey: string | null = null,
    roomFilter = '',
    asking = 0,
    stop: AbortController | null = null;
  const answers = new Map<string, Answer>();

  const fresh = (say: Say, q: string, filter = ''): void =>
    store.set({ on: serverKey !== null, run: store.get().run + 1, q, filter, page: 0, items: [], more: false, say });
  function forgetKey(): void {
    key = '';
    keyId = null;
  }
  function cancel(): void {
    asking++;
    stop?.abort();
    stop = null;
  }

  async function theKey(): Promise<{ key: string } | NoAnswer> {
    const id = serverKey;
    if (!id) return { say: 'off' };
    if (key) return { key };
    const r = await askKey();
    if (!r.ok) return { say: r.status === 404 ? 'off' : r.status === 401 ? 'signedout' : 'server' };
    const got = readKey(await r.json());
    if (!got) return { say: 'server' };
    if (serverKey !== id && serverKey !== got.id) return theKey();
    key = got.key;
    keyId = got.id;
    return { key };
  }
  async function askKlipy(k: string, at: SearchShown, page: number): Promise<Answer | NoAnswer> {
    stop = new AbortController();
    let r: Response;
    try {
      r = await fetch(searchUrl(k, at.q, page, at.filter), {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: stop.signal
      });
    } catch {
      return { say: 'away' };
    }
    return answerOf(r.status, await r.json().catch(() => null));
  }
  async function ask(my: number, at: SearchShown, page: number, refused?: string): Promise<Answer | NoAnswer> {
    const got = await theKey();
    if (!('key' in got)) return got;
    if (my !== asking) return { say: 'server' };
    if (got.key === refused) {
      forgetKey();
      return { say: 'refused' };
    }
    const a = await askKlipy(got.key, at, page);
    if (my !== asking || 'items' in a || a.say !== 'refused') return a;
    forgetKey();
    return ask(my, at, page, got.key);
  }
  function next(): void {
    const at = store.get();
    if (at.say === 'busy') return;
    const page = at.page + 1,
      my = ++asking,
      k = [at.filter, page, at.q].join(' ');
    function show(a: Answer | NoAnswer): void {
      if (my !== asking) return;
      stop = null;
      if ('say' in a) return store.set({ say: a.say });
      answers.set(k, a);
      store.set({ page, items: [...at.items, ...a.items], more: a.more, say: '' });
    }
    const had = answers.get(k);
    if (had) return show(had);
    store.set({ say: 'busy' });
    // (never the error itself: it could name the address, and KLIPY has the key in it)
    ask(my, at, page).then(show, () => show({ say: 'server' }));
  }
  return {
    store,
    next,
    search(words) {
      const q = words.trim(),
        at = store.get();
      if (!q || (at.say === 'busy' && at.q === q)) return;
      cancel();
      fresh('', q, roomFilter);
      next();
    },
    keyIs(id) {
      serverKey = id || null;
      if (serverKey !== keyId) forgetKey();
      const { q, say } = store.get();
      if (!serverKey) {
        cancel();
        fresh('off', q);
      } else if (say === 'off') fresh('', q);
      else store.set({ on: true });
    },
    filterIs(filter) {
      const now = filter || FILTER;
      if (now === roomFilter) return;
      roomFilter = now;
      const { q, filter: with_ } = store.get();
      if (!with_) return;
      cancel();
      fresh('filter', q);
    }
  };
}
