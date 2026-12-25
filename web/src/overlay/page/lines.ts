import type { Waiting } from '../../shared/protocol.gen.ts';
import { state } from './core.ts';
import { find } from './find.ts';
import { setIcon } from './notices.ts';
import { staleReport } from './telemetry.ts';
import { newMsgLabel, sysDisplayText, typingLabel } from '../words.ts';

// Within 40px of the end counts as "following along": new rows keep it pinned there.
export function nearBottom(box: Element): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight < 40;
}
const MAX_MSG_ROWS = 400; // cap on .wp-msg rows kept in the DOM and in state.rows
export function addSystemLine(p: HTMLElement | null, text: string): HTMLElement | null {
  const box = find(p, 'msgs');
  if (!box) return null;
  const atBottom = nearBottom(box);
  const row = document.createElement('div');
  row.className = 'wp-sys';
  const t = document.createElement('span');
  t.className = 'wp-sys-t'; // the flanking hairlines are ::before/::after on the row
  t.textContent = sysDisplayText(text); // textContent — XSS-safe
  row.appendChild(t);
  box.appendChild(row);
  state.msgRowCount++;
  state.lastMsgMeta = null; // a system line breaks an author's message block
  trimMsgRows(box);
  if (atBottom) box.scrollTop = box.scrollHeight;
  return row;
}
// The server's build (a hash of the files it serves): the first one seen is the code this tab
// runs. A room tab stays open across a deploy, so the reconnect's joined then says another --
// and a line in the chat offers the reload (after the history: joined clears it).
export function noteBuild(b: string | undefined): void {
  if (!b) return;
  if (!state.build) {
    state.build = b;
    return;
  }
  if (b === state.build) return;
  staleReport();
  if (!state.panel || find(state.panel, 'reload')) return; // (joined + config.json: one line)
  const row = addSystemLine(state.panel, 'Watch party was updated — reload this page for the new version.');
  if (!row) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'wp-sys-reload';
  btn.textContent = 'Reload';
  btn.setAttribute('data-wp', 'reload');
  btn.addEventListener('click', () => location.reload());
  row.firstElementChild?.appendChild(btn);
}
// "New messages" rule marking where you left off. Placed above the first message that
// arrives while the panel is closed, and cleared once you've engaged again (closed the
// panel, sent something, or rejoined) so the next batch gets a fresh one.
export function addDivider(box: HTMLElement): void {
  const row = document.createElement('div');
  row.className = 'wp-divider';
  row.textContent = 'New messages'; // textContent — XSS-safe
  box.appendChild(row);
  state.dividerShown = true;
}
export function clearDivider(): void {
  for (const old of find(state.panel, 'msgs')?.querySelectorAll('.wp-divider') ?? []) old.remove();
  state.dividerShown = false;
}
// Keep the message box bounded: system lines count too (playback events add up over a long
// session). The `rows` entries for evicted chat rows are dropped alongside the DOM node.
export function trimMsgRows(box: HTMLElement): void {
  while (state.msgRowCount > MAX_MSG_ROWS) {
    const oldest = box.querySelector<HTMLElement>('.wp-msg, .wp-sys');
    if (!oldest) break;
    if (oldest.dataset.wpId) state.rows.delete(oldest.dataset.wpId);
    oldest.remove();
    state.msgRowCount--;
  }
}

export function clearNewbar(p: HTMLElement | null): void {
  state.newInPanel = 0;
  const bar = find(p, 'newbar');
  if (bar) bar.style.display = 'none';
}
export function showNewbar(p: HTMLElement): void {
  const bar = find(p, 'newbar');
  if (!bar) return;
  bar.textContent = newMsgLabel(state.newInPanel);
  setIcon(bar, 'arrow_downward', true);
  bar.style.display = '';
}
export function jumpToLatest(p: HTMLElement): void {
  const box = find(p, 'msgs');
  if (!box) return;
  box.scrollTop = box.scrollHeight;
  clearNewbar(p);
}
export function renderTyping(users: Waiting[]): void {
  const el = find(state.panel, 'typing');
  if (el) el.textContent = typingLabel(users.filter(u => u.user !== state.user).map(u => u.name));
}

// live=false dims the status dot, so "reconnecting…" doesn't sit behind a green light.
export function setStatus(s: string, live: boolean): void {
  const el = find(state.panel, 'status');
  if (!el) return;
  el.textContent = s;
  el.title = '';
  el.classList.toggle('wp-status--off', !live);
}

export function setPresence(users: string[]): void {
  state.present = users;
  setStatus(users.length + ' here', true);
  const el = find(state.panel, 'status');
  if (el) el.title = users.join('\n');
}
