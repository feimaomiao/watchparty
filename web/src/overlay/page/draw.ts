import type { Attached } from '../../shared/protocol.gen.ts';
import type { Token } from '../app.ts';
import { gifKey, gifTokens } from '../gifs.ts';
import { picUrl as picOf } from '../rows.ts';
import { BASE, state } from './core.ts';

export function attachedTokens(g: Attached): Token[] {
  return gifTokens(g, BASE, state.goneGifs.has(gifKey(g)));
}
export function picUrl(user: string): string {
  return picOf(user, { pics: state.pics, base: BASE });
}
// doc: the call's video tab has a document of its own
export function mkPic(url: string, cls: string, doc: Document): HTMLImageElement {
  const img = doc.createElement('img');
  img.className = cls;
  img.alt = '';
  img.draggable = false;
  img.addEventListener('error', () => img.remove());
  img.src = url;
  return img;
}
// The names that count as "me" for mention highlighting: Jellyfin account + local nickname.
export function myNames(): string[] {
  const out = state.user ? [state.user] : [];
  if (state.nick && state.nick !== state.user) out.push(state.nick);
  return out;
}
