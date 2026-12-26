import { parseJson } from './json.ts';
import { shape, text, type Shaped } from './shape.ts';
import { lsGet, lsSet } from './storage.ts';

const KEY = 'wp_room_auth';
const read = shape({ token: text }, { server: text, user: text, name: text });
export type SignIn = Shaped<typeof read>;

export function keptSignIn(): SignIn | null {
  const kept = read(parseJson(lsGet(KEY)));
  return kept?.token ? kept : null;
}
export const keepSignIn = (s: SignIn | null): void => lsSet(KEY, s && JSON.stringify(s));

export const ADMIN_MARK = 'wp_admin_qc';
