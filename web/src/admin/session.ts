// Who is asking. A session that has run out answers 401: with the Jellyfin sign-in this browser has on this site (the
// home page's) a new one is opened and the request is sent again, unseen.
import { parseJson } from '../shared/json.ts';
import { shape, text } from '../shared/shape.ts';
import { lsGet, lsSet } from '../shared/storage.ts';

const SIGN_IN = 'wp_room_auth'; // room.js keeps it
const readSignIn = shape({ token: text }, {});

/** The Jellyfin token of the home page's sign-in here, '' without one. */
export const homeToken = (): string => readSignIn(parseJson(lsGet(SIGN_IN)))?.token ?? '';
export const forgetHomeSignIn = (): void => lsSet(SIGN_IN, null);

/** Asks for a session: with a Jellyfin token (whatever was kept as one: no header takes some), or a name and password. */
export async function openSession(path: string, how: { token: string } | { name: string; password: string }) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if ('token' in how) headers.set('X-Jellyfin-Token', how.token);
  const said = 'token' in how ? { path } : { ...how, path };
  return fetch(path + '/session', { method: 'POST', cache: 'no-store', headers, body: JSON.stringify(said) });
}

export interface Session {
  /** fetch(), signed in again on the way when it has to be. */
  readonly fetch: (url: string, opts?: RequestInit) => Promise<Response>;
  readonly renew: () => Promise<boolean>;
}

export function createSession(path: string): Session {
  let going: Promise<boolean> | null = null,
    refused = '';
  async function open(token: string): Promise<boolean> {
    try {
      const r = await openSession(path, { token });
      if (r.status === 403 || r.status === 401) refused = token;
      return r.ok;
    } catch {
      return false;
    } finally {
      going = null;
    }
  }
  function renew(): Promise<boolean> {
    const token = homeToken();
    if (!token || token === refused) return Promise.resolve(false); // (no administrator's: not asked again)
    return (going ??= open(token));
  }
  return {
    renew,
    async fetch(url, opts) {
      const r = await fetch(url, opts);
      return r.status === 401 && (await renew()) ? fetch(url, opts) : r;
    }
  };
}
