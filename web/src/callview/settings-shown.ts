// What Settings' Chat, Call and Devices show, as plain data. Pure: settings-draw.ts asks for it, settings-view.tsx draws it.
import type { DeviceList } from '../call/devices.ts';
import type { DeviceKind } from '../call/types.ts';
import type { Snapshot } from '../call/view.ts';
import type { LayoutPrefs } from '../overlay/app.ts';
import { photoStatus } from '../overlay/call.ts';
import type { Choice } from '../ui/setting.tsx';
import { deviceOptions } from './words.ts';

/** Somebody in the call. key: their account, by which the volume and the camera are kept. */
export interface Person {
  readonly key: string;
  readonly name: string;
  readonly volume: number; // %
  readonly muted: boolean;
  readonly camera: string; // 'pin', 'hide', '' by itself
}
export interface SettingsShown {
  // Chat
  chatSits: string;
  idle: string; // the floating chat's background, %
  toasts: boolean;
  stickers: boolean;
  hideAfter: string; // s, '0' never
  // Call
  inCall: boolean;
  people: readonly Person[];
  pure: boolean;
  videoSits: string;
  onScreen: string;
  cameras: string; // at once, '0' all
  self: boolean;
  sendVideo: string;
  sendSound: string;
  getVideo: string;
  getSound: string;
  tight: string;
  photos: boolean;
  photosSay: string;
  // Devices
  mic: Choice;
  cam: Choice;
  spk: Choice;
  micMissing: boolean;
  camMissing: boolean;
  spkMissing: boolean;
  canPickSpeaker: boolean;
  named: boolean; // the browser says what they are called
  testing: boolean;
  isolation: boolean;
  isolationSays: string;
  ns: boolean;
  ec: boolean;
  agc: boolean;
}

/** What it is made from. Without a call.js (yet) it is what this browser kept: `pref`. */
export interface SettingsFrom {
  snap: Snapshot | null;
  layout: LayoutPrefs;
  pref: (key: string, otherwise: string) => string;
  alpha: number;
  hideMs: number;
  devices: DeviceList | null;
  testing: boolean;
  canSink: boolean;
}

export function settingsShown(from: SettingsFrom): SettingsShown {
  const { snap, layout, pref } = from,
    inCall = !!snap?.inCall,
    isolation = snap?.local.voiceIso,
    isolated = isolation ? isolation.want : pref('wp_voiceiso', '0') === '1',
    photos = snap?.photos,
    mine = photos ? photos.mine : pref('wp_call_photos', '0') === '1',
    on = (key: string): boolean => pref(key, '1') !== '0';
  return {
    chatSits: layout.chatMode,
    idle: String(Math.round(from.alpha * 20) * 5), // (the slider's steps)
    toasts: on('wp_fx_toasts'),
    stickers: on('wp_fx_stickers'),
    hideAfter: String(from.hideMs / 1000),
    inCall,
    people: inCall && snap ? peopleShown(snap, layout.pick) : [],
    pure: layout.pure,
    videoSits: layout.videoMode,
    onScreen: layout.view,
    cameras: String(layout.camMax),
    self: layout.self,
    sendVideo: snap?.caps.up.v ?? 'high',
    sendSound: String(snap?.caps.up.a ?? 64000),
    getVideo: snap?.caps.down.v ?? 'high',
    getSound: String(snap?.caps.down.a ?? 64000),
    tight: snap?.prio ?? 'movie',
    photos: mine,
    photosSay: photoStatus(photos, inCall, mine),
    ...devicesShown(from),
    testing: from.testing,
    isolation: isolated,
    isolationSays: inCall && isolation?.want ? isolationSays(isolation) : ''
  };
}

// (volume and camera are one account's, whatever it is in the call with: a row for each)
function peopleShown(snap: Snapshot, picks: Record<string, string>): Person[] {
  const rows = new Map<string, Person>();
  for (const [id, pr] of Object.entries(snap.peers)) {
    const key = pr.user || id;
    rows.set(key, {
      key,
      name: pr.name || key,
      volume: Math.round((pr.vol ?? 1) * 100),
      muted: !!pr.localMute,
      camera: picks[key] ?? ''
    });
  }
  return [...rows.values()];
}

type Devices = 'mic' | 'cam' | 'spk' | 'micMissing' | 'camMissing' | 'spkMissing' | 'canPickSpeaker' | 'named';
function devicesShown(from: SettingsFrom): Pick<SettingsShown, Devices | 'ns' | 'ec' | 'agc'> {
  const { snap, pref, devices } = from,
    // (call.js says all of these together)
    local = snap?.local.dev ? snap.local : null,
    miss = local?.devMiss,
    on = (key: string): boolean => pref(key, '1') !== '0';
  const choice = (kind: DeviceKind): Choice => {
    const value = local ? local.dev[kind] : pref('wp_dev_' + kind, '');
    return { value, options: deviceOptions(kind, devices?.[kind] ?? [], value) };
  };
  return {
    mic: choice('mic'),
    cam: choice('cam'),
    spk: choice('spk'),
    micMissing: !!miss?.mic,
    camMissing: !!miss?.cam,
    spkMissing: !!miss?.spk,
    canPickSpeaker: local ? local.canSink : from.canSink,
    named: !!devices?.labeled,
    ns: local ? local.proc.ns : on('wp_mic_ns'),
    ec: local ? local.proc.ec : on('wp_mic_ec'),
    agc: local ? local.proc.agc : on('wp_mic_agc')
  };
}

/** What voice isolation, once wanted, came to. */
function isolationSays({ state, err }: Snapshot['local']['voiceIso']): string {
  switch (state) {
    case 'off':
      return '';
    case 'on':
      return 'On.';
    case 'starting':
      return 'Starting…';
    case 'failed':
      return "Couldn't start (" + (err || 'error') + '), so your normal microphone is on.';
  }
}

/** The ticks the call may take a moment over: a microphone is opened again, or the server asked. */
export type Ticked = 'pure' | 'isolation' | 'ns' | 'ec' | 'agc' | 'photos';
const ASKED_MS = 3000;
/** Shows a tick as it was left until the call says so too, or `ASKED_MS` have gone by: then it didn't. */
export function createAsked(clock: () => number) {
  const asked = new Map<Ticked, { on: boolean; until: number }>();
  return {
    ask: (tick: Ticked, on: boolean): void => void asked.set(tick, { on, until: clock() + ASKED_MS }),
    over(now: SettingsShown): SettingsShown {
      const shown = { ...now };
      for (const [tick, { on, until }] of asked)
        if (now[tick] === on || clock() >= until) asked.delete(tick);
        else shown[tick] = on;
      return shown;
    }
  };
}
