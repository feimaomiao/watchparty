// The quality tiers of a call: what each sends, what a person may ask for, and what holds a link at one.
import { parseJson } from '../shared/json.ts';
import { number, shape, text } from '../shared/shape.ts';

export const VIDEO = [
  { name: 'off', h: 0, fps: 0, bps: 0 },
  { name: 'low', h: 360, fps: 15, bps: 150000 },
  { name: 'med', h: 540, fps: 24, bps: 500000 },
  { name: 'high', h: 720, fps: 30, bps: 1200000 }, // the ceiling whenever a movie may stream (09-27)
  // pure call (the call IS the main screen, 10-10), or a viewer whose link is free (linkFree,
  // 10-31). 3.5 Mbps is the least that held 1080 lines at 30 fps from a noisy webcam-like
  // 1080p source (3.0 Mbps stayed at 720; 10-10)
  { name: 'full', h: 1080, fps: 30, bps: 3500000 }
] as const;
export const AUDIO = [24000, 32000, 64000] as const; // Opus; index 0 is the floor
export const MAX = { v: VIDEO.length - 1, a: AUDIO.length - 1 };
export const MOVIE_V = 3; // what a viewer receives at most outside pure call, link not free: 720p

/** A tier of each kind by its index, in VIDEO and in AUDIO. */
export interface Tier {
  v: number;
  a: number;
}
/** A person's own limits, as Settings and the browser's storage have them: a video tier's name, audio's bits/s. */
export interface Cap {
  v: (typeof VIDEO)[number]['name'];
  a: (typeof AUDIO)[number];
}
export interface Caps {
  up: Cap;
  down: Cap;
}

export function tierIndex(kind: 'v' | 'a', value: unknown): number {
  return kind === 'v' ? VIDEO.findIndex(t => t.name === value) : AUDIO.findIndex(a => a === value);
}

// RTCRtpEncodingParameters for a tier. Video never upscales: a 360p camera at "high" sends 360p.
export type Encoding =
  | { active: false }
  | { active: true; maxBitrate: number | undefined; maxFramerate?: number; scaleResolutionDownBy?: number };
export function encodingFor(kind: 'v' | 'a', idx: number, srcHeight = 0): Encoding {
  if (kind === 'a') return { active: true, maxBitrate: AUDIO[idx] };
  const t = VIDEO[idx];
  if (!t || !t.bps) return { active: false };
  const src = srcHeight > 0 ? srcHeight : 720;
  return { active: true, maxBitrate: t.bps, maxFramerate: t.fps, scaleResolutionDownBy: Math.max(1, src / t.h) };
}

export function effectiveCap(myUp: Tier, peerDown: Tier, adapt: Tier): Tier {
  return { v: Math.min(myUp.v, peerDown.v, adapt.v), a: Math.min(myUp.a, peerDown.a, adapt.a) };
}
// What holds a link's video tier down, for the logs: the first of these at the lowest value wins.
// send (what I send them): my upload setting, what they ask for, the link's own shedding.
// ask (what I ask them for): my receive setting, the size they have on this screen (displayV is
// already under the pure-call / free-link ceiling). 'none' = the top tier.
export interface Limit {
  v: number;
  why: 'none' | 'my-setting' | 'they-ask' | 'link' | 'my-screen';
}
function lowest(first: Limit, ...others: Limit[]): Limit {
  let best = first;
  for (const l of others) if (l.v < best.v) best = l;
  return best.v >= MAX.v ? { v: best.v, why: 'none' } : best;
}
export function sendLimit(up: number, peerDown: number, adapt: number): Limit {
  return lowest({ v: up, why: 'my-setting' }, { v: peerDown, why: 'they-ask' }, { v: adapt, why: 'link' });
}
export function askLimit(down: number, display: number): Limit {
  return lowest({ v: down, why: 'my-setting' }, { v: display, why: 'my-screen' });
}
// One line per person while pure call is on: both directions, the limit of each, and the camera's
// real height. Compared as text, so only a change is sent (the height arriving is added as it's
// sent: it wanders with the encoder, and would keep restarting the hold).
export function pureLine(user: string, send: Limit, ask: Limit, camH: number): string {
  const held = (l: Limit) => `${VIDEO[l.v]?.name}/${l.why}`;
  return `with ${user}: send=${held(send)} ask=${held(ask)} cam=${camH || 0}`;
}
// When a pure line is due: it held PURE_LOG_HOLD_MS (the ceiling takes a moment to settle after the
// switch, and a camera coming back climbs through the tiers) and it isn't the one sent last.
export const PURE_LOG_HOLD_MS = 10000;
export interface PureLog {
  line: string;
  since: number;
  sent: string;
  due?: boolean;
}
export function pureDue(st: PureLog, line: string, now: number): PureLog {
  if (line !== st.line) return { line, since: now, sent: st.sent, due: false };
  const due = line !== st.sent && now - st.since >= PURE_LOG_HOLD_MS;
  return { line, since: st.since, sent: due ? line : st.sent, due };
}
export function capsText(c: Caps): string {
  return `up=${c.up.v}/${c.up.a / 1000}k down=${c.down.v}/${c.down.a / 1000}k`;
}

