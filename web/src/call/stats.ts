// What a pair's getStats() says of it: rates, pictures that stand still, voices out of step with their picture.

/** An entry of an RTCStatsReport, as far as it is read here: which fields it has depends on its type and the browser. */
export interface Stat {
  id: string;
  type: string;
  kind?: string;
  packetsReceived?: number;
  packetsLost?: number;
  bytesReceived?: number;
  bytesSent?: number;
  frameHeight?: number;
  framesPerSecond?: number;
  framesDecoded?: number;
  estimatedPlayoutTimestamp?: number;
  jitter?: number;
  audioLevel?: number;
  codecId?: string;
  mimeType?: string;
  selectedCandidatePairId?: string;
  nominated?: boolean;
  state?: string;
  currentRoundTripTime?: number;
  localCandidateId?: string;
  remoteCandidateId?: string;
  candidateType?: string;
}

/** One pair at one moment. The counters are totals so far, null is what the browser doesn't say. */
export interface Sample {
  inV: number; // bytes
  inA: number;
  outV: number;
  outA: number;
  recv: number; // packets
  lost: number;
  jitterMs: number | null;
  level: number; // the voice's, 0..1
  inH: number | null; // the pictures' heights and frame rates
  inFps: number | null;
  outH: number | null;
  outFps: number | null;
  rttMs: number | null;
  cand: string | null; // the kinds of address in use here and there
  candRemote: string | null;
  avSkewMs: number | null;
  vFrames: number | null;
  aPkts: number | null;
  codec: string | null;
}

