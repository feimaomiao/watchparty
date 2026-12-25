// What is heard of the others: each voice's element, the speaker, and each person's volume.
import { clipCurve } from '../shared/clip-curve.ts';
import { lsSet } from '../shared/storage.ts';
import { volumeLocked } from '../shared/volume-lock.ts';
import { CAN_SINK, S, log, pairs, wsSend } from './state.ts';
import type { Boost, Peer } from './types.ts';
import { emit } from './view.ts';
import { BOOST, DB_SILENT, DUCK, VOL_DEFAULT, VOL_MAX, boostVerdict, dbOf } from './voice.ts';

// Remote voice plays from the TAB's document, never from the panel: moving the panel to the
// popout (or collapsing the video area) can't interrupt anyone's audio.
export function playAudio(peer: Peer): void {
  let el = peer.audioEl;
  if (!el) {
    el = peer.audioEl = document.createElement('audio');
    el.autoplay = true;
    el.setAttribute('data-wp-call-audio', peer.id);
    el.style.display = 'none';
    (document.body || document.documentElement).appendChild(el);
  }
  if (el.srcObject !== peer.remote) el.srcObject = peer.remote;
  applySink(peer);
  askLock();
  applyVol(peer);
  el.play().then(
    function () {
      refreshAudioBlocked();
    },
    function (e) {
      log('audio play', e);
      peer.audioBlocked = true;
      refreshAudioBlocked();
    }
  );
}
function refreshAudioBlocked(): void {
  const b = [...pairs()].some(p => p.audioBlocked && p.audioEl?.paused);
  if (b !== S.audioBlocked) {
    S.audioBlocked = b;
    emit();
  }
}
// From a click ("tap to enable audio"): a user gesture lets the blocked elements play.
export function resumeAudio(): void {
  for (const p of pairs()) {
    if (p.audioEl) {
      p.audioBlocked = false;
      playAudio(p);
    }
  }
}
// ---- speaker + per-person volume (remote voices play from per-peer <audio> elements) ----
export function applySink(peer: Peer): void {
  aimBoost();
  const el = peer.audioEl;
  if (!el || !CAN_SINK || el.sinkId === S.dev.spk) return;
  el.setSinkId(S.dev.spk).then(
    function () {
      S.devMiss.spk = false;
    },
    function (e) {
      log('setSinkId', e);
      if (S.dev.spk) {
        S.devMiss.spk = true;
        el.setSinkId('').then(null, function () {});
        emit();
      }
    }
  );
}
// Per-person volume, 0..VOL_MAX. Up to 1 it's the voice's own <audio> element. Past 1 an element
// can't go, so the voice goes through a gain and a soft clipper (exactly linear below ~-4 dBFS,
// rounded peaks above: no DynamicsCompressor, whose own make-up gain made 1.5x come out 0.9x) in a
// playback AudioContext on the chosen speaker; the element stays playing but muted, because
// Chrome feeds Web Audio a remote WebRTC stream only while an element plays it. Until that
// context runs (it needs a click after a reload), a boosted voice plays at 100%.
// On an iPhone an element's volume can't be set (volumeLocked): a voice below 100% goes that way too, and one muted
// for this viewer is a muted element.
let locked: boolean | null = null; // null: not asked yet
function askLock(): void {
  if (locked !== null) return;
  locked = false;
  volumeLocked().then(
    is => {
      locked = is;
      if (is) applyVols();
    },
    () => {}
  );
}
const needsGraph = (v: number): boolean => v > 1 || (!!locked && v > 0 && v < 1);
let boostCtx: AudioContext | null = null,
  boostAll: GainNode | null = null, // every boosted voice, on the way to the speaker
  boostEl: HTMLAudioElement | null = null, // what plays them where the context can't be given one
  curve: Float32Array<ArrayBuffer> | null = null;