// The smallest video tier that fills the biggest picture actually on screen (height in DEVICE
// pixels = CSS px x devicePixelRatio), by what each tier really DELIVERS — measured 2026-09-28
// from a 1280x720 camera, 20 s steady state: 'low' (150 kbps cap) settles at ~180 lines (the
// encoder shrinks the picture to keep its frame rate), 'med' ramps to 540, 'high' gives 720.
// So a 330 px sidebar tile (~181 px tall) gets 'low' on a regular screen and 'med' on Retina
// (362 device px) — never 720p, which is what every call used to send.
// 'high' gives the 720 lines it is named for; past 720 device px only 'full' (1080) is sharper.
// ceil = the viewer's receive ceiling (receiveCeil): MOVIE_V, or MAX.v in pure call; anything
// else (missing, or an array index from .map) reads as MOVIE_V.
const DELIVERS = [0, 200, 600, 720] as const; // per tier index: lines it really gives
function ceilOf(ceil: number | undefined): number {
  return ceil !== undefined && ceil > MOVIE_V ? Math.min(ceil, MAX.v) : MOVIE_V;
}
export function tierForDisplay(devicePx: number, ceil?: number): number {
  const top = ceilOf(ceil);
  if (!(devicePx > 0)) return 1; // nothing shown: the smallest live tier
  const enough = DELIVERS.findIndex((lines, i) => i > 0 && i < top && lines >= devicePx);
  return enough < 0 ? top : enough;
}
// Per person (setDisplayHeights): a camera that is NOT on this screen at all (outside the
// viewer's rotation, 0 / missing) is not sent — tier 'off'. One that is on screen but tucked
// away (video area collapsed) reports a small positive height and keeps the smallest live tier,
// so showing it again is instant. Picture-in-picture (Infinity) gets the viewer's ceiling.
export function displayTier(devicePx: number | undefined, ceil?: number): number {
  if (devicePx === Infinity) return ceilOf(ceil);
  if (devicePx === undefined || !(devicePx > 0)) return 0;
  return tierForDisplay(devicePx, ceil);
}
// What a viewer may receive at most: 720p, or 1080p while they are in pure call (the call is
// their main screen) or their link is free (linkFree); otherwise a movie may stream, and 720p
// is the rule there.
export function receiveCeil(top: boolean): number {
  return top ? MAX.v : MOVIE_V;
}

const DEFAULT_CAPS: Caps = { up: { v: 'full', a: 64000 }, down: { v: 'full', a: 64000 } };
const readCap = shape({}, { v: text, a: number });
const readCaps = shape({}, { up: readCap, down: readCap });
// saved caps (or Settings' choice, as JSON), validated field by field
export function parseCaps(json: string | null): Caps {
  const raw = readCaps(parseJson(json));
  const valid = (dir: 'up' | 'down'): Cap => ({
    v: VIDEO[tierIndex('v', raw?.[dir]?.v)]?.name ?? DEFAULT_CAPS[dir].v,
    a: AUDIO[tierIndex('a', raw?.[dir]?.a)] ?? DEFAULT_CAPS[dir].a
  });
  return { up: valid('up'), down: valid('down') };
}
export function capsJson(caps: { up?: object; down?: object }): string {
  return JSON.stringify({ up: caps.up, down: caps.down });
}
export function capsIdx(caps: Caps): { up: Tier; down: Tier } {
  return {
    up: { v: tierIndex('v', caps.up.v), a: tierIndex('a', caps.up.a) },
    down: { v: tierIndex('v', caps.down.v), a: tierIndex('a', caps.down.a) }
  };
}
