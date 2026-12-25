// The dock's part of the call: its buttons, the Call menu, the chips.
import type { PeerView, Snapshot } from '../call/view.ts';
import { dict } from '../shared/dict.ts';
import { moreChips } from './chips.ts';
import type { MoreChip } from './chips.ts';
import { FLOAT_MARGIN, O, state } from './from-overlay.ts';
import { callEl, callPart, named, setText } from './page.ts';
import { V } from './state.ts';
import { popWin } from './video-tab.ts';
import { callTitle, isSpeaking, menuWords, nameOf } from './words.ts';

// The Call menu (voice only / video) opens beside the Call button: below it when the pill is
// in the top half of the screen, above it otherwise.
export function toggleCallMenu(force?: boolean): void {
  const d = state.dock,
    m = d?.querySelector<HTMLElement>(named('callmenu')),
    btn = d?.querySelector<HTMLButtonElement>(named('callbtn'));
  if (!d || !m || !btn) return;
  const open = (force ?? m.hidden) && !btn.hidden && !btn.disabled;
  if (open === !m.hidden) return;
  m.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (!open) return;
  sayMenu(btn.dataset.state === 'live');
  const r = d.getBoundingClientRect();
  m.classList.toggle('wp-callmenu--up', r.top > window.innerHeight / 2);
  // under the Call button, shifted left if it would run off the screen's right edge
  const left = Math.max(0, btn.offsetLeft),
    room = window.innerWidth - FLOAT_MARGIN - r.left - m.offsetWidth;
  m.style.left = Math.max(-r.left + FLOAT_MARGIN, Math.min(left, room)) + 'px';
  m.querySelector('button')?.focus();
}
function sayMenu(live: boolean): void {
  const words = menuWords(live);
  callPart('callbtnvoice').textContent = words.voice;
  callPart('callbtncam').textContent = words.cam;
}

// The dock's buttons for this snapshot. Every toggle gets a real boolean:
// classList.toggle(name, undefined) FLIPS the class instead of setting it.
export function renderDock(snap: Snapshot | null): void {
  const d = state.dock;
  if (!d) return;
  const view = O.callButtonView(snap),
    inCall = !!snap?.inCall;
  const btn = callPart('callbtn');
  btn.hidden = view.state === 'hidden' || inCall;
  btn.dataset.state = view.state;
  setText(btn, view.text); // (its phone icon: data-wp-icon)
  btn.title = callTitle(view);
  btn.setAttribute('aria-label', btn.title || 'Call');
  btn.toggleAttribute('disabled', view.disabled);
  callPart('dkcall').hidden = !inCall;
  // the call segment (and its separator) only exist once call.js is there
  const noCall = view.state === 'hidden' && !inCall;
  callPart('callseg').hidden = noCall;
  callPart('sepcall').hidden = noCall;
  if (inCall || view.disabled) toggleCallMenu(false);
  if (!callPart('callmenu').hidden) sayMenu(view.state === 'live');
  renderVoices(callPart('callchips'), snap?.inCall ? snap.peers : dict());
  if (snap?.inCall) renderCallButtons(snap.local);
  callPart('callaudio').style.display = snap?.audioBlocked ? '' : 'none';
  callPart('callnote').textContent = snap && snap.pressure >= 2 ? 'Saving bandwidth for the movie' : '';
  O.renderDockLook(); // "Enable call audio" holds it open
  // the dock grows while you're in a call: keep it on screen (and its corner) as it does
  if (d.offsetWidth !== state.dockW) O.placeDock();
}
// Voice-only people's chips, keyed by peer id and updated in place (this runs on every level
// change while anyone talks): kept in peer order ahead of the .wp-more chips.
function renderVoices(chips: HTMLElement, peers: Record<string, PeerView>): void {
  const have = new Map<string, Element>();
  for (const c of [...chips.children]) {
    if (c.classList.contains('wp-more')) continue;
    const id = c.getAttribute('data-peer');
    if (id !== null && !have.has(id)) have.set(id, c);
    else c.remove();
  }
  let last: Element | null = null;
  for (const [id, pr] of Object.entries(peers)) {
    if (pr.remoteCam) continue;
    // voice-only people (names via textContent)
    const chip = have.get(id) ?? document.createElement('span');
    if (!have.delete(id)) chip.setAttribute('data-peer', id);
    const cls =
      'wp-call-chip' + (isSpeaking(pr) ? ' wp-speaking' : '') + (pr.state !== 'connected' ? ' wp-call-chip--wait' : '');
    if (chip.className !== cls) chip.className = cls;
    setText(chip, nameOf(pr));
    O.setIcon(chip, pr.remoteMic ? '' : 'mic_off', true);
    const slot: ChildNode | null = last ? last.nextSibling : chips.firstChild;
    if (chip !== slot) chips.insertBefore(chip, slot);
    last = chip;
  }
  for (const gone of have.values()) gone.remove(); // left the call, turned a camera on, or we left
}
function renderCallButtons(local: Snapshot['local']): void {
  const mic = callPart('callmic'),
    cam = callPart('callcam');
  O.setIcon(mic, local.mic ? 'mic' : 'mic_off');
  mic.setAttribute('aria-pressed', local.mic ? 'false' : 'true');
  mic.title = local.mic ? 'Mute' : 'Unmute';
  cam.classList.toggle('wp-cb--on', local.cam);
  O.setIcon(cam, local.cam ? 'videocam' : 'videocam_off');
  cam.title = local.cam ? 'Turn camera off' : 'Turn camera on';
  switchIs(
    'callpure',
    O.currentLayout().pure,
    'End pure call (for everyone)',
    "Pure call for everyone: the call fills the screen (pauses what's playing)"
  );
  switchIs('callpop', !!popWin(), 'Bring the video back to this tab', 'Video in a new tab (drag it to another screen)');
}
function switchIs(name: string, on: boolean, offText: string, onText: string): void {
  const b = callPart(name);
  b.classList.toggle('wp-cb--on', on);
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.title = on ? offText : onText;
}

