// createMediaElementSource works once per element, and a routed element sounds only through the graph.
// An iPhone's element volume can't be set.
import { clipCurve } from '../../shared/clip-curve.ts';
import { needsGraph } from '../../shared/volume-lock.ts';
import { clamp } from '../numbers.ts';
import { duckSetting } from '../settings.ts';
import { say } from '../shown.ts';
import { duckGain } from '../tracks.ts';
import { R } from '../page/core.ts';
import { pref, setPref } from '../page/prefs.ts';
import { askLock, isLocked } from './lock.ts';

export interface Boost {
  src: MediaElementAudioSourceNode;
  gain: GainNode;
  duck: GainNode;
  lim: WaveShaperNode;
  g: number;
}
const VOL_MAX = 1.5,
  VOL_DEFAULT = 0.6;
let ctx: AudioContext | null = null,
  volNow: number | null = null,
  asked = false;

const usual = (): number => (isLocked() ? 1 : VOL_DEFAULT);
function volume(): number {
  const v = +pref('wp_room_vol', String(usual()));
  return isFinite(v) ? clamp(v, 0, VOL_MAX) : usual();
}
function context(): AudioContext | null {
  if (ctx) return ctx;
  try {
    ctx = new AudioContext();
  } catch {
    return null;
  }
  ctx.onstatechange = applyVolume;
  return ctx;
}
// (a phone just woken, or an output that changed, can refuse the first press; a finger counts as a user
// gesture only once it is lifted, hence pointerup too)
function pressed(): void {
  ctx?.resume().then(applyVolume, () => {});
}
function hearPresses(on: boolean): void {
  for (const type of ['pointerdown', 'pointerup'])
    if (on) document.addEventListener(type, pressed, true);
    else document.removeEventListener(type, pressed, true);
}
function route(v: HTMLVideoElement, through: AudioContext): Boost | null {
  try {
    const src = through.createMediaElementSource(v),
      gain = through.createGain(),
      duck = through.createGain(),
      lim = through.createWaveShaper(),
      g = duckNow();
    duck.gain.value = g;
    lim.curve = clipCurve(VOL_MAX);
    src.connect(gain);
    gain.connect(duck);
    duck.connect(lim);
    lim.connect(through.destination);
    return { src, gain, duck, lim, g };
  } catch {
    return null;
  }
}
export function unroute({ src, gain, duck, lim }: Boost): void {
  try {
    for (const node of [src, gain, duck, lim]) node.disconnect();
  } catch {}
}
export function applyVolume(): void {
  if (!asked) askLock(is => is && applyVolume());
  asked = true;
  const p = R.P,
    locked = !!isLocked(),
    v = (volNow = volume());
  say(R.shown.bar, { volume: Math.round(v * 100) });
  if (!p?.v) return;
  const through = p.boost || needsGraph(v, locked) || needsGraph(v * duckNow(), locked) ? context() : null;
  if (through && through.state !== 'running') {
    through.resume().catch(() => {});
    hearPresses(true);
  } else hearPresses(false);
  if (!p.boost && through?.state === 'running') p.boost = route(p.v, through);
  if (p.boost) {
    p.v.volume = 1;
    p.boost.gain.gain.value = v / VOL_MAX;
  } else p.v.volume = Math.min(1, v) * duckNow();
  if (locked) p.v.muted = v === 0;
}

const DUCK_LEASE_MS = 1500,
  DUCK_RAMP_S = 0.015,
  pushed = { depth: 0, at: 0 };
const duckNow = (): number => duckGain(pushed.depth, duckSetting(R.roomMeta).db);
export function duckTo(depth: number): void {
  pushed.depth = clamp(+depth || 0, 0, 1);
  pushed.at = Date.now();
  const p = R.P,
    g = duckNow();
  if (!p?.v) return;
  if (p.boost) {
    if (g !== p.boost.g) {
      p.boost.g = g;
      p.boost.duck.gain.setTargetAtTime(g, p.boost.duck.context.currentTime, DUCK_RAMP_S);
    }
    return;
  }
  if (isLocked() && g < 1) return applyVolume();
  const vol = Math.min(1, volNow ?? volume()) * g;
  if (p.v.volume !== vol) p.v.volume = vol;
}
export function duckLease(): void {
  if (pushed.depth > 0 && Date.now() - pushed.at > DUCK_LEASE_MS) duckTo(0);
}

let unmuteTo: number | null = null;
export function toggleMute(): void {
  const v = volume();
  if (v > 0) {
    unmuteTo = v;
    setVolume(0);
  } else setVolume(unmuteTo || usual());
}
export function setVolume(to: number): void {
  const v = clamp(+to || 0, 0, VOL_MAX);
  setPref('wp_room_vol', v === usual() ? null : String(v));
  if (needsGraph(v, !!isLocked())) context(); // (an AudioContext runs only if made during a user gesture)
  applyVolume();
}
