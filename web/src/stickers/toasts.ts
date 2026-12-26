import { tokenizeEmotes } from '../overlay/emotes.ts';
import { state } from '../overlay/page/core.ts';
import { myNames, picUrl } from '../overlay/page/draw.ts';
import { chatVisible } from '../overlay/page/prefs.ts';
import { toastDurationMs, toastShouldShow } from '../overlay/stickers.ts';
import { mentionsMe } from '../overlay/words.ts';
import { colorForUser, displayName, validColor } from '../shared/person.ts';
import type { MsgOut } from '../shared/protocol.gen.ts';
import { fxLoop, fxPref, pictureRect, placeFx } from './layer.ts';
import { toasts, type Toast } from './state.ts';

const MOST = 3,
  OUT_MS = 320;

let count = 0;

function toastOf(m: Omit<MsgOut, 'type'>): Toast {
  const names = myNames();
  return {
    key: String(++count),
    out: false,
    who: displayName(m.nick, m.user),
    color: validColor(m.color) || colorForUser(m.user),
    pic: picUrl(m.user),
    replyTo: m.replyTo ? displayName(m.replyTo.nick, m.replyTo.user) : '',
    mention: (!!state.user && m.replyTo?.user === state.user) || (!m.gif && mentionsMe(m.text, names)),
    tokens: m.gif ? [{ type: 'text', value: m.text }] : tokenizeEmotes(m.text, state.emoteMap),
    names
  };
}
export function maybeToast(m: Omit<MsgOut, 'type'>, replay?: boolean): void {
  if (chatVisible() || !fxPref('wp_fx_toasts') || !toastShouldShow(m, state.user, replay) || !pictureRect()) return;
  const toast = toastOf(m);
  toasts.set({ toasts: [...toasts.get().toasts, toast] });
  for (const old of up().slice(0, -MOST)) drop(old.key);
  setTimeout(() => drop(toast.key), toastDurationMs(m.text));
  placeFx();
  fxLoop();
}
const up = (): Toast[] => toasts.get().toasts.filter(t => !t.out);
function drop(key: string): void {
  if (!up().some(t => t.key === key)) return;
  toasts.set({ toasts: toasts.get().toasts.map(t => (t.key === key ? { ...t, out: true } : t)) });
  setTimeout(() => toasts.set({ toasts: toasts.get().toasts.filter(t => t.key !== key) }), OUT_MS);
}
export function dropToasts(): void {
  for (const t of up()) drop(t.key);
}
