// A subtitle's DeliveryUrl can be absolute and on another host (an external-URL subtitle), and the token is the
// viewer's whole Jellyfin account.
export function keyedUrl(path: string, jf: string, token: string | null | undefined): string {
  const u = /^https?:/.test(path) ? path : jf + path;
  if (u.indexOf(jf + '/') !== 0 || /[?&](api_key|ApiKey)=/i.test(u)) return u;
  return u + (u.indexOf('?') < 0 ? '?' : '&') + 'ApiKey=' + token;
}
// Since Jellyfin 12, with "Allow subtitle extraction on the fly" off, it names no DeliveryUrl for the text or ASS tracks
// of a video it converts, though it still serves them.
const AS_FILE = { text: 'vtt', ass: 'ass', pgs: 'pgssub' } as const;
export function subtitlePath(item: string, source: string, index: number, kind: keyof typeof AS_FILE): string {
  return `/Videos/${item}/${source}/Subtitles/${index}/0/Stream.${AS_FILE[kind]}`;
}
// With that setting off, Jellyfin adds the account's last subtitle, or its default, to the stream unasked.
export const withoutSubtitle = (url: string): string => url.replace(/&Subtitle(?:StreamIndex|Method)=[^&]*/gi, '');
export function tooOld(version: string | undefined, min: string | undefined): boolean {
  const v = /^(\d+)\.(\d+)/.exec(version || ''),
    m = /^(\d+)\.(\d+)/.exec(min || '');
  return !!v && !!m && (Number(v[1]) - Number(m[1]) || Number(v[2]) - Number(m[2])) < 0;
}
