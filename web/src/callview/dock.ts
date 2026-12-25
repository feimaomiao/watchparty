// The dock: what it shows (dock-shown.ts), kept, and what its buttons do. Where it is, and when it hides, are
// chat-overlay.js's (overlay/page/dock.ts, dock-hide.ts).
import type { Snapshot } from '../call/view.ts';
import { createStore, keepRows } from '../ui/store.ts';
import { moreChips, type MoreChip } from './chips.ts';
import { NOTHING, callShown, type DockShown } from './dock-shown.ts';
import { draw } from './draw.ts';
import { O, state } from './from-overlay.ts';
import { errText, joinCall } from './join.ts';
import { callNotify, hit, named } from './page.ts';
import { V } from './state.ts';
import { popWin } from './video-tab.ts';

export const dockStore = createStore<DockShown>(NOTHING);

const shows = (el: Element): boolean => el.isConnected && el.getClientRects().length > 0;
/** What has the keyboard: a button that was clicked has the focus too, but the next key is the player's again. */
const byKeys = (): Element | null => {
  const el = document.activeElement;
  return el?.matches(':focus-visible') ? el : null;
};
/** Gives it to the first of these buttons that is there. */
function focusOn(...names: string[]): void {
  for (const name of names) {
    const el = state.dock?.querySelector<HTMLElement>(named(name));
    if (!el || !shows(el)) continue;
    el.focus();
    return;
  }
}
const first = (): string => (dockStore.get().inCall ? 'callmic' : 'callbtn');
/**
 * Draws what is new of it. What has the keyboard may go with that (Leave, a chip that was picked): then what came in its
 * place has it.
 */
export function drawDock(next: Partial<DockShown>): void {
  const at = byKeys(),
    was = at && state.dock?.contains(at) ? at : null;
  if (!draw(dockStore, next) || !was || shows(was)) return;
  if (was.matches(named('campick'))) focusOn('camsmore', first());
  else focusOn(first());
}

/** The chat's button: whether the chat is on screen, and what is unread. */
export const chatButton = (chat: boolean, unread: string): void => drawDock({ chat, unread });

/** The call's buttons and who is in it, at each thing the call says. */
export function renderDock(snap: Snapshot | null): void {
  const now = callShown(snap, O.callButtonView(snap), O.currentLayout().pure, !!popWin());
  if (now.inCall || now.callOff) toggleCallMenu(false);
  drawDock({ ...now, voices: keepRows(dockStore.get().voices, now.voices) });
  O.renderDockLook(); // ("Enable call audio" holds it open; and wider in a call, it is put back into the screen)
}

/** The cameras outside this viewer's rotation, once that is known. */
export function renderMoreChips(snap: Snapshot): void {
  const extra = snap.inCall ? V.camExtra : [];
  if (!extra.length) V.camMoreOpen = false;
  const was = dockStore.get().more,
    more = keepRows(was, moreChips(extra, V.camMoreOpen, snap.peers, O.camPicks()));
  drawDock({ more, moreOpen: V.camMoreOpen });
  if (more !== was) O.renderDockLook(); // (they make it wider)
}
/** A click on one: "+N" lists them, and a pick closes that list. */
export function pickChip({ who, hidden }: MoreChip): void {
  V.camMoreOpen = who === undefined && !V.camMoreOpen;
  if (who === undefined) O.relayout();
  else O.setCamPick(who, hidden ? '' : 'pin');
}

/** The Call menu (voice only, or video): below the dock in the upper half of the screen, else above it. */
export function toggleCallMenu(force?: boolean): void {
  const { menu, call, callOff, inCall } = dockStore.get(),
    open = (force ?? !menu) && !callOff && !inCall && call !== 'hidden';
  if (open === menu) return;
  state.menuOpen = open; // (the dock stays while it is open)
  const top = state.dock?.getBoundingClientRect().top ?? 0;
  drawDock(open ? { menu: true, menuUp: top > window.innerHeight / 2 } : { menu: false });
}
/** Into the call: in this very click, which the browser's prompt and voice isolation's AudioContext need. */
export function join(cam: boolean): void {
  const keys = !!byKeys();
  toggleCallMenu(false);
  void joinCall(cam).then(function () {
    // (Call was off while the browser asked, and lost the focus that the menu gave back)
    const at = document.activeElement;
    if (keys && (!at || at === document.body || !shows(at) || at.closest(named('callmenu')))) focusOn(first());
  });
}

export function toggleMic(): void {
  if (state.callSnap) window.__wpCall?.setMic(!state.callSnap.local.mic);
}
export function toggleCam(): void {
  const c = window.__wpCall,
    snap = state.callSnap;
  if (!c || !snap) return;
  // a click while asking cancels
  c.setCam(!(snap.local.cam || snap.local.camPending)).then(null, function (e: unknown) {
    c.reportEvent?.({ ev: 'cam-fail', err: errText(e) });
    callNotify('Camera unavailable (permission denied or in use).');
  });
}
export const hearCall = (): void => window.__wpCall?.resumeAudio();

/** (The browser's own event, not React's: the stack then says who clicked, and not how React handed it on.) */
export function hearLeave(dock: HTMLElement): void {
  dock.addEventListener('click', function (e) {
    if (hit(e, named('callleave'))) window.__wpCall?.leave(leaveWhy(e));
  });
}
// A Leave click, described for the call telemetry: a real mouse (trusted, detail > 0, where),
// or a script/keyboard (detail 0) -- then the stack names who clicked it.
function leaveWhy(e: MouseEvent): string {
  const look = state.dock?.classList.contains('wp-dock--gone') ? 'gone' : 'shown';
  const st = String(new Error().stack || '')
    .split('\n')
    .slice(2, 6)
    .map(l =>
      l
        .replace(/^\s*at\s*/, '')
        .replace(/https?:\/\/[^\s)]*\//g, '')
        .replace(/\?[^:\s)]*/g, '')
    )
    .join(' < ');
  return (
    'button t=' +
    (e.isTrusted ? 1 : 0) +
    ' d=' +
    e.detail +
    ' xy=' +
    Math.round(e.clientX) +
    ',' +
    Math.round(e.clientY) +
    ' dock=' +
    look +
    ' shown=' +
    (state.dockShownAt ? Date.now() - state.dockShownAt : '-') +
    ' | ' +
    st
  );
}