// Cumulative counters for one pair out of an RTCStatsReport's values (an array). The
// connection in use comes from transport.selectedCandidatePairId, falling back to the
// nominated succeeded pair (WebKit may not expose the former). Candidate TYPES only —
// never addresses. avSkewMs: how far this person's voice plays ahead (+) or behind (-) their
// picture here, from each receiver's estimatedPlayoutTimestamp (sender time now playing; Chrome
// reports it only for an audio+video pair that shares a stream, i.e. one it lip-syncs).
export function collectStats(list: readonly Stat[]): Sample {
  const byId = new Map(list.map(s => [s.id, s]));
  let pairId: string | null = null,
    aPlay: number | null = null,
    vPlay: number | null = null;
  const c: Sample = {
    inV: 0,
    inA: 0,
    outV: 0,
    outA: 0,
    recv: 0,
    lost: 0,
    jitterMs: null,
    level: 0,
    inH: null,
    inFps: null,
    outH: null,
    outFps: null,
    rttMs: null,
    cand: null,
    candRemote: null,
    avSkewMs: null,
    vFrames: null,
    aPkts: null,
    codec: null
  };
  for (const s of list) {
    if (s.type === 'inbound-rtp') {
      const playing = s.estimatedPlayoutTimestamp ?? 0;
      c.recv += s.packetsReceived || 0;
      c.lost += Math.max(0, s.packetsLost || 0);
      if (s.kind === 'video') {
        c.inV += s.bytesReceived || 0;
        if (s.frameHeight) c.inH = s.frameHeight;
        if (s.framesPerSecond) c.inFps = s.framesPerSecond;
        if (typeof s.framesDecoded === 'number') c.vFrames = s.framesDecoded;
        if (playing > 0) vPlay = playing;
      } else if (s.kind === 'audio') {
        c.inA += s.bytesReceived || 0;
        if (typeof s.jitter === 'number') c.jitterMs = Math.round(s.jitter * 1000);
        if (typeof s.audioLevel === 'number') c.level = s.audioLevel;
        if (typeof s.packetsReceived === 'number') c.aPkts = (c.aPkts || 0) + s.packetsReceived;
        if (playing > 0) aPlay = playing;
      }
    } else if (s.type === 'outbound-rtp') {
      if (s.kind === 'video') {
        c.outV += s.bytesSent || 0;
        if (s.frameHeight) c.outH = s.frameHeight;
        if (s.framesPerSecond) c.outFps = s.framesPerSecond;
        const mime = byId.get(s.codecId ?? '')?.mimeType;
        if (mime) c.codec = mime.replace(/^.*\//, '').toLowerCase(); // 'vp9'
      } else if (s.kind === 'audio') c.outA += s.bytesSent || 0;
    } else if (s.type === 'transport' && s.selectedCandidatePairId) {
      pairId = s.selectedCandidatePairId;
    }
  }
  let pair = pairId ? byId.get(pairId) : undefined;
  if (!pair) {
    for (const s of list) {
      if (
        s.type === 'candidate-pair' &&
        s.nominated &&
        s.state === 'succeeded' &&
        (!pair || (s.bytesReceived || 0) > (pair.bytesReceived || 0))
      )
        pair = s;
    }
  }
  if (pair) {
    if (typeof pair.currentRoundTripTime === 'number') c.rttMs = Math.round(pair.currentRoundTripTime * 1000);
    c.cand = byId.get(pair.localCandidateId ?? '')?.candidateType || null;
    c.candRemote = byId.get(pair.remoteCandidateId ?? '')?.candidateType || null;
  }
  if (aPlay !== null && vPlay !== null) c.avSkewMs = Math.round(aPlay - vPlay);
  return c;
}
// Rates between two collectStats() samples dtMs apart. A counter that went DOWN means the
// pair was rebuilt in between: count from zero rather than report a negative rate.
type Counters = Pick<Sample, 'inV' | 'inA' | 'outV' | 'outA' | 'recv' | 'lost'>;
export interface Rates {
  inKbps: number;
  outKbps: number;
  inAudioKbps: number;
  outAudioKbps: number;
  lossPct: number;
}
export function statsDelta(prev: Counters | null, cur: Counters, dtMs: number): Rates {
  const d = function (k: keyof Counters) {
    const a = cur[k] || 0,
      b = prev?.[k] || 0;
    return a >= b ? a - b : a;
  };
  const kbps = function (bytes: number) {
    return dtMs > 0 ? Math.round((bytes * 8) / dtMs) : 0;
  }; // bytes*8/ms = kbps
  const recv = d('recv'),
    lost = d('lost');
  return {
    inKbps: kbps(d('inV') + d('inA')),
    outKbps: kbps(d('outV') + d('outA')),
    inAudioKbps: kbps(d('inA')),
    outAudioKbps: kbps(d('outA')),
    lossPct: recv + lost > 0 ? Math.round((lost * 1000) / (recv + lost)) / 10 : 0
  };
}

/** How long someone's picture has stood still or crawled. */
export interface Flow {
  t: number; // when it was looked at
  frames: number | null; // decoded, in all so far
  pkts: number | null; // sound packets, likewise
  moveAt: number;
  heardAt: number;
  slowAt: number | null;
  seen: boolean; // it has moved at all
}
// From one stats sample a second, and the last answer. A gap between samples (a sleeping tab) starts over: nothing
// was looked at then. cam: theirs is on.
export const FLOW = { gapMs: 4000, slowFps: 6 };
type Now = Pick<Flow, 'frames' | 'pkts'> & { cam: boolean };
export function flowStep(f: Flow | null, s: Now, now: number): Flow {
  if (!f || !s.cam || now - f.t > FLOW.gapMs)
    return {
      t: now,
      frames: s.frames,
      pkts: s.pkts,
      moveAt: now,
      heardAt: now,
      slowAt: null,
      seen: !!f?.seen && s.cam
    };
  const got = s.frames !== null && f.frames !== null ? Math.max(0, s.frames - f.frames) : 0,
    slow = got > 0 && (got * 1000) / Math.max(1, now - f.t) < FLOW.slowFps;
  return {
    t: now,
    frames: s.frames,
    pkts: s.pkts,
    moveAt: got ? now : f.moveAt,
    heardAt: s.pkts !== null && f.pkts !== null && s.pkts > f.pkts ? now : f.heardAt,
    slowAt: slow ? f.slowAt || now : null,
    seen: f.seen || got > 0
  };
}
// Lip sync backstop (2026-10-12). Once a person's audio and video share a stream (attachLocal),
// the browser re-aligns them every second by itself; this is for when that still fails. One
// stats sample a second; only samples with a skew and a MOVING picture count (a camera that's
// off or frozen reads as no answer, not as drift). AV.n bad samples in a row -> rebuild that
// pair (a reload, for just that one person), at most once per AV.gapMs.
// Audio in DTX (withDtx) sends next to nothing in silence and its playout estimate stands still:
// a sample counts only while the sound flows too (AV.aPkts packets since the last, ~1 s), and one
// in silence is skipped, not a reset (sampleStats).
export const AV = { badMs: 400, n: 30, gapMs: 300000, aPkts: 40 };
export interface AvWatch {
  n: number; // bad samples in a row
  healAt: number | null;
  heal: boolean;
}
export function avWatch(st: AvWatch | null | undefined, skewMs: number | null, moving: boolean, now: number): AvWatch {
  const healAt = st ? st.healAt : null;
  if (!moving || typeof skewMs !== 'number') return { n: 0, healAt, heal: false };
  const n = Math.abs(skewMs) > AV.badMs ? (st ? st.n : 0) + 1 : 0;
  if (n >= AV.n && (healAt === null || now - healAt >= AV.gapMs)) return { n: 0, healAt: now, heal: true };
  return { n, healAt, heal: false };
}
