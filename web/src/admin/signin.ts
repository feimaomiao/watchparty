// The way into /admin for a browser that isn't signed in. In order: a session it already holds (a link on another site
// arrives without its cookie); the Jellyfin sign-in it has on this site, so an administrator signed in on the
// home page is in at once; then the form.
import { createStore, type Readable } from '../ui/store.ts';
import { adminPath, here } from './path.ts';
import { ADMIN_MARK, keepSignIn } from '../shared/sign-in.ts';
import { homeToken, openSession } from './session.ts';

export interface SignInState {
  readonly note: string;
  readonly bad: boolean;
  /** The form is there: nobody could be signed in without asking. */
  readonly asking: boolean;
  /** Use Quick Connect is offered. */
  readonly quick: boolean;
  readonly busy: boolean;
  /** Where to type next: a new object each time. */
  readonly at: { readonly field: 'name' | 'password'; readonly select?: boolean } | null;
}

export interface SignIn {
  readonly store: Readable<SignInState>;
  /** Tries what this browser has, and asks if that isn't enough. */
  readonly start: () => Promise<void>;
  readonly submit: (name: string, password: string) => Promise<void>;
  readonly quickConnect: () => void;
}

/** What this tab keeps for the next page. A browser that keeps nothing only shows a page less exactly. */
function mark(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {}
}
/** When it last got in, once: 0 for never. */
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
 * In: this address again, now with the session. A navigation of this page's own, so the cookie goes with it even
 * when the way here was a link on another site; and without the #page, which is kept aside for the admin page to put
 * back (to the same address WITH one, a browser only scrolls: it loads nothing). Back on the sign-in page straight
 * after, the browser did not keep the session: `start` says so, instead of going round.
 */
function enter() {
  mark('wp_admin_in', String(Date.now()));
  if (location.hash) mark('wp_admin_at', location.hash);
  location.replace(here() + location.search);
}

/** `jellyfin`: Jellyfin's administrators sign in, else the admin password. `quick`: Quick Connect works here. */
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
  // `known`: this browser is signed in as somebody (the home page would not ask again)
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
      // (that sign-in has ended. Forgotten here as the home page would, so Quick Connect asks afresh)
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
      if (r?.ok) return enter(); // (still busy: this page is going)
      store.set({ busy: false });
      if (!r) return say("The server can't be reached.", true);
      if (r.status === 429)
        return say(`Too many wrong sign-ins: try again in ${r.headers.get('Retry-After') || 'a few'} s.`, true);
      if (r.status === 503) return say("Jellyfin can't be reached to check this sign-in. Try again in a moment.", true);
      say(jellyfin ? "That isn't a Jellyfin administrator's name and password." : 'Wrong password.', true);
      store.set({ at: { field: 'password', select: true } });
    },
    // the home page's own sign-in (room/page/signin.ts: the code, the wait, the browser's own token), which brings the tab
    // back here once it is done (this mark; backToAdmin there)
    quickConnect() {
      mark(ADMIN_MARK, JSON.stringify({ t: Date.now(), at: location.hash }));
      location.href = path.replace(/\/admin$/, '') + '/';
    }
  };
}
