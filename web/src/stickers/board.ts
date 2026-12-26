import type { BoardSticker } from '../overlay/app.ts';
import { gifKey, klipyUrl } from '../overlay/gifs.ts';
import { state } from '../overlay/page/core.ts';
import { attachedTokens, gifGone } from '../overlay/page/draw.ts';
import { snapScale, stickerCost } from '../overlay/stickers.ts';
import { lookUp, valuesOf } from '../shared/dict.ts';
import { colorForUser, displayName, validColor } from '../shared/person.ts';
import type { Attached, StickerWire } from '../shared/protocol.gen.ts';
import { ownDrops } from './cooldown.ts';
import { fxLoop, fxPart, fxPref, placeFx } from './layer.ts';
import { K } from './state.ts';

const FADE_MS = 4000;

export type What = { e: string } | { gif: Attached };

export function stickerFace(what: What): HTMLImageElement | HTMLSpanElement {
  const gif = 'gif' in what ? what.gif : null,
    name = 'gif' in what ? what.gif.name : what.e,
    is = gif ? attachedTokens(gif)[0] : lookUp(state.emoteMap, name);
  if (is && 'url' in is && is.url) {
    const img = document.createElement('img');
    img.className = 'wp-stk-img';
    img.alt = '';
    img.title = name;
    if (klipyUrl(is.url)) img.referrerPolicy = 'no-referrer';
    img.src = is.url;
    if (is.srcset) img.srcset = is.srcset;
    if (gif) img.onerror = () => gifGone(gifKey(gif));
    return img;
  }
  const sp = document.createElement('span');
  sp.className = 'wp-stk-glyph' + (gif ? ' wp-stk-name' : '');
  sp.textContent = name;
  return sp;
}
const whatOf = (st: Pick<BoardSticker, 'e' | 'gif'>): What => (st.gif ? { gif: st.gif } : { e: st.e ?? '' });

const srcOf = (el: Element): unknown => 'src' in el && el.src;

export function refreshStickerFaces(): void {
  for (const st of valuesOf(state.stickers)) {
    const old = st.el?.firstElementChild;
    if (!old) continue;
    const face = stickerFace(whatOf(st));
    if (face.className !== old.className || srcOf(face) !== srcOf(old)) old.replaceWith(face);
  }
}

export function addSticker(m: StickerWire & { evicted?: string[]; replayed?: boolean }): void {
  if (!m.id) return;
  for (const id of m.evicted ?? []) removeSticker(id, true);
  removeSticker(m.id, true);
  const mine = !!state.user && m.user === state.user,
    ttl = Math.max(0, m.ttl_ms || 0),
    s = snapScale(m.s),
    drawn = mine || fxPref('wp_fx_stickers');
  const st: BoardSticker = { user: m.user, cost: stickerCost(s), timers: [], el: drawn ? mkSticker(m, mine) : null };
  state.stickers[m.id] = st;
  st.timers.push(setTimeout(() => removeSticker(m.id), ttl));
  const { el } = st;
  if (!el) return;
  Object.assign(st, { x: m.x || 0, y: m.y || 0, s, e: m.e, gif: m.gif });
  fxPart('wp-stickers').appendChild(el);
  st.timers.push(
    setTimeout(
      function () {
        el.style.transitionDuration = Math.min(FADE_MS, ttl) + 'ms';
        el.classList.add('wp-stk--fade');
      },
      Math.max(0, ttl - FADE_MS)
    )
  );
  if (mine && !m.replayed) K.stkDrops = [...ownDrops(K.stkDrops, Date.now()), Date.now()];
  placeFx();
  fxLoop();
}
function mkSticker(m: StickerWire, mine: boolean): HTMLElement {
  const el = document.createElement('div'),
    who = document.createElement('span');
  el.className = 'wp-stk' + (mine ? ' wp-stk--mine' : '');
  who.className = 'wp-stk-who';
  who.textContent = displayName(m.nick, m.user);
  who.style.color = validColor(m.color) || colorForUser(m.user);
  el.append(stickerFace(whatOf(m)), who);
  if (mine) {
    el.title = 'Click to remove';
    el.addEventListener('click', function (e) {
      e.stopPropagation();
      if (state.ws?.readyState === 1) state.ws.send(JSON.stringify({ type: 'unsticker', id: m.id }));
    });
  }
  return el;
}
export function removeSticker(id: string, quick?: boolean): void {
  const st = lookUp(state.stickers, id);
  if (!st) return;
  delete state.stickers[id];
  st.timers.forEach(clearTimeout);
  const { el } = st;
  if (!el) return;
  if (!quick) return el.remove();
  el.style.transitionDuration = '300ms';
  el.classList.add('wp-stk--fade');
  setTimeout(() => el.remove(), 320);
}
export function clearStickers(): void {
  for (const id of Object.keys(state.stickers)) removeSticker(id);
}
export const stickersUsed = (): number => valuesOf(state.stickers).reduce((sum, st) => sum + st.cost, 0);
