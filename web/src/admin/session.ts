import { keptSignIn } from '../shared/sign-in.ts';

export const homeToken = (): string => keptSignIn()?.token ?? '';

export async function openSession(path: string, how: { token: string } | { name: string; password: string }) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if ('token' in how) headers.set('X-Jellyfin-Token', how.token);
  const said = 'token' in how ? { path } : { ...how, path };
  return fetch(path + '/session', { method: 'POST', cache: 'no-store', headers, body: JSON.stringify(said) });
}

export interface Session {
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
    if (!token || token === refused) return Promise.resolve(false);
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
