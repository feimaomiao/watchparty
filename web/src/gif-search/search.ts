// The GIF search: what is asked of whom, and what there is to show, the same in both places that show it. KLIPY's rules
// want each search to come from the viewer's own browser, so this one asks it, with the host's app key. The server hands
// that to people in the room (watchparty/room/gifsearch.py). It stays in a variable here: never on window, in the page,
// in storage or in an error's text. KLIPY is told the words, the page of results and the room's filter, and nothing of
// who asks.
import { shape, text } from '../shared/shape.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { answerOf, searchUrl, type Answer, type Found, type Refusal } from './klipy.ts';

type NoAnswer = { say: Refusal | 'off' | 'signedout' | 'server' };
/** What it is doing, or why there is nothing; '' for neither. */
type Say = NoAnswer['say'] | '' | 'busy' | 'filter';

/** A search, and what it has found. */
export interface SearchShown {
  readonly on: boolean; // the server has a key
  readonly run: number; // another one: another search
  readonly q: string;
  readonly filter: string; // '': nothing was asked yet
  readonly page: number; // how many pages of it there are
  readonly items: readonly Found[];
  readonly more: boolean;
  readonly say: Say;
}
export interface GifSearch {
  store: Readable<SearchShown>;
  search: (words: string) => void;
  /** The next page of it. */
  next: () => void;
  /** The server's search: which key it has, none for no search (`joined`, `gif-search`). */
  keyIs: (id: string | null | undefined) => void;
  /** The room's filter (`joined`, `room-meta`). */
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
/** What is said under what was found. */
export function sayOf(at: Pick<SearchShown, 'q' | 'filter' | 'items' | 'say'>): string {
  if (at.say || !at.filter) return SAY[at.say];
  return at.items.length ? '' : `KLIPY found nothing for “${at.q}”.`;
}

const readKey = shape({ key: text, id: text }, {});
const FILTER = 'medium'; // (party.py GIF_FILTER: the default isn't sent)

/** askKey: the server's answer to who may have the key. fetch: KLIPY's. */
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
  let key = '', // the host's
    keyId: string | null = null, // which one
    serverKey: string | null = null, // which one the server has now; null: no search
    roomFilter = '',
    asking = 0, // goes up with each question: an answer to an older one is dropped
    stop: AbortController | null = null; // what ends the request that is out
  const answers = new Map<string, Answer>(); // KLIPY's, for this page's life, by filter, page and words

  /** Nothing found (yet) for `q`. */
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

  /** The one this page has, or the server's. */
  async function theKey(): Promise<{ key: string } | NoAnswer> {
    const id = serverKey;
    if (!id) return { say: 'off' };
    if (key) return { key };
    const r = await askKey();
    if (!r.ok) return { say: r.status === 404 ? 'off' : r.status === 401 ? 'signedout' : 'server' };
    const got = readKey(await r.json());
    if (!got) return { say: 'server' };
    // (it changed while this was on its way, and this is not the new one)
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
  // A key KLIPY refuses is dropped, and the server asked once more: it may have a new one that this page hasn't heard
  // of. refused: the one that was.
  async function ask(my: number, at: SearchShown, page: number, refused?: string): Promise<Answer | NoAnswer> {
    const got = await theKey();
    if (!('key' in got)) return got;
    if (my !== asking) return { say: 'server' }; // (nobody hears it)
    if (got.key === refused) {
      forgetKey();
      return { say: 'refused' };
    }
    const a = await askKlipy(got.key, at, page);
    if (my !== asking || 'items' in a || a.say !== 'refused') return a;
    forgetKey();
    return ask(my, at, page, got.key);
  }
  /** The next page of what is shown. */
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
    // (never the error itself: it could name the address, and the key is in it)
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
    // (what was found with another goes, and so does what is on its way)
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
