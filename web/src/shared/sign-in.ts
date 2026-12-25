// The Jellyfin sign-in this browser keeps for this site: the home page asks for it (room/page/signin.ts), and /admin
// opens its sessions with it.
import { parseJson } from './json.ts';
import { shape, text, type Shaped } from './shape.ts';
import { lsGet, lsSet } from './storage.ts';

const KEY = 'wp_room_auth';
/** user: its id. */
const read = shape({ token: text }, { server: text, user: text, name: text });
export type SignIn = Shaped<typeof read>;

export function keptSignIn(): SignIn | null {
  const kept = read(parseJson(lsGet(KEY)));
  return kept?.token ? kept : null;
}
/** null: forget it. */
export const keepSignIn = (s: SignIn | null): void => lsSet(KEY, s && JSON.stringify(s));

/**
 * What /admin's sign-in page leaves in a tab (sessionStorage) that it sends to the home page for Quick Connect: when, and
 * the page of /admin to go back to.
 */
export const ADMIN_MARK = 'wp_admin_qc';
