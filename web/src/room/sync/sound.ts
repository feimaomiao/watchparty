// A browser won't start sound in a page nobody has clicked in unless it already trusts the site.
import { R } from '../page/core.ts';
import { msg } from '../page/stage.ts';
import { askTaps, tapped, tapsCount } from '../player/elements.ts';
import { gated } from '../timeline.ts';

const SOUND_ASK_MS = 3000;
type Answer = 'ok' | 'need';
const sound: { state: Answer | null; asked: boolean; since: number; held: boolean } = {
  state: null,
  asked: false,
  since: 0,
  held: false
};

export const isRefusal = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && 'name' in e && e.name === 'NotAllowedError';

function silentWav(): string {
  const n = 400,
    b = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  b.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVEfmt ');
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, 8000, true);
  b.setUint32(28, 16000, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  str(36, 'data');
  b.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' }));
}
function answer(a: Answer): void {
  if (sound.state === 'ok' || sound.state === a) return;
  sound.state = a;
  if (a === 'ok') release();
}
function release(): void {
  if (!sound.held) return;
  sound.held = false;
  if (R.P) R.P.needGesture = false;
  msg('');
}
export function soundCheck(): void {
  if (sound.held && (!R.TL || !gated(R.TL) || !R.P?.needGesture)) release();
}

export function askSound(answered: () => void): void {
  if (sound.asked) return;
  sound.asked = true;
  sound.since = Date.now();
  askTaps();
  const onGesture = (e: Event): void => {
    const waited = sound.held || sound.state !== 'ok';
    if (sound.held) e.stopPropagation();
    tapped(sound.state === 'need');
    if (!tapsCount()) {
      document.removeEventListener('click', onGesture, true);
      document.removeEventListener('keydown', onGesture, true);
    }
    if (!waited) return;
    release();
    answer('ok');
    answered();
  };
  document.addEventListener('click', onGesture, true);
  document.addEventListener('keydown', onGesture, true);
  if (navigator.userActivation?.hasBeenActive) {
    sound.state = 'ok';
    return;
  }
  // (a hidden tab that never played loads no media: its answer comes once it is looked at)
  document.addEventListener('visibilitychange', () => {
    sound.since = Date.now();
  });
  try {
    const a = new Audio(),
      url = silentWav();
    const over = (s: Answer): void => {
      try {
        a.pause();
        URL.revokeObjectURL(url);
      } catch {}
      answer(s);
      answered();
    };
    a.src = url;
    a.play().then(
      () => over('ok'),
      (e: unknown) => over(isRefusal(e) ? 'need' : 'ok')
    );
  } catch {
    answer('ok');
  }
}
export function soundReady(answered: () => void): boolean {
  askSound(answered);
  if (!sound.state && !document.hidden && Date.now() - sound.since > SOUND_ASK_MS) answer('ok');
  if (sound.state === 'ok') return true;
  if (sound.state === 'need') needClick();
  return false;
}
export function needClick(): void {
  if (sound.held || !R.P) return;
  sound.held = true;
  R.P.needGesture = true;
  msg('Click anywhere to join. The room is waiting for you.');
  R.tel('needclick');
}
