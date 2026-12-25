// What the call's controls do, in the dock and in Settings.
import { refreshDevices } from './devices.ts';
import { toggleCallMenu } from './dock.ts';
import { O, state } from './from-overlay.ts';
import { errText, joinCall } from './join.ts';
import { startMicTest, stopMicTest } from './mic.ts';
import { at, callNotify, callPart, hit, inputAt, isOn, named, selectAt } from './page.ts';
import { setPureCall } from './pure-call.ts';
import { callSelectedCaps } from './quality.ts';
import { V } from './state.ts';
import { popOut } from './video-tab.ts';

const onClick = (name: string, does: (e: MouseEvent) => void): void => callPart(name).addEventListener('click', does);

/** The dock was made (again), and the call's parts of Settings. */
export function wireDock(): void {
  const { dock, setPanel } = state;
  if (!dock || !setPanel) return;
  wireCall(dock);
  wireLayout(setPanel);
  wireEffects(setPanel);
  wireDevices(setPanel);
  wirePeople(setPanel);
  wireQuality(setPanel);
}
function wireCall(dock: HTMLElement): void {
  onClick('settings', () => O.openSettings());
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

/** A row of choices (`data-mode` on each): `does` hears the one that was clicked. */
function onMode(sp: HTMLElement, name: string, does: (mode: string) => void): void {
  at(sp, name).addEventListener('click', function (e) {
    const mode = hit(e, '[data-mode]')?.getAttribute('data-mode');
    if (mode != null) does(mode);
  });
}
function onTick(sp: HTMLElement, name: string, does: (on: boolean) => void): void {
  const box = inputAt(sp, name);
  box.addEventListener('change', () => does(box.checked));
}
const keepTick = (key: string, on: boolean): void => O.prefSet(key, on ? '1' : '0');

function wireLayout(sp: HTMLElement): void {
  onMode(sp, 'setdockhide', function (mode) {
    O.prefSet('wp_dock_hide', mode);
    state.dockWokeAt = 0; // restart the countdown with the new delay
    O.wakeDock();
    O.renderDockLook();
    O.renderSettings();
  });
  onMode(sp, 'setchat', function (mode) {
    O.prefSet('wp_chat_mode', mode);
    O.relayout();
    O.wakeChat(true);
  });
  onMode(sp, 'setvideo', function (mode) {
    O.prefSet('wp_video_mode', mode);
    O.relayout();
  });
  onMode(sp, 'setview', function (mode) {
    O.prefSet('wp_video_view', mode);
    O.relayout();
  });
  const camMax = selectAt(sp, 'setcammax');
  camMax.addEventListener('change', function () {
    O.prefSet('wp_cam_max', camMax.value);
    O.relayout();
  });
  // The resting (see-through) background opacity. While sliding, show the resting look so the
  // change is visible even though the chat would otherwise be solid.
  const alpha = inputAt(sp, 'layalpha');
  alpha.addEventListener('input', function () {
    O.prefSet('wp_chat_alpha', String(Number(alpha.value) / 100));
    O.applyChatAlpha();
    at(sp, 'layalphaval').textContent = alpha.value + '%';
    if (state.chatIdleTimer) {
      clearTimeout(state.chatIdleTimer);
      state.chatIdleTimer = null;
    }
    if (document.body.classList.contains('wp-chat-float')) document.body.classList.add('wp-chat-idle');
  });
  onTick(sp, 'layself', function (on) {
    keepTick('wp_selfview', on);
    O.relayout();
  });
  onTick(sp, 'setpure', setPureCall);
  onTick(sp, 'setphotos', function (on) {
    const c = window.__wpCall;
    if (c?.setPhotos) c.setPhotos(on);
    else keepTick('wp_call_photos', on);
    O.relayout();
  });
}
function wireEffects(sp: HTMLElement): void {
  onTick(sp, 'setfxstk', function (on) {
    keepTick('wp_fx_stickers', on);
    if (!on) fadeStickers();
  });
  onTick(sp, 'setfxtoast', function (on) {
    keepTick('wp_fx_toasts', on);
    if (!on) O.dropToasts();
  });
}
/** Other people's: still counted for the budget, just not drawn any more. */
function fadeStickers(): void {
  for (const st of Object.values(state.stickers)) {
    const el = st.el;
    if (st.user === state.user || !el) continue;
    st.el = null;
    el.style.transitionDuration = '300ms';
    el.classList.add('wp-stk--fade');
    setTimeout(() => el.remove(), 320);
  }
}
function wireDevices(sp: HTMLElement): void {
  // in the click handler on purpose: call.js creates its AudioContext right here (see there)
  onTick(sp, 'setvoiceiso', function (on) {
    const c = window.__wpCall;
    if (c?.setVoiceIso) c.setVoiceIso(on);
    else keepTick('wp_voiceiso', on);
    O.relayout();
  });
  for (const kind of ['mic', 'cam', 'spk'] as const) {
    const sel = selectAt(sp, 'dev' + kind);
    sel.addEventListener('change', function () {
      const c = window.__wpCall;
      if (c?.setDevice) c.setDevice(kind, sel.value).then(null, () => {});
      else O.prefSet('wp_dev_' + kind, sel.value);
      if (kind === 'mic' && state.micTest) startMicTest(); // test the newly chosen mic
      O.relayout();
    });
    // a list that changed while it was open is applied once it closes (see fillDevices)
    sel.addEventListener('blur', () => O.renderSettings());
  }
  for (const k of ['ns', 'ec', 'agc'] as const)
    onTick(sp, 'proc' + k, function (on) {
      const c = window.__wpCall,
        set: Partial<Record<'ns' | 'ec' | 'agc', boolean>> = {};
      set[k] = on;
      if (c?.setMicProcessing) void c.setMicProcessing(set);
      else keepTick('wp_mic_' + k, on);
      if (state.micTest) startMicTest();
      O.relayout();
    });
  at(sp, 'mictest').addEventListener('click', function () {
    if (state.micTest) {
      stopMicTest();
      O.renderSettings();
    } else startMicTest();
  });
  at(sp, 'spktest').addEventListener('click', () => void window.__wpCall?.testSpeaker?.());
  navigator.mediaDevices?.addEventListener('devicechange', function () {
    if (state.setOpen) refreshDevices();
  });
}
function wirePeople(sp: HTMLElement): void {
  O.wheelRange(sp, '.wp-person input'); // the wheel turns the volumes
  const people = at(sp, 'people');
  const userOf = (e: Event): string | null => hit(e, '.wp-person')?.getAttribute('data-user') ?? null;
  people.addEventListener('change', function (e) {
    const user = userOf(e);
    if (user !== null && e.target instanceof HTMLSelectElement) O.setCamPick(user, e.target.value);
  });
  people.addEventListener('input', function (e) {
    const user = userOf(e);
    if (user !== null && e.target instanceof HTMLInputElement)
      window.__wpCall?.setPeerVolume?.(user, Number(e.target.value) / 100);
  });
  people.addEventListener('click', function (e) {
    const b = hit(e, '.wp-person-mute'),
      user = userOf(e);
    if (b && user !== null) window.__wpCall?.setPeerVolume?.(user, null, b.getAttribute('aria-pressed') !== 'true');
  });
}
function wireQuality(sp: HTMLElement): void {
  at(sp, 'callqpanel').addEventListener('change', function (e) {
    const c = window.__wpCall,
      prio = hit(e, named('prio'));
    if (!c) return;
    if (!prio) c.setCaps(callSelectedCaps());
    else if (prio instanceof HTMLSelectElement) c.setPrio?.(prio.value);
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