// the clipper's curve over its input domain ±1, which is the voice scaled by 1/VOL_MAX
function softClip() {
  return (curve ??= clipCurve(VOL_MAX));
}
export function boostContext(): AudioContext | null {
  if (boostCtx || !window.AudioContext) return boostCtx;
  try {
    boostCtx = new AudioContext();
  } catch {
    return null;
  }
  boostAll = boostCtx.createGain();
  boostAll.connect(boostCtx.destination);
  aimBoost();
  boostCtx.onstatechange = applyVols;
  return boostCtx;
}
// The boosted voices to the chosen speaker. Firefox and Safari can give an element one, but not a context, which
// plays on the default: once another is chosen, the voices go through an element there.
function aimBoost(): void {
  const { spk } = S.dev;
  if (!boostCtx || !boostAll) return;
  if (boostCtx.setSinkId) {
    if (boostCtx.sinkId !== spk) boostCtx.setSinkId(spk).then(null, function () {});
    return;
  }
  if (!CAN_SINK || (!spk && !boostEl)) return;
  if (!boostEl) {
    const to = boostCtx.createMediaStreamDestination();
    boostEl = document.createElement('audio');
    boostEl.setAttribute('data-wp-call-boost', '');
    boostEl.style.display = 'none';
    boostEl.srcObject = to.stream;
    (document.body || document.documentElement).appendChild(boostEl);
    boostAll.disconnect();
    boostAll.connect(to);
  }
  const el = boostEl;
  if (el.sinkId !== spk)
    el.setSinkId(spk).then(null, function () {
      el.setSinkId('').then(null, function () {});
    });
  playBoost();
}
function playBoost(): void {
  if (boostEl?.paused) boostEl.play().then(null, e => log('boost play', e)); // (waits for a click, as the context does)
}
function dropBoost(): void {
  boostEl?.remove();
  boostCtx = boostAll = boostEl = null;
}
/** The context restBoost() suspended, running again (a join). */
export function wakeBoost(): void {
  if (boostCtx?.state === 'suspended') boostCtx.resume().then(null, function () {});
}
/** Out of a call nothing plays through it: its audio thread stops. */
export function restBoost(): void {
  if (boostCtx?.state === 'running') boostCtx.suspend().then(null, function () {});
}
/** All of them: once a second too, for a context that waits for a gesture. */
export function applyVols(): void {
  for (const peer of pairs()) applyVol(peer);
}
// A boosted voice after a reload: the call rejoins with no click, so the context can't start
// yet (the voice plays at 100% meanwhile); the next click anywhere starts it.
let boostWaiting = false;
function boostOnClick(): void {
  if (boostWaiting) return;
  boostWaiting = true;
  document.addEventListener(
    'pointerdown',
    function () {
      boostWaiting = false;
      boostRetry();
      boostCtx?.resume().then(applyVols, function () {});
    },
    { once: true, capture: true }
  );
}
// What a path puts out, kept for boostCheck: BOOST.lookMs of it. One analyser holds 0.7 s at most
// (at 48 kHz), so each further one hears it later by what those before it hold. An analyser is
// pulled without an output.
const HOLDS = 32768; // samples, the most an analyser may
function listen(ctx: AudioContext, out: AudioNode): Boost['mon'] {
  const each = HOLDS / ctx.sampleRate,
    n = Math.ceil(BOOST.lookMs / 1000 / each);
  return Array.from({ length: n }, (_, i) => {
    const late = ctx.createDelay(n * each),
      an = ctx.createAnalyser();
    late.delayTime.value = i * each;
    an.fftSize = HOLDS;
    out.connect(late);
    late.connect(an);
    return { an, late };
  });
}
function loudest(mon: Boost['mon']): number {
  const buf = new Float32Array(HOLDS);
  let peak = 0;
  for (const { an } of mon) {
    an.getFloatTimeDomainData(buf);
    for (const x of buf) peak = Math.max(peak, Math.abs(x));
  }
  return peak;
}
export function boostOff(peer: Peer): void {
  const b = peer.boost;
  if (!b) return;
  peer.boost = null;
  try {
    b.src.disconnect();
    b.gain.disconnect();
    b.lim.disconnect();
    for (const m of b.mon) m.late.disconnect();
  } catch {}
}
// A fresh boost path for every boosted voice (the same context): after the video tab closes and
// when pure call switches, the two moves that came before the silence of 2026-11-10 (BOOST).
export function soundAgain(): void {
  for (const peer of pairs())
    if (peer.boost) {
      boostOff(peer);
      applyVol(peer);
    }
}
// The voice's level: the RTP audio level of its transceiver's receiver. A level that isn't there
// reads as silent, and so does a frozen one (DUCK says why).
export function peerDb(peer: Peer, now: number): number {
  let s: RTCRtpSynchronizationSource | undefined;
  try {
    s = peer.tx.audio?.receiver.getSynchronizationSources()[0];
  } catch {}
  if (!s) return DB_SILENT;
  if (s.rtpTimestamp !== peer.duckRtp) {
    peer.duckRtp = s.rtpTimestamp;
    peer.duckRtpAt = now;
  }
  return now - (peer.duckRtpAt ?? now) > DUCK.frozenMs ? DB_SILENT : dbOf(s.audioLevel ?? 0);
}
// The boost check, each tick (boostVerdict). A failure plays that voice from its element at
// 100% (peer.boostFail keeps applyVol off the boost) and the next click tries the boost again.
export function boostCheck(now: number): void {
  for (const peer of pairs()) {
    const b = peer.boost;
    if (!b) continue;
    const ctx = b.lim.context,
      clock = ctx.currentTime * 1000,
      db = peerDb(peer, now);
    if (!b.chk) {
      b.chk = { at: now, clock, st: { stallMs: 0, quietMs: 0, db } };
      continue;
    }
    const r = boostVerdict(
      b.chk.st,
      { dtMs: now - b.chk.at, clockMs: clock - b.chk.clock, db, peak: loudest(b.mon) },
      BOOST
    );
    b.chk = { at: now, clock, st: r.st };
    if (!r.fail) continue;
    log('boost', r.fail, peer.user);
    wsSend({
      type: 'call-event',
      data: { ev: 'sound-fallback', detail: r.fail + ' ' + (peer.user || '?') + ' ctx=' + ctx.state }
    });
    peer.boostFail = r.fail;
    if (r.fail === 'stalled') S.boostStalled = true;
    applyVol(peer); // (boostFail: the element, at 100%)
    boostOnClick();
    emit();
  }
}
// From a click: the boost again. A context whose clock stopped is replaced (a new one starts
// only in a gesture, which this is).
function boostRetry(): void {
  let any = false;
  for (const peer of pairs())
    if (peer.boostFail) {
      peer.boostFail = null;
      any = true;
    }
  if (!any) return;
  if (S.boostStalled && boostCtx) {
    S.boostStalled = false;
    for (const peer of pairs()) boostOff(peer);
    const old = boostCtx;
    dropBoost();
    try {
      old.close().then(null, function () {});
    } catch {}
    boostContext();
  }
  applyVols();
  emit();
}
/** 0 when muted (this viewer's own, by name). */
export function peerVol(peer: Peer): number {
  const pv = S.vol[peer.user ?? ''];
  if (pv?.m) return 0;
  return pv?.v !== undefined && isFinite(pv.v) ? Math.max(0, Math.min(VOL_MAX, pv.v)) : VOL_DEFAULT;
}
export function applyVol(peer: Peer): void {
  if (!peer.audioEl) return;
  const v = peerVol(peer);
  const tr = needsGraph(v) && !peer.boostFail ? peer.remote.getAudioTracks()[0] : null;
  let ctx = tr ? boostContext() : null;
  if (ctx && ctx.state !== 'running') {
    ctx.resume().then(null, function () {});
    boostOnClick();
    ctx = null;
  }
  if (!ctx || !tr || !boostAll) {
    // the element alone (a NaN volume throws, and froze emit())
    boostOff(peer);
    // undo only our own mute: something else may mute it on purpose (e2e_call's harness mutes
    // every element it plays; unmuting it there made the voice's level move, the level emits,
    // and each render restarted a paused camera tile before the tile watchdog could see it)
    const off = !!locked && v === 0;
    if (peer.boostMuted && !off) {
      peer.boostMuted = false;
      peer.audioEl.muted = false;
    }
    peer.audioEl.volume = Math.min(1, v);
    if (off) muteOurs(peer.audioEl, peer);
    return;
  }
  let b = peer.boost;
  if (!b || b.track !== tr) {
    // (a new track after a renegotiation: a new source)
    boostOff(peer);
    const src = ctx.createMediaStreamSource(new MediaStream([tr])),
      gain = ctx.createGain(),
      lim = ctx.createWaveShaper();
    lim.curve = softClip();
    src.connect(gain);
    gain.connect(lim);
    lim.connect(boostAll);
    b = peer.boost = { src, gain, lim, mon: listen(ctx, lim), track: tr, v: 0 };
  }
  playBoost();
  b.v = v;
  b.gain.gain.value = v / VOL_MAX; // (the curve scales it back up by VOL_MAX)
  peer.audioEl.volume = 1;
  muteOurs(peer.audioEl, peer);
}
function muteOurs(el: HTMLAudioElement, peer: Peer): void {
  if (el.muted) return;
  el.muted = true;
  peer.boostMuted = true;
}
export function setPeerVolume(user: string, v?: number | null, muted?: boolean): void {
  if (!user) return;
  if (v && needsGraph(v)) boostContext(); // created during the slider's own input (a gesture)
  if (boostCtx && boostCtx.state !== 'running') boostCtx.resume().then(null, function () {});
  const cur = S.vol[user];
  const to = {
    v: Math.max(0, Math.min(VOL_MAX, v ?? cur?.v ?? VOL_DEFAULT)),
    m: muted ?? cur?.m ?? false
  };
  if (to.v === VOL_DEFAULT && !to.m) delete S.vol[user];
  else S.vol[user] = to;
  lsSet('wp_call_vol', JSON.stringify(S.vol));
  applyVols();
  emit();
}

// A short tone through the chosen speaker, from the user's click.
export function testSpeaker(): Promise<void> {
  const rate = 48000,
    n = Math.round(rate * 0.6),
    buf = new ArrayBuffer(44 + n * 2),
    dv = new DataView(buf);
  const w = function (o: number, str: string) {
    for (let i = 0; i < str.length; i++) dv.setUint8(o + i, str.charCodeAt(i));
  };
  w(0, 'RIFF');
  dv.setUint32(4, 36 + n * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / 2400, (n - i) / 2400); // no clicks at the ends
    dv.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 660 * i) / rate) * 0.25 * env * 32767), true);
  }
  const url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  const a = new Audio(url);
  const go = function () {
    return a.play().then(null, function () {});
  };
  const done = function () {
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 2000);
  };
  if (CAN_SINK && S.dev.spk) return a.setSinkId(S.dev.spk).then(go, go).then(done);
  return go().then(done);
}
