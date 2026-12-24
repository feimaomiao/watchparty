// A Jellyfin path or URL with the viewer's key on it. The key goes to Jellyfin only: a subtitle's
// DeliveryUrl can be absolute and on another host (an external-URL subtitle), and the token there is
// the viewer's whole Jellyfin account.
export function keyedUrl(path: string, jf: string, token: string | null | undefined): string {
  const u = /^https?:/.test(path) ? path : jf + path;
  if (u.indexOf(jf + '/') !== 0 || /[?&](api_key|ApiKey)=/i.test(u)) return u;
  return u + (u.indexOf('?') < 0 ? '?' : '&') + 'ApiKey=' + token;
}
// Is a Jellyfin version ("10.8.13") below `min` ("10.10")? Not known: no.
export function tooOld(version: string | undefined, min: string | undefined): boolean {
  const v = /^(\d+)\.(\d+)/.exec(version || ''),
    m = /^(\d+)\.(\d+)/.exec(min || '');
  return !!v && !!m && (Number(v[1]) - Number(m[1]) || Number(v[2]) - Number(m[2])) < 0;
}