// What a chip's click is about: a chip stays, and what it says changes under it.
const chipOf = new WeakMap<Element, MoreChip>();
export function renderMoreChips(snap: Snapshot): void {
  const chips = callEl('callchips'),
    extra = snap.inCall ? V.camExtra : [];
  if (!chips) return;
  if (!extra.length) V.camMoreOpen = false;
  // updated in place (never rebuilt: this runs ~1/s while anyone talks and would eat clicks)
  const have = new Map([...chips.querySelectorAll<HTMLElement>('.wp-more')].map(b => [b.getAttribute('data-key'), b]));
  const keep = new Set<string | null>();
  for (const w of moreChips(extra, V.camMoreOpen, snap.peers, O.camPicks())) {
    const b = have.get(w.key) ?? newChip(w.key);
    chipOf.set(b, w);
    b.className = 'wp-call-chip wp-more' + (w.key === '+' ? ' wp-more-n' : '') + (w.speaking ? ' wp-speaking' : '');
    setText(b, w.text);
    O.setIcon(b, w.icon, true); // after the text: a chip's own ::before is its talking dot
    b.title = w.title;
    if (w.key === '+') b.setAttribute('aria-expanded', V.camMoreOpen ? 'true' : 'false');
    if (b.parentNode !== chips) chips.appendChild(b);
    keep.add(w.key);
  }
  for (const [key, b] of have) if (!keep.has(key)) b.remove();
}
function newChip(key: string): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('data-key', key);
  b.setAttribute('data-wp', key === '+' ? 'camsmore' : 'campick');
  b.addEventListener('click', function () {
    const { who, hidden } = chipOf.get(b) ?? {};
    if (who === undefined) {
      V.camMoreOpen = !V.camMoreOpen;
      O.relayout();
      return;
    }
    V.camMoreOpen = false; // one pick closes the list
    O.setCamPick(who, hidden ? '' : 'pin');
  });
  return b;
}
