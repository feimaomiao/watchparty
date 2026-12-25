// A Jellyfin path or URL with the viewer's key on it. The key goes to Jellyfin only: a subtitle's
// DeliveryUrl can be absolute and on another host (an external-URL subtitle), and the token there is
// the viewer's whole Jellyfin account.
export function keyedUrl(path: string, jf: string, token: string | null | undefined): string {
  const u = /^https?:/.test(path) ? path : jf + path;
  if (u.indexOf(jf + '/') !== 0 || /[?&](api_key|ApiKey)=/i.test(u)) return u;
  return u + (u.indexOf('?') < 0 ? '?' : '&') + 'ApiKey=' + token;
}
// A subtitle inside a file as a file of its own, for what this page draws. Jellyfin has it for any of them, and names it
// (DeliveryUrl) for those it would send so itself: since 12 that's no text or ASS track of a video it converts while
// its "Allow subtitle extraction on the fly" is off (2026-12-25: subtitles picked, and nothing shown or said).
const AS_FILE = { text: 'vtt', ass: 'ass', pgs: 'pgssub' } as const;
export function subtitlePath(item: string, source: string, index: number, kind: keyof typeof AS_FILE): string {
  return `/Videos/${item}/${source}/Subtitles/${index}/0/Stream.${AS_FILE[kind]}`;
}
// A stream's address without the subtitle Jellyfin would draw into its picture: with that setting off it adds the
// account's last one, or its default, unasked. This page draws them, and Off is Off; the picture is only copied then.
export const withoutSubtitle = (url: string): string => url.replace(/&Subtitle(?:StreamIndex|Method)=[^&]*/gi, '');
// Is a Jellyfin version ("10.8.13") below `min` ("10.10")? Not known: no.
export function tooOld(version: string | undefined, min: string | undefined): boolean {
  const v = /^(\d+)\.(\d+)/.exec(version || ''),
    m = /^(\d+)\.(\d+)/.exec(min || '');
  return !!v && !!m && (Number(v[1]) - Number(m[1]) || Number(v[2]) - Number(m[2])) < 0;
}
