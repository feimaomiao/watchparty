import { renderBadge } from './badge.ts';
import { O, state } from './core.ts';
import { placeDock, wireDockHide } from './dock-hide.ts';
import { get, within } from './find.ts';
import { NO_DRAG, contain, dragBox, savePos, wholeView } from './float.ts';
import { prefSet, sidePref } from './prefs.ts';
import { buildSettings, renderSettings } from './settings.ts';

// ---- chat button: always on screen, draggable; where it sits picks the sidebar's side ----
// ---- the pill: chat button + settings + call controls in one draggable dock ----
// The chat button is the pill's first button (unread badge on it); the pill is dragged by
// its grip or background, and the half of the screen it's left on picks the sidebar's side.
export function buildButton(): void {
  const d = buildDock();
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'wp-btn';
  b.title = 'Watch Party chat';
  b.setAttribute('aria-label', 'Watch Party chat');
  b.innerHTML =
    '<span class="material-icons" aria-hidden="true">chat</span><span class="wp-btn-label">Chat</span>' +
    '<span class="wp-badge" style="display:none"></span>';
  b.addEventListener('click', () => O.chatButtonClick());
  d.insertBefore(b, get(d, 'sepcall'));
  state.btn = b;
  placeDock();
  renderBadge();
}

// ---- control dock: settings + the call controls, always on screen and draggable ----
// Everything you'd reach for is here whatever is showing (chat hidden, cameras only, no call):
// ⚙ settings; Call / Join + 📹 when you're not in the call; mic, camera, hide video, chat and
// Leave when you are; voice-only people as name chips.
function buildDock(): HTMLElement {
  const d = document.createElement('div');
  d.className = 'wp-dock wp-dark';
  d.setAttribute('role', 'toolbar');
  d.setAttribute('aria-label', 'Watch Party controls');
  d.innerHTML =
    // Chat | Call | Settings (the chat button goes in first, see buildButton)
    '<span class="wp-dk-grip" aria-hidden="true" title="Drag to move" data-wp-icon="drag_indicator"></span>' +
    '<span class="wp-dk-sep" data-wp="sepcall" aria-hidden="true"></span>' +
    '<span class="wp-dk-seg" data-wp="callseg">' +
    '<button type="button" class="wp-callbtn" data-wp="callbtn" data-wp-icon="call" data-state="hidden" aria-haspopup="menu" aria-expanded="false" hidden></button>' +
    '<span class="wp-dk-incall" data-wp="dkcall" hidden>' +
    '<button type="button" class="wp-cb" data-wp="callmic" data-wp-icon="mic" title="Mute" aria-label="Mute"></button>' +
    '<button type="button" class="wp-cb" data-wp="callcam" data-wp-icon="videocam_off" title="Camera" aria-label="Camera"></button>' +
    '<button type="button" class="wp-cb" data-wp="callpure" title="Pure call: the call fills the screen" aria-label="Pure call" aria-pressed="false" data-wp-icon="crop_free"></button>' +
    '<button type="button" class="wp-cb" data-wp="callpop" title="Video in a new tab" aria-label="Video in a new tab" aria-pressed="false" data-wp-icon="open_in_new"></button>' +
    '<button type="button" class="wp-cb wp-call-leave" data-wp="callleave">Leave</button></span></span>' +
    '<span class="wp-dk-sep" aria-hidden="true"></span>' +
    '<button type="button" class="wp-cb wp-dk-stk" data-wp="stickbtn" title="Stickers: drag an emote onto the movie" aria-label="Stickers" aria-expanded="false" data-wp-icon="emoji_emotions"></button>' +
    '<button type="button" class="wp-cb wp-dk-set" data-wp="settings" title="Settings" aria-label="Settings" data-wp-icon="settings"></button>' +
    '<span class="wp-call-chips" data-wp="callchips"></span>' +
    '<button type="button" class="wp-call-audio" data-wp="callaudio" data-wp-icon="volume_up" style="display:none">Enable call audio</button>' +
    '<span class="wp-call-note" data-wp="callnote"></span>' +
    // Call -> voice or video
    '<div class="wp-callmenu" data-wp="callmenu" role="menu" hidden>' +
    '<button type="button" role="menuitem" data-wp="callbtnvoice" data-wp-icon="mic">Voice only</button>' +
    '<button type="button" role="menuitem" data-wp="callbtncam" data-wp-icon="videocam">Video</button></div>';
  contain(d);
  d.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || within(e, NO_DRAG)) return;
    dragBox(e, d, { view: wholeView }, function (q) {
      // the sidebar docks on the half of the screen the pill was left on
      const side = q.left + q.width / 2 < window.innerWidth / 2 ? 'left' : 'right';
      const changed = side !== sidePref();
      if (changed) prefSet('wp_side', side);
      savePos('wp_dock_pos', d);
      if (changed) O.relayout();
      placeDock();
    });
  });
  document.body.appendChild(d);
  state.dock = d;
  buildSettings();
  O.refreshDevices(); // ready before Settings first opens (enumerateDevices can be slow)
  O.wireDock();
  wireDockHide(d);
  O.renderDock(state.callSnap);
  renderSettings(); // (a reload at #settings: the sheet is up already, so its parts are drawn now)
  placeDock();
  return d;
}
