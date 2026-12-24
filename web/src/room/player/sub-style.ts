// How text subtitles look, for the whole room (its meta's subStyle).
// A control moved shows here at once, and goes to the room when it's let go of (change): the server's
// answer then sets it for everyone.
import { el, input, onClick, select } from '../dom.ts';
import { SUB_FONTS, subStyle, subStyleVars } from '../settings.ts';
import type { Look } from '../settings.ts';
import { R, send } from './from-room.ts';

const RANGES = ['size', 'pos', 'opacity'] as const, // (each with its number beside it)
  BG_SHOWS = 75;
const range = (k: (typeof RANGES)[number]): HTMLInputElement => input('wp-ss-' + k);
let draft = false; // a control is being moved: a frame from the room meanwhile doesn't pull it from under the hand

function apply(s: Look): void {
  const box = el('wp-subbox');
  for (const [k, v] of Object.entries(subStyleVars(s))) box.style.setProperty('--wp-sub-' + k, String(v)); // ('' takes it off)
  box.classList.toggle('wp-boxed', s.opacity > 0);
  for (const k of RANGES) {
    const out = range(k).nextElementSibling;
    if (out) out.textContent = s[k] + '%';
  }
}
export function renderSubStyle(): void {
  if (draft) return;
  const s = subStyle(R.roomMeta);
  select('wp-ss-font').value = s.font;
  input('wp-ss-color').value = s.color;
  input('wp-ss-bg').value = s.bg;
  for (const k of RANGES) range(k).value = String(s[k]);
  apply(s);
}
const read = (): Look =>
  subStyle({
    subStyle: {
      font: select('wp-ss-font').value,
      size: +range('size').value,
      pos: +range('pos').value,
      color: input('wp-ss-color').value,
      bg: input('wp-ss-bg').value,
      opacity: +range('opacity').value
    }
  });
export function wireSubStyle(): void {
  const box = el('wp-substyle');
  for (const [f, [name]] of Object.entries(SUB_FONTS)) select('wp-ss-font').add(new Option(name, f));
  box.addEventListener('input', e => {
    draft = true;
    // a background picked while there is none: one that shows
    if (e.target === el('wp-ss-bg') && +range('opacity').value === 0) range('opacity').value = String(BG_SHOWS);
    apply(read());
  });
  box.addEventListener('change', () => {
    draft = false;
    send({ type: 'room-meta', subStyle: read() });
  });
  // a slider put back where it was has no change event: leaving it ends the draft
  box.addEventListener('focusout', e => {
    if (!draft || !RANGES.some(k => e.target === range(k))) return;
    draft = false;
    renderSubStyle();
  });
  onClick('wp-ss-reset', () => {
    draft = false;
    send({ type: 'room-meta', subStyle: null });
  });
  renderSubStyle();
}
