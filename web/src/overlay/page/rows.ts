import { dict } from '../../shared/dict.ts';
import type { JoinedOut, PresentOut } from '../../shared/protocol.gen.ts';
import { isEmoteOnly, tokenizeEmotes } from '../emotes.ts';
import { gifKey, gifWidth, onlyGif } from '../gifs.ts';
import { messageLine, reactionChips } from '../messages.ts';
import type { ChatMessage, Line } from '../messages.ts';
import { renderBadge } from './badge.ts';
import { wakeChat } from './chat-box.ts';
import { O, state } from './core.ts';
import type { Row } from './core.ts';
import { wakeDock } from './dock-hide.ts';
import { appendTokens, attachedTokens, facePic, myNames } from './draw.ts';
import { find, get } from './find.ts';
import { addDivider, nearBottom, showNewbar, trimMsgRows } from './lines.ts';
import { chatVisible } from './prefs.ts';
import { drawQuote, mkQuote, startReply } from './reply.ts';
import { sendReact } from './wire.ts';

const rowOf = new WeakMap<Element, Row>(); // (one without an id too, which state.rows doesn't have)
const drawnRows = (): Row[] =>
  [...(state.panel?.querySelectorAll('.wp-msg') ?? [])].map(el => rowOf.get(el)).filter(r => r !== undefined);

function react(row: Row, emoji: string): void {
  if (row.el.dataset.wpId) sendReact(row.el.dataset.wpId, emoji);
}
export function renderReacts(row: Row): void {
  const box = find(row.el, 'reacts');
  if (!box) return;
  box.innerHTML = '';
  for (const { emoji, count, mine } of reactionChips(row.reactions, state.user)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wp-chip' + (mine ? ' wp-chip--mine' : '');
    chip.textContent = emoji + ' ' + count;
    chip.setAttribute('aria-pressed', mine ? 'true' : 'false');
    chip.setAttribute('aria-label', emoji + ' ' + count + (mine ? ', you reacted' : ''));
    chip.addEventListener('click', function (e) {
      e.stopPropagation();
      react(row, emoji);
    });
    box.appendChild(chip);
  }
}

