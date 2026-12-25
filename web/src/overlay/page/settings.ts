import { photoStatus } from '../call.ts';
import { host } from '../../room/host.ts';
import type { Snapshot } from '../../call/view.ts';
import { O, state } from './core.ts';
import { find, get, input, select } from './find.ts';
import { renderDockLook } from './dock-hide.ts';
import { CAM_MAX, chatAlpha, dockIdleMs, layoutPrefs, prefGet } from './prefs.ts';
import { setItem, setPart, setSeg, setTick } from '../settings-html.ts';
import type { Choice } from '../settings-html.ts';

export function buildSettings(): void {
  const s = document.createElement('div');
  s.className = 'wp-setpanel';
  s.setAttribute('data-wp', 'laymenu');
  const SITS: Choice[] = [
    ['sidebar', 'Sidebar'],
    ['float', 'Floating']
  ];
  s.innerHTML =
    setPart(
      'chat',
      'Chat',
      'chat',
      setItem(
        'Where the chat sits',
        'Drag the chat and call buttons across the screen to switch sides.',
        setSeg('setchat', 'Where the chat sits', SITS)
      ) +
        '<label class="wp-set-item wp-lay-alpha" data-wp="layalpharow"><span class="wp-set-name">Background when idle</span>' +
        '<input type="range" min="10" max="95" step="5" data-wp="layalpha" aria-label="Floating chat background opacity when idle">' +
        '<output data-wp="layalphaval"></output></label>' +
        setTick('Pop-ups for new messages', 'Over the video, while the chat is closed.', 'setfxtoast') +
        setTick('Stickers others send', 'Over the video.', 'setfxstk') +
        setItem(
          'Hide the chat and call buttons',
          'Once the mouse stops. Moving it brings them back.',
          setSeg('setdockhide', 'Hide the chat and call buttons', [
            ['0', 'Never', 'Always show the chat and call buttons'],
            ['3', 'After 3 s', 'Hide 3 s after the mouse stops'],
            ['10', 'After 10 s', 'Hide 10 s after the mouse stops']
          ])
        )
    ) +
    // in a call, its people first; then how its video sits, its quality and its photos
    setPart(
      'call',
      'Call',
      'call',
      '<div data-wp="peoplesec"><h4>People</h4><div class="wp-people" data-wp="people"></div><h4>Video</h4></div>' +
        setTick(
          'Pure call',
          'The call fills the screen for everyone in it, and the movie pauses.',
          'setpure',
          'data-wp="setpuresec"'
        ) +
        setItem('Where the video sits', '', setSeg('setvideo', 'Where the video sits', SITS)) +
        setItem(
          'Who is on screen',
          'Speaker shows whoever is talking large.',
          setSeg('setview', 'Who is on screen', [
            ['speaker', 'Speaker', 'Whoever is talking large, the others in a strip'],
            ['everyone', 'Everyone', 'A picture per person']
          ])
        ) +
        setItem(
          'Cameras shown at once',
          'With more than that, whoever talks comes in.',
          '<select class="wp-set-sel wp-set-short" data-wp="setcammax" aria-label="Cameras shown at once"></select>'
        ) +
        setTick('Show my own camera', '', 'layself') +
        '<div class="wp-call-q" data-wp="callqpanel"><h4>Quality</h4>' +
        setItem(
          'You send',
          '',
          '<span class="wp-set-two"><select class="wp-set-sel" data-wp="cap-up-v" aria-label="Video you send"></select>' +
            '<select class="wp-set-sel" data-wp="cap-up-a" aria-label="Sound you send"></select></span>'
        ) +
        setItem(
          'You receive, at most',
          '1080p needs a pure call, or your own copy playing.',
          '<span class="wp-set-two"><select class="wp-set-sel" data-wp="cap-down-v" aria-label="The most video you receive"></select>' +
            '<select class="wp-set-sel" data-wp="cap-down-a" aria-label="The most sound you receive"></select></span>'
        ) +
        setItem(
          'When the connection is tight',
          'The other gives way: cameras lose quality, or the movie may pause.',
          '<select class="wp-set-sel" data-wp="prio" aria-label="When the connection is tight">' +
            '<option value="movie">Keep the movie smooth</option><option value="cams">Keep the cameras sharp</option></select>'
        ) +
        '</div><h4>Photos</h4>' +
        setTick(
          'Allow call photos',
          "Full-quality photos from each other's cameras, once everyone in the call allows them. You see when someone takes yours.",
          'setphotos'
        ) +
        '<div class="wp-set-note" data-wp="photonote"></div>'
    ) +
    // what the call hears and sees you with, and plays through
    setPart(
      'devices',
      'Devices',
      'mic',
      setItem('Microphone', '', '<select class="wp-set-sel" data-wp="devmic" aria-label="Microphone"></select>') +
        '<div class="wp-set-note wp-set-warn" data-wp="micnote"></div>' +
        setItem(
          'Microphone level',
          '',
          '<span class="wp-set-two"><span class="wp-q-meter" title="Your microphone level"><i data-wp="callmeter"></i></span>' +
            '<button type="button" class="wp-cb wp-set-btn" data-wp="mictest">Test mic</button></span>'
        ) +
        setItem('Camera', '', '<select class="wp-set-sel" data-wp="devcam" aria-label="Camera"></select>') +
        '<div class="wp-set-note wp-set-warn" data-wp="camnote"></div>' +
        '<div data-wp="spksec">' +
        setItem(
          'Speaker',
          'For call voices only, not the movie.',
          '<span class="wp-set-two"><select class="wp-set-sel" data-wp="devspk" aria-label="Speaker"></select>' +
            '<button type="button" class="wp-cb wp-set-btn" data-wp="spktest" aria-label="Test the speaker">Test</button></span>'
        ) +
        '<div class="wp-set-note wp-set-warn" data-wp="spknote"></div></div>' +
        '<div class="wp-set-note" data-wp="devnote"></div>' +
        '<h4>How your voice sounds</h4>' +
        setTick(
          'Voice isolation',
          'Filters out background noise and keeps your mic quiet between words.',
          'setvoiceiso'
        ) +
        '<div class="wp-set-note" data-wp="voiceisonote"></div>' +
        setTick('Noise suppression', '', 'procns') +
        setTick('Echo cancellation', 'With headphones, your voice is cleaner with this off.', 'procec') +
        setTick('Automatic volume', '', 'procagc')
    );
  try {
    host().settingsSlot()?.appendChild(s);
  } catch {}
  state.setPanel = s;
  // up already (a reload at #settings): its wp-settings came before this listened
  state.setOpen = document.body.classList.contains('wp-settings-open');
  window.addEventListener('wp-settings', function (e) {
    const up = !!e.detail?.open,
      part = e.detail?.part;
    if (up === state.setOpen) {
      if (up && part && part !== 'devices' && state.micTest) {
        O.stopMicTest(); // (another part took its place: no mic held for a test no one sees)
        renderSettings();
      }
      return;
    }
    state.setOpen = up;
    if (up)
      O.refreshDevices(); // (plugged in or out since)
    else {
      O.stopMicTest(); // no mic held, or measured, for parts no one sees
      O.stopMicMeter();
    }
    renderSettings();
    renderDockLook();
  });
  host().settingsChanged(); // (the jump bar, if the sheet is up)
}
// The dock's ⚙: the sheet, at the call's part in a call (its people, its quality), else at the chat's
export function openSettings(): void {
  O.toggleCallMenu(false);
  if (state.tray) O.toggleTray(false);
  try {
    host().openSettings(state.callSnap?.inCall ? 'call' : 'chat');
  } catch {}
}
// Mirrors the prefs into the parts whenever the layout is applied (in or out of a call), while the
// sheet is up.
export function renderSettings(): void {
  const s = state.setPanel,
    btn = find(state.dock, 'settings');
  if (!s || !btn) return;
  btn.classList.toggle('wp-cb--on', state.setOpen);
  if (!state.setOpen) return;
  const inCall = !!state.callSnap?.inCall;
  renderChatPart(s);
  renderCallPart(s, inCall);
  renderVoiceIso(s, inCall);
  // call quality needs a call: shown only while in one
  show(get(s, 'callqpanel'), inCall);
  if (inCall) O.renderCallQuality();
  O.renderDevices(s, inCall);
  O.renderPeople(s, inCall);
  // the level meter: your live call mic, or the pre-join test stream
  const heard = (inCall && state.callSnap?.local?.stream) || state.micTest,
    live = heard?.getAudioTracks()[0];
  if (live && O.meter?.track !== live) O.startMicMeter(live);
  else if (!live && O.meter) O.stopMicMeter();
}
const show = (el: HTMLElement, on: boolean): void => void (el.style.display = on ? '' : 'none');
/** One of a few: which is on. */
function pick(s: HTMLElement, name: string, on: string): void {
  for (const b of get(s, name).querySelectorAll('[data-mode]'))
    b.setAttribute('aria-checked', b.getAttribute('data-mode') === on ? 'true' : 'false');
}
/** A line under a setting, gone when it says nothing. */
function note(s: HTMLElement, name: string, text: string): void {
  const el = get(s, name);
  el.textContent = text;
  show(el, !!text);
}
function renderChatPart(s: HTMLElement): void {
  const { chatMode } = layoutPrefs();
  pick(s, 'setdockhide', String(dockIdleMs() / 1000));
  pick(s, 'setchat', chatMode);
  input(s, 'setfxstk').checked = O.fxPref('wp_fx_stickers');
  input(s, 'setfxtoast').checked = O.fxPref('wp_fx_toasts');
  show(get(s, 'layalpharow'), chatMode === 'float');
  const al = input(s, 'layalpha'),
    pct = String(Math.round(chatAlpha() * 100));
  if (al.value !== pct && document.activeElement !== al) al.value = pct;
  get(s, 'layalphaval').textContent = al.value + '%';
}
function renderCallPart(s: HTMLElement, inCall: boolean): void {
  const prefs = layoutPrefs();
  pick(s, 'setvideo', prefs.videoMode);
  pick(s, 'setview', prefs.view);
  const cm = select(s, 'setcammax');
  if (!cm.options.length) for (const n of CAM_MAX) cm.add(new Option(n ? String(n) : 'All', String(n)));
  if (document.activeElement !== cm) cm.value = String(prefs.camMax);
  input(s, 'layself').checked = prefs.self;
  input(s, 'setpure').checked = prefs.pure;
  show(get(s, 'setpuresec'), inCall);
  const photos = state.callSnap?.photos,
    mine = photos ? !!photos.mine : prefGet('wp_call_photos', '0') === '1';
  input(s, 'setphotos').checked = mine;
  note(s, 'photonote', photoStatus(photos, inCall, mine));
}
/** Voice isolation: the setting, and in a call what actually happened. */
function renderVoiceIso(s: HTMLElement, inCall: boolean): void {
  const vi = state.callSnap?.local?.voiceIso;
  input(s, 'setvoiceiso').checked = vi ? !!vi.want : prefGet('wp_voiceiso', '0') === '1';
  note(s, 'voiceisonote', inCall && vi?.want ? voiceIsoSays(vi) : '');
}
function voiceIsoSays(vi: Snapshot['local']['voiceIso']): string {
  switch (vi.state) {
    case 'off':
      return '';
    case 'on':
      return 'On.';
    case 'starting':
      return 'Starting…';
    case 'failed':
      return "Couldn't start (" + (vi.err || 'error') + '), so your normal microphone is on.';
  }
}
