// Volume: 0..VOL_MAX, this browser's own (wp_room_vol; never the room's).
// Up to 100% it's the <video>'s own volume. Past it an element can't go, so the sound goes through
// a gain and a soft clipper in an AudioContext -- only while boosted (the graph adds output
// latency) and only once the context runs (it needs a click after a reload: 100% until then).
// An element routed into it stays routed (createMediaElementSource is once per element, and a
// routed element sounds only through the graph), so after that its gain does all of it.
// On an iPhone an element's volume can't be set (volumeLocked): any level but 100% goes that way, a movie the call lowers
// too, and none is `muted`.
import { clipCurve } from '../../shared/clip-curve.ts';
import { volumeLocked } from '../../shared/volume-lock.ts';
import { clamp } from '../numbers.ts';
import { duckSetting } from '../settings.ts';
import { say } from '../shown.ts';
import { duckGain } from '../tracks.ts';
import { R } from '../page/core.ts';
import { pref, setPref } from '../page/prefs.ts';

export interface Boost {
  src: MediaElementAudioSourceNode;
  gain: GainNode;
  duck: GainNode;
  lim: WaveShaperNode;
  g: number; // how far down `duck` was last set
}
// VOL_DEFAULT: a movie mix at 100% drowned the call; the call's voices
// start boosted instead (call/sound.ts)
const VOL_MAX = 1.5,
  VOL_DEFAULT = 0.6;
let ctx: AudioContext | null = null,
  volNow: number | null = null, // volume(), for duck ticks
  locked: boolean | null = null; // volumeLocked(); null: not asked yet

// (locked, 100% is what plays until the viewer moves it)
const usual = (): number => (locked ? 1 : VOL_DEFAULT);
function volume(): number {
  const v = +pref('wp_room_vol', String(usual()));
  return isFinite(v) ? clamp(v, 0, VOL_MAX) : usual();
}
function askLock(): void {
  if (locked !== null) return;
  locked = false;
  volumeLocked().then(
    is => {
      locked = is;
      if (is) applyVolume();
    },
    () => {}
  );
}
const needsGraph = (v: number): boolean => v > 1 || (!!locked && v > 0 && v < 1);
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
// (every press until the context runs: a phone just woken, or an output that changed, can refuse the first.
// pointerup too: a finger counts as a click only once it's lifted)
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
  askLock();
  const p = R.P,
    v = (volNow = volume());
  say(R.shown.bar, { volume: Math.round(v * 100) });
  if (!p?.v) return;
  const through = p.boost || needsGraph(v) || needsGraph(v * duckNow()) ? context() : null;
  if (through && through.state !== 'running') {
    through.resume().catch(() => {});
    hearPresses(true);
  } else hearPresses(false);
  if (!p.boost && through?.state === 'running') p.boost = route(p.v, through);
  if (p.boost) {
    p.v.volume = 1;
    p.boost.gain.gain.value = v / VOL_MAX; // (the curve scales it back up)
  } else p.v.volume = Math.min(1, v) * duckNow();
  if (locked) p.v.muted = v === 0;
}

// The call lowers the movie while someone talks: __wpHost.duck() pushes a depth every poll while it's
// above 0. It is the page's, not the player's, so a new <video> picks it up, and the slider and wp_room_vol
// never see it. On .volume until the element is routed; after that .volume stays 1 (above), so the
// graph has its own node for it, ramped: applyVolume() assigns `gain` outright, and on a poll it
// would fight a ramp (and read localStorage: hence volNow). A push holds for DUCK_LEASE_MS: tick()
// lets go if they stop, so the movie can never stay lowered.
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
  if (locked && g < 1) return applyVolume(); // (which routes it)
  const vol = Math.min(1, volNow ?? volume()) * g;
  if (p.v.volume !== vol) p.v.volume = vol;
}
export function duckLease(): void {
  if (pushed.depth > 0 && Date.now() - pushed.at > DUCK_LEASE_MS) duckTo(0);
}

// The bar's speaker button (and m): to 0, and back to what it was (the default after a reload muted)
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
  if (needsGraph(v)) context(); // made during the slider's own input (a gesture), so it runs
  applyVolume();
}
