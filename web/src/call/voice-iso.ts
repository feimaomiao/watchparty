// Voice isolation: the mic through RNNoise.
import { thrown } from '../shared/errors.ts';
import { lsSet } from '../shared/storage.ts';
import { S, log, setAudioSend, track, wsSend } from './state.ts';
import { emit } from './view.ts';

export function voiceIsoState(): 'on' | 'failed' | 'off' {
  return S.vi.state === 'on' ? 'on' : S.vi.state === 'failed' ? 'failed' : 'off';
}

// ---- voice isolation: the mic through RNNoise (vendored worklet + wasm, served beside us) ----
// RNNoise runs at 48 kHz in an AudioWorklet: raw mic -> worklet -> MediaStreamDestination,
// whose track replaces the sent audio. The AudioContext must be created during the user's
// click (join, or the setting): one created later can stay 'suspended', and a suspended
// context sends SILENCE while everything looks fine — so it's confirmed running, or we
// fall back to the raw mic and say so.
const VI_ID = '@sapphi-red/web-noise-suppressor/rnnoise';
const SIMD_PROBE = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11
];
export function viContext(): AudioContext | null {
  if (!window.AudioContext || !window.AudioWorkletNode) return null;
  try {
    return new AudioContext({ sampleRate: 48000 });
  } catch {
    return null;
  }
}
function whenRunning(ac: AudioContext, ms: number): Promise<void> {
  if (ac.state === 'running') return Promise.resolve();
  return new Promise(function (resolve, reject) {
    const t = setTimeout(function () {
      reject(new Error('audio context ' + ac.state));
    }, ms);
    ac.onstatechange = function () {
      if (ac.state === 'running') {
        clearTimeout(t);
        resolve();
      }
    };
    ac.resume().then(null, function () {});
  });
}
export function startVoiceIso(made: AudioContext | null): void {
  const raw = track('audio');
  if (!S.inCall || !raw) {
    made?.close().then(null, function () {});
    return;
  }
  stopVoiceIso(true);
  const gen = ++S.vi.gen;
  const ac = made ?? viContext();
  if (!ac) {
    viFailed(new Error('AudioWorklet unsupported'));
    return;
  }
  S.vi.state = 'starting';
  S.vi.err = null;
  S.vi.ac = ac;
  emit();
  const base = (window.__wpBase || '').replace(/\/+$/, '');
  let simd = false;
  try {
    simd = WebAssembly.validate(new Uint8Array(SIMD_PROBE));
  } catch {}
  Promise.all([
    ac.audioWorklet.addModule(base + '/rnnoise-worklet.js'),
    fetch(base + (simd ? '/rnnoise_simd.wasm' : '/rnnoise.wasm')).then(function (r) {
      if (!r.ok) throw new Error('wasm ' + r.status);
      return r.arrayBuffer();
    })
  ])
    .then(function ([, wasmBinary]) {
      if (gen !== S.vi.gen) return; // turned off / restarted meanwhile
      // gate: also turn down what RNNoise leaves between words, on its own voice probability
      // (our patch to the vendored worklet; an older cached worklet ignores it)
      const node = new AudioWorkletNode(ac, VI_ID, {
        processorOptions: { maxChannels: 1, wasmBinary, gate: true }
      });
      const cur = track('audio') || raw; // the mic may have been swapped meanwhile
      const src = ac.createMediaStreamSource(new MediaStream([cur]));
      const dst = ac.createMediaStreamDestination(),
        out = dst.stream.getAudioTracks()[0];
      if (!out) throw new Error('no processed track');
      src.connect(node);
      node.connect(dst);
      S.vi.node = node;
      S.vi.src = src;
      S.vi.track = out;
      out.enabled = S.mic;
      return whenRunning(ac, 1500).then(function () {
        if (gen !== S.vi.gen) return;
        S.vi.state = 'on';
        setAudioSend();
        wsSend({ type: 'call-event', data: { ev: 'voiceiso-on', detail: simd ? 'simd' : 'plain' } });
        emit();
      });
    })
    .then(null, function (e) {
      if (gen === S.vi.gen) viFailed(e);
    });
}
// The mic was swapped under a running voice isolation: same context/worklet/processed track
// (peers keep receiving it untouched), only the source moves to the new raw mic.
export function rebindVoiceIso(): void {
  const v = S.vi,
    raw = track('audio');
  if (!v.ac || !v.node || !raw) return;
  if (v.src) {
    try {
      v.src.disconnect();
    } catch {}
  }
  v.src = v.ac.createMediaStreamSource(new MediaStream([raw]));
  v.src.connect(v.node);
}
function viFailed(e: unknown): void {
  log('voice isolation', e);
  stopVoiceIso(true);
  const { name, message } = thrown(e),
    err = message || name || String(e);
  S.vi.state = 'failed';
  S.vi.err = err;
  setAudioSend(); // back to the raw mic
  wsSend({
    type: 'call-event',
    data: { ev: 'voiceiso-fail', err: name || 'Error', detail: err.slice(0, 200) }
  });
  emit();
}
// Release everything (worklet, nodes, the processed track, the context); the sent audio goes
// back to the raw mic. quiet: no state change/emit (a restart or a fall-back follows).
export function stopVoiceIso(quiet: boolean): void {
  const v = S.vi;
  if (v.node) {
    try {
      v.node.port.postMessage('destroy');
      v.node.disconnect();
    } catch {}
  }
  if (v.src) {
    try {
      v.src.disconnect();
    } catch {}
  }
  const had = !!v.track;
  if (v.track) {
    try {
      v.track.stop();
    } catch {}
  }
  if (v.ac) {
    try {
      v.ac.close().then(null, function () {});
    } catch {}
  }
  v.node = v.src = v.track = v.ac = null;
  if (quiet) return;
  v.gen++;
  v.state = 'off';
  if (had) setAudioSend();
  emit();
}
// Start voice isolation from the next click/key anywhere on the page (a join without one).
export function viOnGesture(): void {
  const go = function () {
    document.removeEventListener('pointerdown', go, true);
    document.removeEventListener('keydown', go, true);
    if (S.inCall && S.vi.want && S.vi.state !== 'on' && S.vi.state !== 'starting') startVoiceIso(viContext());
  };
  document.addEventListener('pointerdown', go, true);
  document.addEventListener('keydown', go, true);
}
export function setVoiceIso(on: boolean): void {
  S.vi.want = on;
  lsSet('wp_voiceiso', S.vi.want ? '1' : '0');
  if (!S.inCall) {
    emit();
    return;
  }
  if (S.vi.want)
    startVoiceIso(viContext()); // created now, inside the user's click
  else stopVoiceIso(false);
}
