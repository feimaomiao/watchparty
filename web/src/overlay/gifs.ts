import { dict } from '../shared/dict.ts';
import type { Attached, Gif, KlipyAttached, MineAttached, OwnGif } from '../shared/protocol.gen.ts';
import type { EmoteMap, EmoteToken, PickGif, Token } from './app.ts';

export function gifPath(g: PickGif | null): string {
  if (!g || !('ext' in g)) return '';
  const at = !('kind' in g) ? '/gifs/' : g.kind === 'mine' ? '/profile-gifs/' : '';
  return at && /^[0-9a-f]{32}$/.test(g.id) && /^(gif|webp)$/.test(g.ext) ? at + g.id + '.' + g.ext : '';
}
export function klipyUrl(url: unknown): string {
  const on = /^https:\/\/static[12]?\.klipy\.com\/[A-Za-z0-9._~:\/?=&%+@-]{1,500}$/;
  return typeof url === 'string' && on.test(url) ? url : '';
}
function gifUrl(g: Attached, base: string): string {
  if (g.kind === 'klipy') return klipyUrl(g.url);
  const path = gifPath(g);
  return path && base + path;
}
export function gifKey(g: Attached): string {
  return g.kind === 'klipy' ? g.url : g.id;
}
export function asMine(gifs: OwnGif[] | null | undefined): MineAttached[] {
  return (gifs ?? []).map(({ name, id, ext, w, h }) => ({ kind: 'mine', name, id, ext, w, h }));
}
export function gifTokens(g: Attached, base: string, gone?: boolean): Token[] {
  const url = gone ? '' : gifUrl(g, base);
  if (!url) return [{ type: 'text', value: g.name || 'GIF' }];
  return [asGif({ type: 'emote', name: g.name, url, zw: false }, g)];
}
export function mergeEmotes(map7: EmoteMap | null, gifs: Gif[] | null, base: string): EmoteMap {
  const out: EmoteMap = Object.assign(dict(), map7);
  for (const g of gifs ?? []) {
    const path = gifPath(g);
    if (path) out[g.name] = asGif({ url: base + path }, g);
  }
  return out;
}
export function asGif<T extends object>(
  to: T,
  g: { w?: number; h?: number }
): T & { gif: true; w?: number; h?: number } {
  return { ...to, gif: true, w: g.w, h: g.h };
}
export function onlyGif(tokens: Token[]): EmoteToken | null {
  let gif: EmoteToken | null = null;
  for (const t of tokens) {
    if (t.type === 'text' && /^\s*$/.test(t.value)) continue;
    if (t.type !== 'emote' || !t.gif || gif) return null;
    gif = t;
  }
  return gif;
}
export function gifWidth(w: number, h: number): number {
  return Math.max(1, Math.round((Math.min(160, Math.max(48, h)) * w) / h));
}
export type GifAsk = KlipyAttached | Pick<MineAttached, 'kind' | 'id'>;
export function gifAsk(g: Attached): GifAsk {
  return g.kind === 'klipy' ? g : { kind: g.kind, id: g.id };
}
