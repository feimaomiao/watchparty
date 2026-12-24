// What a page in the call says to another one, over the server (`rtc`) or their own data channels, checked where it
// comes in. The other page may be an older or a newer one: what isn't known here is passed over, never an error.
import { dict } from '../shared/dict.ts';
import { parseJson } from '../shared/json.ts';
import { number, shape, text } from '../shared/shape.ts';
import type { Reader } from '../shared/shape.ts';
import { MAX } from './tiers.ts';
import type { Tier } from './tiers.ts';

const orNull =
  <T>(read: Reader<T>): Reader<T | null> =>
  x =>
    x === null ? null : read(x);
const fields = (x: unknown): Record<string, unknown> =>
  Object.assign(dict<unknown>(), typeof x === 'object' ? x : null);
const sdpType: Reader<RTCSdpType> = x =>
  x === 'offer' || x === 'answer' || x === 'pranswer' || x === 'rollback' ? x : undefined;

/** As RTCIceCandidate.toJSON() writes it: a browser leaves fields null, and an empty `candidate` ends a list. */
export const readCandidate: Reader<RTCIceCandidateInit> = shape(
  {},
  { candidate: text, sdpMid: orNull(text), sdpMLineIndex: orNull(number), usernameFragment: orNull(text) }
);
export const readDescription: Reader<RTCSessionDescriptionInit> = shape({ type: sdpType }, { sdp: text });

/** What an `rtc` carries for its sender: `g`, the generation of their connection, and the signal itself. */
export function readRtc(data: unknown): { g?: unknown; d?: unknown } {
  return fields(data);
}

/** On a pair's `ctl` channel. `g`, `kind` and `data` are what `rtc` carries too: pairs.ts reads both alike. */
export type CtlMessage =
  | { t: 'sig'; kind: unknown; g: unknown; data: unknown }
  | { t: 'caps'; down: Tier } // the most I want from you
  | { t: 'pressure'; p: number } // how my movie is doing, 0..3
  | { t: 'bye' };

const index = (x: unknown, max: number): number | null =>
  typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max ? x : null;

export function readCtl(raw: unknown): CtlMessage | null {
  const m = fields(parseJson(raw));
  if (m.t === 'sig') return { t: 'sig', kind: m.kind, g: m.g, data: m.data };
  if (m.t === 'caps') {
    const down = fields(m.down),
      v = index(down.v, MAX.v),
      a = index(down.a, MAX.a);
    return v === null || a === null ? null : { t: 'caps', down: { v, a } };
  }
  if (m.t === 'pressure') return { t: 'pressure', p: Math.max(0, Math.min(3, Number(m.p) | 0)) };
  return m.t === 'bye' ? { t: 'bye' } : null;
}
