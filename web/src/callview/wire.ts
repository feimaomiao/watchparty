// What the call's controls in the dock do.
import { toggleCallMenu } from './dock.ts';
import { O, state } from './from-overlay.ts';
import { errText, joinCall } from './join.ts';
import { callNotify, callPart, isOn, named } from './page.ts';
import { setPureCall } from './pure-call.ts';
import { openSettings } from './settings.ts';
import { V } from './state.ts';
import { popOut } from './video-tab.ts';

const onClick = (name: string, does: (e: MouseEvent) => void): void => callPart(name).addEventListener('click', does);

/** The dock was made (again). */
export function wireDock(): void {
  const { dock } = state;
  if (dock) wireCall(dock);
}
function wireCall(dock: HTMLElement): void {
  onClick('settings', () => openSettings());
  onClick('stickbtn', () => O.toggleTray());
  // Call / Join opens the voice-or-video menu; picking one joins (inside that click, which
  // voice isolation's AudioContext needs)
  onClick('callbtn', () => toggleCallMenu());
  onClick('callbtnvoice', function () {
    toggleCallMenu(false);
    void joinCall(false);
  });
  onClick('callbtncam', function () {
    toggleCallMenu(false);
    void joinCall(true);
  });
  if (!V.menuOutside) {
    // once per page: the dock may be rebuilt
    V.menuOutside = true;
    document.addEventListener('mousedown', function (e) {
      const d = state.dock,
        m = d?.querySelector<HTMLElement>(named('callmenu')),
        b = d?.querySelector(named('callbtn')) ?? null;
      if (m && !m.hidden && !isOn(e, m) && !isOn(e, b)) toggleCallMenu(false);
    });
  }
  dock.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') toggleCallMenu(false);
  });
  onClick('callmic', function () {
    if (state.callSnap) window.__wpCall?.setMic(!state.callSnap.local.mic);
  });
  onClick('callcam', function () {
    const c = window.__wpCall,
      snap = state.callSnap;
    if (!c || !snap) return;
    // a click while asking cancels
    c.setCam(!(snap.local.cam || snap.local.camPending)).then(null, function (e: unknown) {
      c.reportEvent?.({ ev: 'cam-fail', err: errText(e) });
      callNotify('Camera unavailable (permission denied or in use).');
    });
  });
  onClick('callpure', () => setPureCall(!O.layoutPrefs().pure));
  onClick('callpop', () => popOut()); // window.open: in the click
  onClick('callleave', function (e) {
    window.__wpCall?.leave(leaveWhy(e));
  });
  onClick('callaudio', () => window.__wpCall?.resumeAudio());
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
