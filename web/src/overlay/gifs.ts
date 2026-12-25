import { dict } from '../shared/dict.ts';
import type { Attached, Gif, KlipyAttached, MineAttached, OwnGif } from '../shared/protocol.gen.ts';
import type { EmoteMap, EmoteToken, PickGif, Token } from './app.ts';

// The room's own (`gifs` on the chat socket: [{name, id, ext, w, h, size, by}]) are drawn by name, as emotes
// are. A person's own (`myGifs`: the same without `by`, theirs alone) are not: two people may have one of
// the same name, and so may the room. A message or a sticker of one carries it: `gif`, {kind: 'mine', name,
// id, ext, w, h}. So does one of a GIF picked on KLIPY: {kind: 'klipy', id, url, w, h, name}.
// One's address on this server (roomgifs.py gif_get, mygifs.py my_gif_get); '' for anything else.
export function gifPath(g: PickGif | null): string {
  if (!g || !('ext' in g)) return '';
  const at = !('kind' in g) ? '/gifs/' : g.kind === 'mine' ? '/profile-gifs/' : '';
  return at && /^[0-9a-f]{32}$/.test(g.id) && /^(gif|webp)$/.test(g.ext) ? at + g.id + '.' + g.ext : '';
}
// A picture's address on KLIPY, or '' when it isn't one (the server has checked too: gifs.py _klipy).
export function klipyUrl(url: unknown): string {
  const on = /^https:\/\/static[12]?\.klipy\.com\/[A-Za-z0-9._~:\/?=&%+@-]{1,500}$/;
  return typeof url === 'string' && on.test(url) ? url : '';
}
// Where an attached GIF's picture is, or ''; and what it is known by when it is gone (one from KLIPY by its
// address: the id is its sender's word, and could be somebody else's GIF's).
function gifUrl(g: Attached, base: string): string {
  if (g.kind === 'klipy') return klipyUrl(g.url);
  const path = gifPath(g);
  return path && base + path;
}
export function gifKey(g: Attached): string {
  return g.kind === 'klipy' ? g.url : g.id;
}
// The viewer's own list, each as a message would carry it.
export function asMine(gifs: OwnGif[] | null | undefined): MineAttached[] {
  return (gifs ?? []).map(({ name, id, ext, w, h }) => ({ kind: 'mine', name, id, ext, w, h }));
}
// What an attached GIF is drawn as: its picture, or its name when there is none (`gone`: not any more).
export function gifTokens(g: Attached, base: string, gone?: boolean): Token[] {
  const url = gone ? '' : gifUrl(g, base);
  if (!url) return [{ type: 'text', value: g.name || 'GIF' }];
  return [asGif({ type: 'emote', name: g.name, url, zw: false }, g)];
}
// What a word can be drawn as: the server's 7TV map and the room's GIFs in one, a GIF winning a name
// both have. A GIF's entry is marked, and has its size: {url, gif: true, w, h}.
export function mergeEmotes(map7: EmoteMap | null, gifs: Gif[] | null, base: string): EmoteMap {
  const out: EmoteMap = Object.assign(dict(), map7);
  for (const g of gifs ?? []) {
    const path = gifPath(g);
    if (path) out[g.name] = asGif({ url: base + path }, g);
  }
  return out;
}
/** `to` as a GIF, of `g`'s size. */
export function asGif<T extends object>(
  to: T,
  g: { w?: number; h?: number }
): T & { gif: true; w?: number; h?: number } {
  return { ...to, gif: true, w: g.w, h: g.h };
}
// The picture of a message that is one GIF and nothing else (then drawn large), or null.
export function onlyGif(tokens: Token[]): EmoteToken | null {
  let gif: EmoteToken | null = null;
  for (const t of tokens) {
    if (t.type === 'text' && /^\s*$/.test(t.value)) continue;
    if (t.type !== 'emote' || !t.gif || gif) return null;
    gif = t;
  }
  return gif;
}
// How wide it is then, px: up to 160 high, a tiny one enlarged a little (its row also keeps it within the chat).
export function gifWidth(w: number, h: number): number {
  return Math.max(1, Math.round((Math.min(160, Math.max(48, h)) * w) / h));
}
/** What asks the server to attach one: of your own it knows the rest, or refuses. */
export type GifAsk = KlipyAttached | Pick<MineAttached, 'kind' | 'id'>;
export function gifAsk(g: Attached): GifAsk {
  return g.kind === 'klipy' ? g : { kind: g.kind, id: g.id };
}
