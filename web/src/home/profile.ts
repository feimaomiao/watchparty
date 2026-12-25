// You: the name, color and account picture this viewer has in every room (rooms.py /profile). What is shown is always the
// server's answer: it cuts names and lifts dark colors, so what is seen here is what everyone sees.
import { codeOf } from '../shared/errors.ts';
import { cleanNick, validColor } from '../shared/person.ts';
import type { OwnGif } from '../shared/protocol.gen.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { profileOf, type Api, type ProfileAnswer } from './api.ts';

/** What the browser's picker starts from, for someone with no color of their own. */
export const FIRST_COLOR = '#5b9cff';

export interface ProfileState {
  readonly user: string;
  readonly nick: string;
  /** '': a hue from the account's name. */
  readonly color: string;
  readonly pic: string;
  /** The name on its way to the server. */
  readonly asked: string | null;
  /** What went wrong. */
  readonly note: string;
}
export interface Profile {
  readonly store: Readable<ProfileState>;
  readonly load: () => void;
  readonly rename: (typed: string) => void;
  /** '': none of one's own. */
  readonly recolor: (hex: string) => void;
  /** null: none again. -> whether the server has it; what went wrong is in the note. */
  readonly sendPicture: (jpeg: Blob | null) => Promise<boolean>;
  readonly say: (note: string) => void;
}

export function createProfile({
  api,
  gotGifs,
  signedOut
}: {
  api: Api;
  gotGifs: (gifs: OwnGif[]) => void;
  /** The sign-in ran out. */
  signedOut: () => void;
}): Profile & { readonly start: (account: string) => void } {
  const store = createStore<ProfileState>({ user: '', nick: '', color: '', pic: '', asked: null, note: '' });
  let seq = 0, // a look that a change overtook is dropped: it may be from before it
    sending = 0, // changes on their way
    crossed = false; // more than one at once: which the server had first, no answer says

  function got(p: ProfileAnswer) {
    store.set({
      user: p.user || store.get().user,
      nick: p.nick ?? '',
      color: validColor(p.color).toLowerCase(),
      pic: p.pic ?? '',
      asked: null,
      note: ''
    });
    if (p.gifs) gotGifs(p.gifs);
  }
  /** -> whether it was only the sign-in, which is dealt with. */
  function wasAuth(e: unknown) {
    if (codeOf(e) !== 'auth') return false;
    signedOut();
    return true;
  }
  async function load() {
    if (sending) return; // (what it answers is the whole profile)
    const my = ++seq;
    try {
      const p = profileOf(await api('GET', '/profile'));
      if (my === seq) got(p);
    } catch {
      if (my === seq) store.set({ asked: null }); // (what was shown stays; opening Settings asks again)
    }
  }
  /** A change. `failed`: what is said when it didn't get there. -> whether the server has it */
  async function send(change: Promise<unknown>, failed: (e: unknown) => string): Promise<boolean> {
    seq++;
    crossed = sending++ > 0 || crossed;
    let answer: ProfileAnswer | null = null;
    try {
      answer = profileOf(await change);
    } catch (e) {
      if (!wasAuth(e)) store.set({ note: failed(e) });
    }
    if (--sending) return !!answer; // (the last one says how it is)
    if (crossed) {
      crossed = false;
      void load();
    } else if (answer) got(answer);
    else store.set({ asked: null });
    return !!answer;
  }
  const unreached = (what: string) => `Can't reach the server: your ${what} was not changed.`;
  return {
    store,
    /** `account`: the name until the server says who it takes this sign-in for. */
    start(account) {
      store.set({ user: account });
      void load();
    },
    load: () => void load(),
    rename(typed) {
      const nick = cleanNick(typed),
        now = store.get();
      if (nick === (now.asked ?? now.nick)) return;
      store.set({ asked: nick });
      void send(api('POST', '/profile', { nick }), () => unreached('name'));
    },
    recolor(hex) {
      const color = validColor(hex).toLowerCase();
      if (color !== store.get().color) void send(api('POST', '/profile', { color }), () => unreached('color'));
    },
    sendPicture: jpeg =>
      send(api(jpeg ? 'POST' : 'DELETE', '/profile/picture', jpeg ?? undefined), e =>
        codeOf(e) === 'http' ? "The server couldn't save that: your picture was not changed." : unreached('picture')
      ),
    say: note => store.set({ note })
  };
}
