import { parseJson } from '../shared/json.ts';
import { number, shape, text } from '../shared/shape.ts';

export const VIDEO_TIERS = [
  { name: 'off', height: 0, fps: 0, bps: 0 },
  { name: 'low', height: 360, fps: 15, bps: 150000 },
  { name: 'med', height: 540, fps: 24, bps: 500000 },
  { name: 'high', height: 720, fps: 30, bps: 1200000 },
  { name: 'full', height: 1080, fps: 30, bps: 3500000 }
] as const;
export const AUDIO_TIER_BPS = [24000, 32000, 64000] as const;
export const MAX = { v: VIDEO_TIERS.length - 1, a: AUDIO_TIER_BPS.length - 1 };
export const MOVIE_V = 3;

export interface Tier {
  v: number;
  a: number;
}
export interface Cap {
  v: (typeof VIDEO_TIERS)[number]['name'];
  a: (typeof AUDIO_TIER_BPS)[number];
}
export interface Caps {
  up: Cap;
  down: Cap;
}

export function tierIndex(kind: 'v' | 'a', value: unknown): number {
  return kind === 'v' ? VIDEO_TIERS.findIndex(t => t.name === value) : AUDIO_TIER_BPS.findIndex(a => a === value);
}

export type Encoding =
  | { active: false }
  | { active: true; maxBitrate: number | undefined; maxFramerate?: number; scaleResolutionDownBy?: number };
export function encodingFor(kind: 'v' | 'a', idx: number, srcHeight = 0): Encoding {
  if (kind === 'a') return { active: true, maxBitrate: AUDIO_TIER_BPS[idx] };
  const t = VIDEO_TIERS[idx];
  if (!t || !t.bps) return { active: false };
  const src = srcHeight > 0 ? srcHeight : 720;
  return { active: true, maxBitrate: t.bps, maxFramerate: t.fps, scaleResolutionDownBy: Math.max(1, src / t.height) };
}

export function effectiveCap(myUp: Tier, peerDown: Tier, adapt: Tier): Tier {
  return { v: Math.min(myUp.v, peerDown.v, adapt.v), a: Math.min(myUp.a, peerDown.a, adapt.a) };
}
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
export function pureLine(user: string, send: Limit, ask: Limit, camH: number): string {
  const held = (l: Limit) => `${VIDEO_TIERS[l.v]?.name}/${l.why}`;
  return `with ${user}: send=${held(send)} ask=${held(ask)} cam=${camH || 0}`;
}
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

// Lines each tier really delivers from a 720p camera (measured 2026-09-28): at 150 kbps the encoder shrinks the
// picture to ~180 lines to keep its frame rate.
const DELIVERS = [0, 200, 600, 720] as const;
function ceilOf(ceil: number | undefined): number {
  return ceil !== undefined && ceil > MOVIE_V ? Math.min(ceil, MAX.v) : MOVIE_V;
}
export function tierForDisplay(devicePx: number, ceil?: number): number {
  const top = ceilOf(ceil);
  if (!(devicePx > 0)) return 1;
  const enough = DELIVERS.findIndex((lines, i) => i > 0 && i < top && lines >= devicePx);
  return enough < 0 ? top : enough;
}
export function displayTier(devicePx: number | undefined, ceil?: number): number {
  if (devicePx === Infinity) return ceilOf(ceil);
  if (devicePx === undefined || !(devicePx > 0)) return 0;
  return tierForDisplay(devicePx, ceil);
}
export function receiveCeil(top: boolean): number {
  return top ? MAX.v : MOVIE_V;
}

const DEFAULT_CAPS: Caps = { up: { v: 'full', a: 64000 }, down: { v: 'full', a: 64000 } };
const readCap = shape({}, { v: text, a: number });
const readCaps = shape({}, { up: readCap, down: readCap });
export function parseCaps(json: string | null): Caps {
  const raw = readCaps(parseJson(json));
  const valid = (dir: 'up' | 'down'): Cap => ({
    v: VIDEO_TIERS[tierIndex('v', raw?.[dir]?.v)]?.name ?? DEFAULT_CAPS[dir].v,
    a: AUDIO_TIER_BPS[tierIndex('a', raw?.[dir]?.a)] ?? DEFAULT_CAPS[dir].a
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
