// DTX: rtpTimestamp freezes up to ~400 ms between SID frames while audioLevel keeps its last value.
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
  loudMs: number;
  holdLeftMs: number;
  depth: number;
}
export function duckStep(st: Duck, db: number, dtMs: number, D: typeof DUCK): Duck {
  const dt = dtMs > 0 ? dtMs : 0,
    up = Math.min(dt, D.stepMs);
  let loud = st.loudMs;
  const holdLeft = st.holdLeftMs,
    depth = st.depth;
  let voice: boolean;
  if (depth > 0) {
    loud = 0;
    voice = db >= D.keepDb;
  } else {
    loud = db >= D.openDb ? loud + up : 0;
    voice = loud >= D.armMs;
  }
  if (voice) return { loudMs: 0, holdLeftMs: D.holdMs, depth: Math.min(1, depth + up / D.attackMs) };
  const releasing = dt - holdLeft;
  return {
    loudMs: loud,
    holdLeftMs: Math.max(0, holdLeft - dt),
    depth: releasing > 0 ? Math.max(0, depth - releasing / D.releaseMs) : depth
  };
}

export const BOOST = { stallMs: 2500, starvedMs: 3500, voiceDb: -40, silentPeak: 1e-5, gapMs: 2000, lookMs: 1300 };
export interface BoostState {
  stallMs: number;
  quietMs: number;
  db: number;
}
export interface BoostLook {
  dtMs: number;
  clockMs: number;
  db: number;
  peak: number;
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
  if (s.peak > B.silentPeak) quiet = 0;
  else if (st.db >= B.voiceDb && dt <= B.lookMs) quiet += dt;
  const fail = stall >= B.stallMs ? 'stalled' : quiet >= B.starvedMs ? 'starved' : null;
  return { st: { stallMs: stall, quietMs: quiet, db: s.db }, fail };
}

export const VOL_MAX = 2;
export const VOL_DEFAULT = 1.5;
