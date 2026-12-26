// What the homepage and Settings ask of this server over HTTP, with the page's Jellyfin sign-in, and what it answers.
import { CodedError, codeOf } from '../shared/errors.ts';
import { flag, listOf, number, shape, text, type Shaped } from '../shared/shape.ts';
import type { SignIn } from '../shared/sign-in.ts';

/** `res`: some answers say why (whyNot). */
export class HttpError extends CodedError {
  readonly res: Response;
  constructor(path: string, res: Response) {
    super('http', `${path} ${res.status}`);
    this.res = res;
  }
}
/** `body`: a picture goes as it is, anything else as JSON. A sign-in that ran out is a CodedError 'auth'. */
export type Api = (method: string, path: string, body?: object) => Promise<unknown>;

export function apiOf(R: { readonly BASE: string; readonly A: SignIn | null }): Api {
  return async (method, path, body) => {
    const type = body && { 'Content-Type': body instanceof Blob ? body.type : 'application/json' };
    const res = await fetch(R.BASE + path, {
      method,
      headers: { 'X-Jellyfin-Token': R.A?.token ?? '', ...type },
      body: body instanceof Blob ? body : body && JSON.stringify(body),
      cache: 'no-store'
    });
    if (res.status === 401) throw new CodedError('auth', 'not signed in');
    if (!res.ok) throw new HttpError(path, res);
    const answer: unknown = res.status === 204 ? null : await res.json();
    return answer;
  };
}

/** Why the server didn't do it, as a sentence: its own, if it said one. */
export async function whyNot(e: unknown): Promise<string> {
  if (codeOf(e) === 'auth') return 'You are signed out. Reload the page to sign in again.';
  // (by what it holds: another script has an HttpError of its own)
  const res = typeof e === 'object' && e !== null && 'res' in e ? e.res : null;
  if (!(res instanceof Response)) return "Can't reach the server. Try again in a moment.";
  const { status, headers } = res;
  // (a proxy in between answers a big file with a page of its own; aiohttp's own text is "404: Not Found", or "500 Internal ...")
  const text = /^text\/plain/.test(headers.get('Content-Type') ?? '') ? (await res.text()).trim() : '';
  if (text && !/^\d{3}\b/.test(text)) return text;
  return status >= 500
    ? `The server had a problem (${status}). Try again in a moment.`
    : `The server couldn't do that (${status}).`;
}

const readShow = shape({}, { series: text, next: text, movie: text });
/** A room of the homepage's list (rooms.py RoomCard). */
export const readCard = shape(
  { id: text, people: listOf(text), active: number },
  {
    name: text,
    by: text,
    access: text,
    allowed: listOf(text),
    who: listOf(shape({ user: text, name: text, pic: text }, {})),
    item: text,
    phase: text,
    shows: listOf(readShow),
    theme: shape({}, { accent: text, bg: text })
  }
);
export type Card = Shaped<typeof readCard>;
export const readRooms = shape({}, { rooms: listOf(readCard), admin: flag });

const readMade = shape({ id: text }, {});
/** -> the new room's id */
export async function makeRoom(api: Api, room: object): Promise<string> {
  const made = readMade(await api('POST', '/rooms', room));
  if (!made) throw new Error('no room came back');
  return made.id;
}

const gif = { name: text, id: text, ext: text, w: number, h: number, size: number };
/** A GIF of the viewer's own, and one of a room (by: who added it). */
export const readOwnGif = shape(gif, {}),
  readRoomGif = shape({ ...gif, by: text }, {});
const readProfile = shape({}, { user: text, nick: text, color: text, pic: text, gifs: listOf(readOwnGif) });
export type ProfileAnswer = Shaped<typeof readProfile>;
export const profileOf = (x: unknown): ProfileAnswer => readProfile(x) ?? {};

/** Whether this viewer is a Jellyfin administrator, as the server says: asked once, and again only after a failure. */
export function adminOf(api: Api): () => Promise<boolean> {
  let asked: Promise<boolean> | null = null;
  return () =>
    (asked ??= api('GET', '/rooms.json').then(
      x => readRooms(x)?.admin === true,
      () => {
        asked = null;
        return false;
      }
    ));
}
