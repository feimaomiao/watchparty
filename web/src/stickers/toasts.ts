// Message pop-ups: bottom-LEFT of the picture (the room's subtitles are bottom-centre), only while the
// chat isn't on screen: there the message is already (12-15). What happens in the party (chat-overlay.js
// notice) is never in the chat, so it pops up either way.
import { colorForUser, displayName, validColor } from '../shared/person.ts';
import type { MsgOut } from '../shared/protocol.gen.ts';
import { tokenizeEmotes } from '../overlay/emotes.ts';
import { toastDurationMs, toastShouldShow } from '../overlay/stickers.ts';
import { mentionsMe } from '../overlay/words.ts';
import { O, state } from './from-overlay.ts';
import { fxLoop, fxPart, fxPref, pictureRect, placeFx } from './layer.ts';

const MOST = 3; // at once

function mkToast(m: Omit<MsgOut, 'type'>): HTMLElement {
  const t = document.createElement('div'),
    body = document.createElement('div'),
    who = document.createElement('span'),
    names = O.myNames(),
    mention = (!!state.user && m.replyTo?.user === state.user) || (!m.gif && mentionsMe(m.text, names));
  t.className = 'wp-toast' + (mention ? ' wp-toast--mention' : '');
  if (m.replyTo) {
    const q = document.createElement('div');
    q.className = 'wp-toast-re';
    q.setAttribute('data-wp-icon', 'reply');
    q.textContent = displayName(m.replyTo.nick, m.replyTo.user);
    t.appendChild(q);
  }
  body.className = 'wp-toast-body';
  who.className = 'wp-toast-who';
  who.textContent = displayName(m.nick, m.user);
  who.style.color = validColor(m.color) || colorForUser(m.user);
  body.appendChild(who);
  O.facePic(who, m.user);
  body.append(': ');
  // (an attached GIF: its name, only a word)
  O.appendTokens(body, m.gif ? [{ type: 'text', value: m.text }] : tokenizeEmotes(m.text, state.emoteMap), names);
  t.appendChild(body);
  return t;
}
export function maybeToast(m: Omit<MsgOut, 'type'>, replay?: boolean): void {
  if (O.chatVisible() || !fxPref('wp_fx_toasts') || !toastShouldShow(m, state.user, replay) || !pictureRect()) return;
  const box = fxPart('wp-toasts'),
    t = mkToast(m);
  box.appendChild(t);
  [...box.querySelectorAll('.wp-toast:not(.wp-toast--out)')].slice(0, -MOST).forEach(dropToast);
  setTimeout(() => dropToast(t), toastDurationMs(m.text));
  placeFx();
  fxLoop();
}
function dropToast(t: Element): void {
  if (t.classList.contains('wp-toast--out')) return;
  t.classList.add('wp-toast--out');
  setTimeout(() => t.remove(), 320);
}
export function dropToasts(): void {
  state.fx?.querySelectorAll('.wp-toast').forEach(dropToast);
}
