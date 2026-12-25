import type { Reply } from '../../shared/protocol.gen.ts';
import { displayName } from '../../shared/person.ts';
import { nameColor, replyTo } from '../messages.ts';
import type { ChatMessage } from '../messages.ts';
import { replyExcerpt } from '../words.ts';
import { state } from './core.ts';
import { appendEmoteRun } from './draw.ts';
import { find, typed } from './find.ts';

// ---- replies ----
export function startReply(m: ChatMessage, name: string): void {
  state.replyTo = replyTo(m, name);
  renderReplyChip();
  if (state.panel) typed(state.panel).focus();
}
export function cancelReply(): void {
  state.replyTo = null;
  renderReplyChip();
}
function renderReplyChip(): void {
  const el = find(state.panel, 'replychip');
  if (!el) return;
  el.innerHTML = ''; // static markup only; content is built as nodes
  const rt = state.replyTo;
  if (!rt) {
    el.style.display = 'none';
    return;
  }
  el.style.display = '';
  const lab = document.createElement('span');
  lab.className = 'wp-quote-user wp-named';
  lab.textContent = 'Replying to ' + rt.name; // textContent — XSS-safe
  lab.style.setProperty('--wp-name', nameColor(rt));
  const body = document.createElement('span');
  body.className = 'wp-quote-text';
  body.textContent = replyExcerpt(rt.text); // textContent — XSS-safe
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'wp-reply-x';
  x.setAttribute('data-wp-icon', 'close');
  x.title = 'Cancel reply';
  x.setAttribute('aria-label', 'Cancel reply');
  x.addEventListener('click', function (e) {
    e.stopPropagation();
    cancelReply();
  });
  el.appendChild(lab);
  el.appendChild(body);
  el.appendChild(x);
}
export function mkQuote(rt: Reply): HTMLElement {
  const q = document.createElement('div');
  q.className = 'wp-quote';
  q.setAttribute('role', 'button');
  q.tabIndex = 0;
  q.title = 'Jump to message';
  const name = document.createElement('span');
  name.className = 'wp-quote-user wp-named';
  name.textContent = displayName(rt.nick, rt.user); // textContent — XSS-safe
  name.style.setProperty('--wp-name', nameColor(rt));
  const body = document.createElement('span');
  body.className = 'wp-quote-text';
  drawQuote(body, rt);
  q.appendChild(name);
  q.appendChild(body);
  function go(e: Event): void {
    e.stopPropagation();
    jumpToMessage(rt.id);
  }
  q.addEventListener('click', go);
  q.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      go(e);
    }
  });
  return q;
}
// Emotes render inside a quote; mention names deliberately do NOT — a pill inside
// someone else's quoted words is noise, and the row itself already carries the ping.
// An attached GIF's is its name: only a word, whatever else goes by it.
export function drawQuote(el: HTMLElement, rt: Reply): void {
  const text = rt.text ?? '';
  el.textContent = rt.gif ? text : ''; // textContent — XSS-safe
  if (!rt.gif) appendEmoteRun(el, text, state.emoteMap, []);
}
function jumpToMessage(id: string): void {
  const row = state.rows.get(String(id));
  if (!row) return; // parent trimmed from the DOM (or never in this session) — no-op
  const el = row.el;
  el.scrollIntoView({ block: 'center' });
  // Own the timer: a re-click within the previous flash's window must cancel that timer,
  // or it fires later and cuts the new flash short instead of letting it run its course.
  if (row.flash) clearTimeout(row.flash);
  el.classList.remove('wp-flash');
  void el.offsetWidth; // reflow: restarts the animation when the row is re-clicked
  el.classList.add('wp-flash');
  row.flash = setTimeout(function () {
    el.classList.remove('wp-flash');
    row.flash = null;
  }, 1200);
}