function openPicker(row: Row): void {
  const existing = find(row.el, 'picker');
  if (existing) {
    existing.remove();
    return;
  } // toggle
  const picker = document.createElement('div');
  picker.className = 'wp-react-picker';
  picker.setAttribute('data-wp', 'picker');
  state.reactionSet.forEach(function (emoji) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = emoji;
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      react(row, emoji);
      picker.remove();
    });
    picker.appendChild(b);
  });
  row.el.appendChild(picker);
}
// An attached GIF's picture is gone (its owner removed it: the server says so, or it doesn't load): its name
// is drawn, here and on the movie. Until the next `joined`, in case only the connection was. key: gifKey's.
export function gifGone(key: string): void {
  if (state.goneGifs.has(key)) return;
  state.goneGifs.add(key);
  redrawEmotes();
}
// What a message says, in its row, first or again. Nothing but emotes: larger; one GIF alone: large.
function drawText(row: HTMLElement, txt: HTMLElement, m: ChatMessage): void {
  const attached = m.gif,
    tokens = attached ? attachedTokens(attached) : tokenizeEmotes(m.text, state.emoteMap),
    gif = onlyGif(tokens);
  txt.textContent = '';
  appendTokens(txt, tokens, myNames());
  row.classList.toggle('wp-msg--gif', !!gif);
  row.classList.toggle('wp-msg--jumbo', !gif && isEmoteOnly(tokens));
  const img = gif && txt.querySelector<HTMLImageElement>('.wp-gif');
  if (!img) return;
  img.style.width = gifWidth(gif.w ?? 0, gif.h ?? 0) + 'px';
  if (attached) img.onerror = () => gifGone(gifKey(attached));
}
// The `joined` frame (and its history) usually lands before /emotes.json does, so those
// rows were tokenized against an empty map and show emote names as plain words. Each time
// the map arrives or changes, re-tokenize the rows already on screen: only their text and
// quote, so reactions, an open picker and the row's place in a group are left alone.
function redrawMsgEmotes(): void {
  const box = find(state.panel, 'msgs');
  if (!box) return;
  const atBottom = nearBottom(box);
  for (const { el, msg } of drawnRows()) {
    const txt = el.querySelector<HTMLElement>('.wp-text');
    if (txt) drawText(el, txt, msg);
    const quote = el.querySelector<HTMLElement>('.wp-quote-text');
    if (quote && msg.replyTo) drawQuote(quote, msg.replyTo);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}
// ---- account pictures (Settings > You, room-home.js) ----
// user -> picture ids from `joined` (the history's authors) and `who` (joined, present: everyone here,
// '' when they have none). What's on screen follows: the chat's rows here, the call's name cards at
// their next drawing (overlay-call.js).
export function notePics(m: Partial<Pick<JoinedOut, 'pics'>> & Pick<PresentOut, 'who'>): void {
  let changed = false;
  function note(user: string, pic: string): void {
    if ((state.pics[user] || '') !== pic) changed = true;
    state.pics[user] = pic;
  }
  if (m.pics) for (const [user, pic] of Object.entries(m.pics)) note(user, pic);
  for (const p of m.who ?? []) note(p.user, p.pic || '');
  if (changed) for (const { el, msg } of drawnRows()) facePic(el.querySelector('.wp-user'), msg.user);
}

/** A button that shows over a message. */
function rowButton(cls: string, icon: string, title: string, label: string, does: () => void): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.setAttribute('data-wp-icon', icon);
  b.title = title;
  b.setAttribute('aria-label', label);
  b.addEventListener('click', function (e) {
    e.stopPropagation();
    does();
  });
  return b;
}
/** Its row, not on the page yet. grouped: without its name. */
function mkRow(m: ChatMessage, grouped: boolean, line: Line): Row {
  const el = document.createElement('div'),
    row: Row = { el, msg: m, reactions: m.reactions ?? dict(), flash: null },
    name = line.meta.name;
  el.className = 'wp-msg' + (grouped ? ' wp-msg--cont' : '') + (line.mention ? ' wp-msg--mention' : '');
  if (m.replyTo) el.appendChild(mkQuote(m.replyTo)); // first child: its own line, above
  if (line.time) {
    const time = document.createElement('span');
    time.className = 'wp-time';
    time.textContent = line.time; // local wall-clock time
    time.title = line.tip;
    el.appendChild(time);
  }
  if (!grouped) {
    // follow-ups in a block drop the name
    const who = document.createElement('span');
    who.className = 'wp-user wp-named';
    who.textContent = name; // textContent — XSS-safe
    who.style.setProperty('--wp-name', line.color);
    const sep = document.createElement('span');
    sep.className = 'wp-sep';
    sep.textContent = ': ';
    el.appendChild(who);
    facePic(who, m.user);
    el.appendChild(sep);
  }
  const txt = document.createElement('span');
  txt.className = 'wp-text';
  drawText(el, txt, m);
  el.appendChild(txt);
  if (m.id != null) el.dataset.wpId = String(m.id);
  const reacts = document.createElement('div');
  reacts.className = 'wp-reacts';
  reacts.setAttribute('data-wp', 'reacts');
  el.appendChild(reacts);
  el.appendChild(rowButton('wp-react-add', 'add_reaction', 'React', 'Add reaction', () => openPicker(row)));
  el.appendChild(rowButton('wp-reply-add', 'reply', 'Reply', 'Reply', () => startReply(m, name)));
  renderReacts(row);
  return row;
}
/** replay: from the history, which `joined` scrolls and counts once, after all of it. */
export function addMessage(m: ChatMessage, replay?: boolean): void {
  if (!state.panel) return;
  const box = get(state.panel, 'msgs');
  const atBottom = !replay && nearBottom(box); // (no layout read per row of the history)
  const line = messageLine(m, state.lastMsgMeta, { user: state.user, names: myNames() });
  // First unread while the panel is closed gets a "New messages" rule above it. Never
  // during history replay — that would put the marker at the top of the whole backlog.
  const first = !replay && !state.open && !state.dividerShown;
  if (first) addDivider(box);
  const row = mkRow(m, line.grouped && !first, line); // (the first unread names its author, even mid-burst)
  box.appendChild(row.el);
  rowOf.set(row.el, row);
  if (row.el.dataset.wpId) state.rows.set(row.el.dataset.wpId, row);
  state.msgRowCount++;
  state.lastMsgMeta = line.meta;
  trimMsgRows(box);
  if (!replay) seen(state.panel, box, atBottom);
  O.maybeToast(m, replay);
}
/** A live message is in: down to it, or said that it is there. */
function seen(panel: HTMLElement, box: HTMLElement, atBottom: boolean): void {
  if (atBottom) {
    box.scrollTop = box.scrollHeight;
  } else if (state.open) {
    state.newInPanel++;
    showNewbar(panel);
  }
  if (chatVisible()) return wakeChat(true);
  state.unread++;
  renderBadge();
  wakeDock();
}
export function redrawEmotes(): void {
  redrawMsgEmotes();
  O.refreshStickerFaces();
}
