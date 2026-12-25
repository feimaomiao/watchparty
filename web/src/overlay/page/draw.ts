import { lookUp } from '../../shared/dict.ts';
import { picPath } from '../../shared/person.ts';
import type { Attached } from '../../shared/protocol.gen.ts';
import type { EmoteMap, Emoticon, NamedEmote, Token } from '../app.ts';
import { groupEmoteStacks, tokenizeEmotes } from '../emotes.ts';
import { gifKey, gifTokens, klipyUrl } from '../gifs.ts';
import { BASE, state } from './core.ts';
import { mentionToken, splitLink } from '../words.ts';

export function mkEmoteImg(e: NamedEmote): HTMLImageElement {
  const img = document.createElement('img');
  img.className = 'wp-emote';
  if (klipyUrl(e.url)) img.referrerPolicy = 'no-referrer';
  img.src = e.url;
  img.alt = ':' + e.name + ':';
  img.title = e.name;
  if (e.srcset) img.srcset = e.srcset;
  if (e.gif) {
    img.className = 'wp-emote wp-gif';
    img.width = e.w ?? 0; // (their ratio reserves its place before it has loaded)
    img.height = e.h ?? 0;
  }
  return img;
}
// Renders one text token: a link, a mention of me, or plain text. Everything here is built
// with createElement + textContent and an href that splitLink has already restricted to
// http(s) — no innerHTML on message content, ever.
function appendTextValue(parent: HTMLElement, value: string, names: string[]): void {
  const link = splitLink(value);
  if (link) {
    if (link.pre) parent.appendChild(document.createTextNode(link.pre));
    const a = document.createElement('a');
    a.className = 'wp-link';
    a.href = link.url;
    a.textContent = link.url; // textContent — XSS-safe
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    parent.appendChild(a);
    if (link.post) parent.appendChild(document.createTextNode(link.post));
    return;
  }
  if (mentionToken(value, names)) {
    const sp = document.createElement('span');
    sp.className = 'wp-mention';
    sp.textContent = value; // textContent — XSS-safe
    parent.appendChild(sp);
    return;
  }
  parent.appendChild(document.createTextNode(value));
}
function mkEmojiEl(g: Emoticon): HTMLElement {
  const sp = document.createElement('span');
  sp.className = 'wp-emoji';
  sp.textContent = g.char; // textContent — XSS-safe
  sp.title = g.name; // hover shows the emoticon that produced it
  sp.setAttribute('role', 'img');
  sp.setAttribute('aria-label', g.label);
  return sp;
}
export function appendTokens(parent: HTMLElement, tokens: Token[], names: string[]): void {
  groupEmoteStacks(tokens).forEach(function (g) {
    if (g.type === 'text') {
      appendTextValue(parent, g.value, names);
      return;
    }
    if (g.type === 'emoji') {
      parent.appendChild(mkEmojiEl(g));
      return;
    }
    if (!g.overlays.length) {
      parent.appendChild(mkEmoteImg(g.base));
      return;
    }
    const wrap = document.createElement('span');
    wrap.className = 'wp-emote-stack';
    wrap.appendChild(mkEmoteImg(g.base));
    g.overlays.forEach(function (ov) {
      const oi = mkEmoteImg(ov);
      oi.className = 'wp-emote wp-emote-zw';
      wrap.appendChild(oi);
    });
    parent.appendChild(wrap);
  });
}
export function attachedTokens(g: Attached): Token[] {
  return gifTokens(g, BASE, state.goneGifs.has(gifKey(g)));
}
export function appendEmoteRun(parent: HTMLElement, text: string, map: EmoteMap | null, names: string[]): void {
  appendTokens(parent, tokenizeEmotes(text, map), names);
}
export function picUrl(user: string): string {
  const path = picPath(lookUp(state.pics, user));
  return path ? BASE + path : '';
}
// the author's picture before their name `who` (none: the name alone); the one there is kept if it's still theirs
export function facePic(who: Element | null, user: string): void {
  if (!who) return; // (a follow-up in a block: no name)
  const url = picUrl(user),
    before = who.previousElementSibling,
    img = before?.className === 'wp-user-pic' ? before : null;
  if (img && img.getAttribute('src') === url) return;
  img?.remove();
  if (url) who.before(mkPic(url, 'wp-user-pic', document));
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
