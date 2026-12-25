// Message pop-ups: bottom-LEFT of the picture (the room's subtitles are bottom-centre), only while the
// chat isn't on screen: there the message is already (12-15). What happens in the party (chat-overlay.js
// notice) is never in the chat, so it pops up either way.
import { colorForUser, displayName, validColor } from '../shared/person.ts';
import type { MsgOut } from '../shared/protocol.gen.ts';
import type { Token } from '../overlay/app.ts';
import { tokenizeEmotes } from '../overlay/emotes.ts';
import { toastDurationMs, toastShouldShow } from '../overlay/stickers.ts';
import { mentionsMe } from '../overlay/words.ts';
import { createStore } from '../ui/store.ts';
import { O, state } from './from-overlay.ts';
import { fxLoop, fxPart, fxPref, pictureRect, placeFx } from './layer.ts';
import { K } from './state.ts';
import { showToasts } from './toasts-view.tsx';

const MOST = 3, // at once
  OUT_MS = 320; // (chat-overlay.css: how long one takes to go)

/** One of them: a message, as it was when it came. */
export interface Toast {
  readonly key: string;
  readonly out: boolean; // it is going
  readonly who: string;
  readonly color: string;
  readonly pic: string; // their picture, '' for none
  readonly replyTo: string; // whom it answers, '' for nobody
  readonly mention: boolean;
  readonly tokens: Token[];
  readonly names: string[]; // what calls this viewer
}
const store = createStore<{ readonly toasts: readonly Toast[] }>({ toasts: [] });
let count = 0;

function toastOf(m: Omit<MsgOut, 'type'>): Toast {
  const names = O.myNames();
  return {
    key: String(++count),
    out: false,
    who: displayName(m.nick, m.user),
    color: validColor(m.color) || colorForUser(m.user),
    pic: O.picUrl(m.user),
    replyTo: m.replyTo ? displayName(m.replyTo.nick, m.replyTo.user) : '',
    mention: (!!state.user && m.replyTo?.user === state.user) || (!m.gif && mentionsMe(m.text, names)),
    // (an attached GIF: its name, only a word)
    tokens: m.gif ? [{ type: 'text', value: m.text }] : tokenizeEmotes(m.text, state.emoteMap),
    names
  };
}
export function maybeToast(m: Omit<MsgOut, 'type'>, replay?: boolean): void {
  if (O.chatVisible() || !fxPref('wp_fx_toasts') || !toastShouldShow(m, state.user, replay) || !pictureRect()) return;
  if (!count) showToasts(fxPart('wp-toasts'), store);
  const toast = toastOf(m);
  set([...store.get().toasts, toast]);
  for (const old of up().slice(0, -MOST)) drop(old.key);
  setTimeout(() => drop(toast.key), toastDurationMs(m.text));
  placeFx();
  fxLoop();
}
const up = (): Toast[] => store.get().toasts.filter(t => !t.out);
function set(toasts: readonly Toast[]): void {
  store.set({ toasts });
  K.toasts = toasts.length;
}
function drop(key: string): void {
  if (!up().some(t => t.key === key)) return;
  set(store.get().toasts.map(t => (t.key === key ? { ...t, out: true } : t)));
  setTimeout(() => set(store.get().toasts.filter(t => t.key !== key)), OUT_MS);
}
export function dropToasts(): void {
  for (const t of up()) drop(t.key);
}
