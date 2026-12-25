// The two sets of GIFs people add: where each is kept, and what is said of it.
import { readOwnGif, readRoomGif } from '../home/api.ts';
import type { RoomApp } from '../room/app.ts';
import { codeOf } from '../shared/errors.ts';
import type { Gif, OwnGif } from '../shared/protocol.gen.ts';
import type { Reader } from '../shared/shape.ts';
import type { Question } from '../ui/ask.ts';
import { mayRemove } from './names.ts';

export interface GifSet<G extends OwnGif> {
  box: string; // its list's, in Settings
  head: string;
  help: string;
  formName: string;
  /** Where its picture is. */
  src(g: G): string;
  under(g: G): string;
  /** What is asked before it goes. */
  sure(g: G): Question;
  may(g: G): boolean;
  /** Both fail with what the server's `whyNot` is made of. */
  add(name: string, file: File): Promise<G>;
  remove(g: G): Promise<unknown>;
}
/** What of the room's page they need. */
type Room = Pick<RoomApp, 'BASE' | 'roomId' | 'me' | 'roomMeta' | 'roomsApi'>;

/** What is the same for both. api: its routes; files: its pictures. */
function kept<G extends OwnGif>(R: Room, api: () => string, files: string, read: Reader<G>) {
  return {
    src: (g: G) => R.BASE + files + g.id + '.' + g.ext,
    async add(name: string, file: File) {
      const g = read(await R.roomsApi('POST', api() + '?name=' + encodeURIComponent(name), file));
      if (!g) throw new Error('not a GIF of this set');
      return g;
    },
    remove: (g: G) => R.roomsApi('DELETE', api() + '/' + g.id)
  };
}
export function theRooms(R: Room): GifSet<Gif> {
  return {
    ...kept(R, () => '/rooms/' + R.roomId + '/gifs', '/gifs/', readRoomGif),
    box: 'wp-roomgifs',
    head: 'GIFs',
    help: 'Anyone here can post it by its name, or stick it on the movie.',
    formName: 'Add a GIF to this room',
    under: g => 'added by ' + (g.by === R.me ? 'you' : g.by),
    sure: g => ({ title: `Remove the GIF ${g.name}?`, text: 'It goes for everyone here.', yes: 'Remove' }),
    may: g => mayRemove(g, R.me, R.roomMeta)
  };
}
export function mine(R: Room): GifSet<OwnGif> {
  return {
    ...kept(R, () => '/profile/gifs', '/profile-gifs/', readOwnGif),
    box: 'wp-mygifs',
    head: 'Your GIFs',
    help: 'Only you can post it or stick it on the movie, in any room.',
    formName: 'Add a GIF of your own',
    under: () => '',
    sure: g => ({
      title: `Remove your GIF ${g.name}?`,
      text: 'Where you posted it, only its name stays.',
      yes: 'Remove'
    }),
    may: () => true
  };
}

/** Why the server didn't do it, as a sentence: its own (roomgifs.py says_why), if it is one. */
export async function whyNot(e: unknown): Promise<string> {
  if (codeOf(e) === 'auth') return 'You are signed out. Reload the page to sign in again.';
  const res = typeof e === 'object' && e !== null && 'res' in e ? e.res : null;
  if (!(res instanceof Response)) return "Can't reach the server. Try again in a moment.";
  // (a proxy in between answers a big file with a page of its own)
  const plain = /^text\/plain/.test(res.headers.get('Content-Type') ?? '');
  return (plain && (await res.text())) || `The server couldn't do that (${res.status}).`;
}
