// What a voice in the call does: it lowers the movie, and a boosted one is checked to be heard.

// The movie drops while someone in the call talks (spec 2026-11-06-room-upgrades.md, piece D). The
// envelope is fed each poll with the loudest eligible peer's level, in dB, and gives a depth 0..1
// that __wpHost.duck() turns into the room's amount, linear in dB. Time-based, so a throttled tab's
// late poll delays a duck (it counts as one poll going up) but can't hold one (all of it counts
// going down).
//
// Measured 2026-11-06, real mesh in Chrome (the realtime harness's two peers, polled every 25 ms,
// median 25, p95 29; speech = macOS `say` with pauses through --use-file-for-fake-audio-capture):
// - RTCRtpReceiver.getSynchronizationSources()[0] has audioLevel on every poll, moves with the fake
//   mic's beeps and with speech, and keeps reporting while the <audio> element is muted (the boost
//   path mutes it, and a boosted partner must still duck). It reads ~24 ms before an AnalyserNode
//   on the same received track (past the jitter buffer), so it needs no replacing.
// - DTX: rtpTimestamp freezes up to ~400 ms between SID frames while audioLevel keeps its last value
//   (up to 278 stale samples in a run), so frozenMs is needed; live packets move it every <=31 ms.
// - Levels, dBov: speech p75 -16..-22 with AGC and NS on (a source 25 dB down reads the same: AGC),
//   -41 p75 / -38 p90 for that quiet source with both off (it still opens, barely). Room noise of
//   -45 dBFS RMS: -50 with processing on, -48 with it off. So open -40 stands. keep is -45, not the
//   estimated -48: at -48 that noise held a duck for good; -45 changed nothing on the speech runs.
// - Clicks (20 ms): 1-2 polls over open, and 2 of 8 armed at the estimated armMs 40. At 60 none do,
//   and speech gets depth > 0 about 50 ms after its first poll over open, depth 1 at about 125 ms.
export const DUCK = {
  openDb: -40,
  keepDb: -45,
  armMs: 60,
  attackMs: 80,
  holdMs: 600,
  releaseMs: 500,
  pollMs: 25,
  stepMs: 50,
  frozenMs: 60
};
export const DB_SILENT = -127; // what RTP's audio level calls silence
export function dbOf(level: number): number {
  return level > 0 ? Math.max(DB_SILENT, (20 * Math.log(level)) / Math.LN10) : DB_SILENT;
}
export interface Duck {
  armMs: number; // over openDb so far
  holdMs: number; // left of the hold
  depth: number;
}
export function duckStep(st: Duck, db: number, dtMs: number, D: typeof DUCK): Duck {
  const dt = dtMs > 0 ? dtMs : 0,
    up = Math.min(dt, D.stepMs);
  let arm = st.armMs;
  const hold = st.holdMs,
    depth = st.depth;
  let voice: boolean;
  if (depth > 0) {
    arm = 0;
    voice = db >= D.keepDb; // (hysteresis: keep is lower than open)
  } else {
    arm = db >= D.openDb ? arm + up : 0;
    voice = arm >= D.armMs;
  }
  if (voice) return { armMs: 0, holdMs: D.holdMs, depth: Math.min(1, depth + up / D.attackMs) };
  const left = dt - hold;
  return {
    armMs: arm,
    holdMs: Math.max(0, hold - dt),
    depth: left > 0 ? Math.max(0, depth - left / D.releaseMs) : depth
  };
}

// ---- the boost check: a voice past 100% plays through Web Audio, with its element muted ----
// 2026-11-10 (Windows Chrome 157, USB headphones, the other caller at 200%): after the video tab,
// back, then pure call, the other caller went silent until a reload, while their voice still arrived.
// Not reproduced on macOS (fake or real output): the cause is unknown, so this watches what is
// heard. Each tick (~1 s): the boost context's clock should move with the wall clock, and while
// the sender's RTP level says voice (BOOST.voiceDb, past the jitter buffer by ~24 ms: see DUCK)
// what the boost path puts out should not be digital silence. Either failing for long enough
// (stalled / starved) gives the voice back to its element at 100% until the next click.
// The voice heard at one check is looked for in all that came out by the next one (lookMs, longer
// than a tick). The output comes a little after the level: comparing the two at one moment took a
// word that began right at a tick for a silent path, and four of those in a row for a lost voice.
// gapMs: a check that comes later than this (a wake from sleep, a background tab's throttled
// timers) says nothing, either way: one late tick must never fail a voice by itself.
export const BOOST = { stallMs: 2500, starvedMs: 3500, voiceDb: -40, silentPeak: 1e-5, gapMs: 2000, lookMs: 1300 };
export interface BoostState {
  stallMs: number;
  quietMs: number;
  db: number; // the sender's level at the last check
}
export interface BoostLook {
  dtMs: number; // wall time since the last check
  clockMs: number; // how far the context's clock moved
  db: number; // the sender's level now
  peak: number; // the loudest the boost put out in the last lookMs
}
export interface BoostVerdict {
  st: BoostState;
  fail: 'stalled' | 'starved' | null;
}
export function boostVerdict(st: BoostState, s: BoostLook, B: typeof BOOST): BoostVerdict {
  if (!(s.dtMs > 0) || s.dtMs > B.gapMs) return { st: { ...st, db: s.db }, fail: null };
  const dt = s.dtMs;
  const stall = dt >= 300 && s.clockMs < dt * 0.5 ? st.stallMs + dt : 0;
  let quiet = st.quietMs;
  if (s.peak > B.silentPeak)
    quiet = 0; // it plays: nothing wrong
  else if (st.db >= B.voiceDb && dt <= B.lookMs) quiet += dt; // voice came in, and nothing came out since
  const fail = stall >= B.stallMs ? 'stalled' : quiet >= B.starvedMs ? 'starved' : null;
  return { st: { stallMs: stall, quietMs: quiet, db: s.db }, fail };
}

/** Each voice's volume is 0..VOL_MAX, 1 as it comes. */
export const VOL_MAX = 2;
/** ... until this viewer moves it: boosted, as a voice at 100% was lost under the movie; the room's movie starts lower too. */
export const VOL_DEFAULT = 1.5;
