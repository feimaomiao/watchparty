// Settings' Chat, Call and Devices: what they show (settings-shown.ts), kept while the page's Settings are up, and what
// each of their controls does. They are parts of the sheet of the room's page, which says so as it opens, shows another
// part or closes (`wp-settings`).
import type { DeviceKind } from '../call/types.ts';
import { relayout } from '../overlay/page/asks.ts';
import { wakeChat } from '../overlay/page/chat-box.ts';
import { state } from '../overlay/page/core.ts';
import { renderDockLook, wakeDock } from '../overlay/page/dock-hide.ts';
import { applyChatAlpha, prefSet, setCamPick } from '../overlay/page/prefs.ts';
import { dropToasts } from '../stickers/toasts.ts';
import { refreshDevices } from './devices.ts';
import { dockStore } from './dock-store.ts';
import { drawDock } from './dock.ts';
import { startMicTest, stopMicTest } from './mic-test.ts';
import { setPureCall } from './pure-call.ts';
import { asked, devicesSeen, renderSettings, settingsStore } from './settings-draw.ts';
import type { Ticked } from './settings-shown.ts';
import { V } from './state.ts';

export function hearSettings(): void {
  // up already (a reload at #settings): its wp-settings came before this listened
  drawDock({ settings: document.body.classList.contains('wp-settings-open') });
  window.addEventListener('wp-settings', ({ detail }) => {
    const was = dockStore.get().settings;
    drawDock({ settings: detail.open });
    V.setPart = detail.part;
    if (!devicesSeen()) stopMicTest(); // (one still being asked for too)
    if (detail.open && !was) refreshDevices(); // (plugged in or out since)
    renderSettings();
    if (detail.open !== was) renderDockLook();
  });
  navigator.mediaDevices?.addEventListener('devicechange', () => {
    if (dockStore.get().settings) refreshDevices();
  });
}

// ---- what the controls do ----
const keepTick = (key: string, on: boolean): void => prefSet(key, on ? '1' : '0');
function ask(tick: Ticked, on: boolean): void {
  asked.ask(tick, on);
  renderSettings();
}
/** A setting of the layout. */
const lay =
  (key: string) =>
  (value: string): void => {
    prefSet(key, value);
    relayout();
  };

export const chat = {
  sits: (mode: string): void => {
    lay('wp_chat_mode')(mode);
    wakeChat(true);
  },
  /** While it slides the chat looks as it does at rest, or one wouldn't see the change. */
  idle: (percent: string): void => {
    prefSet('wp_chat_alpha', String(Number(percent) / 100));
    applyChatAlpha();
    renderSettings();
    if (state.chatIdleTimer) {
      clearTimeout(state.chatIdleTimer);
      state.chatIdleTimer = null;
    }
    if (document.body.classList.contains('wp-chat-float')) document.body.classList.add('wp-chat-idle');
  },
  toasts: (on: boolean): void => {
    keepTick('wp_fx_toasts', on);
    if (!on) dropToasts();
    renderSettings();
  },
  stickers: (on: boolean): void => {
    keepTick('wp_fx_stickers', on);
    if (!on) fadeStickers();
    renderSettings();
  },
  hideAfter: (seconds: string): void => {
    prefSet('wp_dock_hide', seconds);
    state.dockWokeAt = 0; // restart the countdown with the new delay
    wakeDock();
    renderDockLook();
    renderSettings();
  }
};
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

type Limits = Record<'up' | 'down', { v: string; a: number }>;
export const call = {
  volume: (user: string, percent: string): void => window.__wpCall?.setPeerVolume?.(user, Number(percent) / 100),
  mute: (user: string, on: boolean): void => window.__wpCall?.setPeerVolume?.(user, null, on),
  camera: (user: string, pick: string): void => setCamPick(user, pick),
  pure: (on: boolean): void => {
    ask('pure', on);
    setPureCall(on);
  },
  videoSits: lay('wp_video_mode'),
  onScreen: lay('wp_video_view'),
  cameras: lay('wp_cam_max'),
  self: (on: boolean): void => lay('wp_selfview')(on ? '1' : '0'),
  limit: (way: 'up' | 'down', what: 'v' | 'a', value: string): void => {
    const { sendVideo, sendSound, getVideo, getSound } = settingsStore.get(),
      limits: Limits = { up: { v: sendVideo, a: Number(sendSound) }, down: { v: getVideo, a: Number(getSound) } };
    if (what === 'v') limits[way].v = value;
    else limits[way].a = Number(value);
    window.__wpCall?.setCaps(limits);
  },
  tight: (first: string): void => window.__wpCall?.setPrio?.(first),
  photos: (on: boolean): void => {
    const c = window.__wpCall;
    ask('photos', on);
    if (c?.setPhotos) c.setPhotos(on);
    else keepTick('wp_call_photos', on);
    relayout();
  }
};

export const devices = {
  pick: (kind: DeviceKind, id: string): void => {
    const c = window.__wpCall;
    if (c?.setDevice) c.setDevice(kind, id).then(null, () => {});
    else prefSet('wp_dev_' + kind, id);
    if (kind === 'mic' && state.micTest) startMicTest(); // test the newly chosen mic
    relayout();
  },
  testMic: (): void => {
    if (state.micTest) {
      stopMicTest();
      renderSettings();
    } else startMicTest();
  },
  testSpeaker: (): void => void window.__wpCall?.testSpeaker?.(),
  /** In the click on purpose: call.js makes its AudioContext right here (see there). */
  isolation: (on: boolean): void => {
    const c = window.__wpCall;
    ask('isolation', on);
    if (c?.setVoiceIso) c.setVoiceIso(on);
    else keepTick('wp_voiceiso', on);
    relayout();
  },
  processing: (what: 'ns' | 'ec' | 'agc', on: boolean): void => {
    const c = window.__wpCall,
      set: Partial<Record<typeof what, boolean>> = {};
    set[what] = on;
    ask(what, on);
    if (c?.setMicProcessing) void c.setMicProcessing(set);
    else keepTick('wp_mic_' + what, on);
    if (state.micTest) startMicTest();
    relayout();
  }
};
