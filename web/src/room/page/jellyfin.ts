// Jellyfin, as this viewer: its requests, and the sign-in they carry.
import { CodedError, codeOf, thrown } from '../../shared/errors.ts';
import { readItem } from '../../shared/jellyfin.ts';
import type { Item } from '../../shared/jellyfin.ts';
import type { JellyfinAsk } from '../app.ts';
import { R } from './core.ts';
import { newRoomId } from '../home.ts';
import { keyedUrl } from '../jellyfin-address.ts';
import { pref, setPref } from './prefs.ts';

export const err = (code: string, text?: string): CodedError => new CodedError(code, text);

export function deviceId(): string {
  let d = pref('wp_room_device', '');
  if (!d) {
    d = 'wproom-' + newRoomId() + newRoomId();
    setPref('wp_room_device', d);
  }
  return d;
}
function deviceName(): string {
  const ua = navigator.userAgent;
  return (
    (/Edg\//.test(ua)
      ? 'Edge'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser') + ' (watch party)'
  );
}
export function authHeader(): string {
  return (
    'MediaBrowser Client="watchparty-room", Device="' +
    deviceName() +
    '", DeviceId="' +
    deviceId() +
    '", Version="1"' +
    (R.A?.token ? ', Token="' + R.A.token + '"' : '')
  );
}
export const abs = (u: string): string => (/^https?:/.test(u) ? u : R.JF + u);
export const withKey = (u: string): string => keyedUrl(u, R.JF, R.A?.token);

/** Jellyfin said no: its status beside the code. */
export class HttpError extends CodedError {
  readonly status: number;
  constructor(status: number, path: string) {
    super('http', path + ' ' + status);
    this.status = status;
  }
}
/** Why Jellyfin didn't answer, to stand inside a sentence. Our own errors say it themselves. */
export function whyNot(e: unknown): string {
  if (e instanceof HttpError)
    return e.status === 404 ? "Jellyfin doesn't have it" : `Jellyfin had a problem, ${e.status}`;
  const code = codeOf(e),
    { name, message } = thrown(e);
  if (code === 'timeout') return 'Jellyfin took too long to answer';
  if (code === 'auth') return 'you are signed out: reload the page';
  // (each browser has its own words for a fetch that got nowhere)
  if (name === 'TypeError' && /fetch|network|load failed/i.test(message)) return "Jellyfin can't be reached";
  return message || String(e);
}
// A fetch has no timeout of its own: one that went quiet (a connection dead on a link that roamed
// or slept) would leave a load on "Loading…", and the room waiting for this viewer. Past
// JF_TIMEOUT_MS it's stopped and fails as 'timeout'.
const JF_TIMEOUT_MS = 30000;
export async function jf(
  path: string,
  { method = 'GET', body, keepalive = false }: JellyfinAsk = {}
): Promise<unknown> {
  const headers = new Headers({ Authorization: authHeader() }),
    ctrl = new AbortController(),
    plain = path.split('?')[0] ?? '';
  if (body) headers.set('Content-Type', 'application/json');
  let late = false;
  const t = setTimeout(() => {
    late = true;
    ctrl.abort();
  }, JF_TIMEOUT_MS);
  try {
    const r = await fetch(abs(path), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      keepalive,
      signal: ctrl.signal
    });
    if (r.status === 401) throw err('auth');
    if (!r.ok) throw new HttpError(r.status, plain);
    const said = r.status === 204 ? '' : await r.text();
    return said ? JSON.parse(said) : null;
  } catch (e) {
    throw late ? err('timeout', plain + ' took too long') : e;
  } finally {
    clearTimeout(t);
  }
}

// One item, as this user sees it (the full item: MediaSources, UserData). Callers asking for the same
// item while a request for it is out share that request; nothing is kept after it answers (UserData,
// a resume position, must be fresh on the next ask).
const itemsOut = new Map<string, Promise<Item>>();
export function item(id: string): Promise<Item> {
  const k = R.A?.user + '/' + id,
    out = itemsOut.get(k);
  if (out) return out;
  const asked = jf('/Users/' + R.A?.user + '/Items/' + id)
    .then(x => {
      const it = readItem(x);
      if (!it) throw err('empty', 'no such item');
      return it;
    })
    .finally(() => {
      if (itemsOut.get(k) === asked) itemsOut.delete(k);
    });
  itemsOut.set(k, asked);
  return asked;
}
