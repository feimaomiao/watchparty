import { codeOf } from '../shared/errors.ts';
import { cleanNick, validColor } from '../shared/person.ts';
import type { OwnGif } from '../shared/protocol.gen.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { profileOf, type Api, type ProfileAnswer } from './api.ts';

export const FIRST_COLOR = '#5b9cff';

export interface ProfileState {
  readonly user: string;
  readonly nick: string;
  readonly color: string;
  readonly pic: string;
  readonly asked: string | null;
  readonly note: string;
}
export interface Profile {
  readonly store: Readable<ProfileState>;
  readonly load: () => void;
  readonly rename: (typed: string) => void;
  readonly recolor: (hex: string) => void;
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
  signedOut: () => void;
}): Profile & { readonly start: (account: string) => void } {
  const store = createStore<ProfileState>({ user: '', nick: '', color: '', pic: '', asked: null, note: '' });
  let seq = 0,
    sending = 0,
    crossed = false;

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
  function wasAuth(e: unknown) {
    if (codeOf(e) !== 'auth') return false;
    signedOut();
    return true;
  }
  async function load() {
    if (sending) return;
    const my = ++seq;
    try {
      const p = profileOf(await api('GET', '/profile'));
      if (my === seq) got(p);
    } catch {
      if (my === seq) store.set({ asked: null });
    }
  }
  async function send(change: Promise<unknown>, failed: (e: unknown) => string): Promise<boolean> {
    seq++;
    crossed = sending++ > 0 || crossed;
    let answer: ProfileAnswer | null = null;
    try {
      answer = profileOf(await change);
    } catch (e) {
      if (!wasAuth(e)) store.set({ note: failed(e) });
    }
    if (--sending) return !!answer;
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
