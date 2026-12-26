import type { Snapshot } from '../call/view.ts';
import type { LayoutPrefs } from '../overlay/app.ts';
import { photoStatus } from '../overlay/call.ts';
import type { DeviceKind, DeviceList } from '../shared/devices.ts';
import type { Choice } from '../ui/setting.tsx';
import { deviceOptions } from './words.ts';

export type CamChoice = 'pin' | 'hide' | '';
export interface Person {
  readonly key: string;
  readonly name: string;
  readonly volume: number;
  readonly muted: boolean;
  readonly camera: CamChoice;
}
export interface SettingsShown {
  chatSits: string;
  idle: string;
  toasts: boolean;
  stickers: boolean;
  hideAfter: string;
  inCall: boolean;
  people: readonly Person[];
  pure: boolean;
  videoSits: string;
  onScreen: string;
  cameras: string;
  self: boolean;
  sendVideo: string;
  sendSound: string;
  getVideo: string;
  getSound: string;
  tight: string;
  photos: boolean;
  photosSay: string;
  mic: Choice;
  cam: Choice;
  spk: Choice;
  micMissing: boolean;
  camMissing: boolean;
  spkMissing: boolean;
  canPickSpeaker: boolean;
  named: boolean;
  testing: boolean;
  isolation: boolean;
  isolationSays: string;
  ns: boolean;
  ec: boolean;
  agc: boolean;
}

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
    idle: String(Math.round(from.alpha * 20) * 5),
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

const camChoice = (pick: string | undefined): CamChoice => (pick === 'pin' || pick === 'hide' ? pick : '');

function peopleShown(snap: Snapshot, picks: Record<string, string>): Person[] {
  const rows = new Map<string, Person>();
  for (const [id, pr] of Object.entries(snap.peers)) {
    const key = pr.user || id;
    rows.set(key, {
      key,
      name: pr.name || key,
      volume: Math.round((pr.vol ?? 1) * 100),
      muted: !!pr.localMute,
      camera: camChoice(picks[key])
    });
  }
  return [...rows.values()];
}

type Devices = 'mic' | 'cam' | 'spk' | 'micMissing' | 'camMissing' | 'spkMissing' | 'canPickSpeaker' | 'named';
function devicesShown(from: SettingsFrom): Pick<SettingsShown, Devices | 'ns' | 'ec' | 'agc'> {
  const { snap, pref, devices } = from,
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

export type Ticked = 'pure' | 'isolation' | 'ns' | 'ec' | 'agc' | 'photos';
const ASKED_MS = 3000;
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
