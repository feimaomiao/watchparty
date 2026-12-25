// Settings > the people in the call: how loud each is here, and whether their camera is shown.
import type { PeerView } from '../call/view.ts';
import { dict } from '../shared/dict.ts';
import { O, state } from './from-overlay.ts';
import { at, byId, setText } from './page.ts';

const PICKS = [
  ['', 'Auto'],
  ['pin', 'Pin'],
  ['hide', 'Hide']
] as const;

interface Row {
  el: HTMLElement;
  name: HTMLElement;
  vol: HTMLInputElement;
  pct: HTMLElement;
  mute: HTMLButtonElement;
  pick: HTMLSelectElement;
}
const rows = new WeakMap<Element, Row>();
function makeRow(user: string): Row {
  const el = document.createElement('div');
  el.className = 'wp-person';
  el.setAttribute('data-user', user);
  const name = document.createElement('span');
  name.className = 'wp-person-name';
  const vol = document.createElement('input');
  vol.type = 'range';
  vol.min = '0';
  vol.max = '200';
  vol.step = '1';
  vol.setAttribute('aria-label', 'Volume');
  const pct = document.createElement('span');
  pct.className = 'wp-person-pct';
  const mute = document.createElement('button');
  mute.type = 'button';
  mute.className = 'wp-cb wp-person-mute';
  const pick = document.createElement('select');
  pick.className = 'wp-set-sel wp-person-pick';
  pick.setAttribute('aria-label', 'Camera');
  for (const [value, text] of PICKS) {
    const op = document.createElement('option');
    op.value = value;
    op.textContent = text;
    pick.appendChild(op);
  }
  pick.title = 'Camera: Auto = rotates in when they talk; Pin = always shown; Hide = never shown (voice still plays)';
  el.append(name, vol, pct, mute, pick);
  const row = { el, name, vol, pct, mute, pick };
  rows.set(el, row);
  return row;
}
function drawRow(row: Row, user: string, pr: PeerView): void {
  row.name.textContent = pr.name || user;
  const inUse = document.activeElement,
    v = String(Math.round((pr.vol ?? 1) * 100));
  if (inUse !== row.vol && row.vol.value !== v) row.vol.value = v;
  const shown = (inUse === row.vol ? row.vol.value : v) + '%';
  row.vol.title = 'Volume ' + shown + ' (only for you; past 100% boosts their voice)';
  setText(row.pct, shown);
  const pick = O.camPicks()[user] || '';
  if (inUse !== row.pick && row.pick.value !== pick) row.pick.value = pick;
  O.setIcon(row.mute, pr.localMute ? 'volume_off' : 'volume_up');
  row.mute.title = pr.localMute ? 'Unmute (only for you)' : 'Mute (only for you)';
  row.mute.setAttribute('aria-pressed', pr.localMute ? 'true' : 'false');
}
// Rows keyed by person, updated in place (this runs ~1/s in a call; a rebuild would make a
// slider jump while it's dragged).
export function renderPeople(s: HTMLElement, inCall: boolean): void {
  const box = at(s, 'people'),
    seen = new Set<string | null>();
  for (const [id, pr] of Object.entries(inCall && state.callSnap ? state.callSnap.peers : dict<PeerView>())) {
    const user = pr.user || id;
    if (seen.has(user)) continue;
    seen.add(user);
    const el = byId(box, 'data-user', user);
    let row = el && rows.get(el);
    if (!row) {
      row = makeRow(user);
      box.appendChild(row.el);
    }
    drawRow(row, user, pr);
  }
  for (const r of [...box.children]) if (!seen.has(r.getAttribute('data-user'))) r.remove();
  // alone in the call there is nobody to list: no heading over nothing
  at(s, 'peoplesec').style.display = box.children.length ? '' : 'none';
}
