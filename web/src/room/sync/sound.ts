// May this page start sound?
// A browser won't start sound in a page nobody has clicked in (one just reloaded, or opened from a
// link) unless it already trusts the site. Such a player says it is ready for a START only once it
// has been clicked, so the room waits for that viewer by name instead of starting without them
// (2026-11-09: after a reload the room played on while the viewer sat on "Click anywhere"). Asked
// once, with a silent sound of its own: the movie's player isn't touched. No answer, or anything
// but a refusal, counts as yes (player.ts playSafe still catches a start that is refused after all).
import { R } from '../page/core.ts';
import { msg } from '../page/stage.ts';
import { askTaps, tapped, tapsCount } from '../player/elements.ts';
import { gated } from '../timeline.ts';

const SOUND_ASK_MS = 3000;
type Answer = 'ok' | 'need'; // (a click first)
const sound: { state: Answer | null; asked: boolean; since: number; held: boolean } = {
  state: null, // not known yet
  asked: false,
  since: 0,
  held: false // the room waits for this page's click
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
// the room isn't waiting on this page's click any more (clicked, or the start was called off)
function release(): void {
  if (!sound.held) return;
  sound.held = false;
  if (R.P) R.P.needGesture = false;
  msg('');
}
/** A start that was called off, or another item's player: nobody waits for the click. */
export function soundCheck(): void {
  if (sound.held && (!R.TL || !gated(R.TL) || !R.P?.needGesture)) release();
}

/** Asks, once; `answered`: the answer is in, or it changed. */
export function askSound(answered: () => void): void {
  if (sound.asked) return;
  sound.asked = true;
  sound.since = Date.now();
  askTaps();
  const onGesture = (e: Event): void => {
    const waited = sound.held || sound.state !== 'ok';
    // (the press that lets this page in is never also a room command: ▶ would pause everyone)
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
// for a start: true once this page may play with sound; else it says what it needs and the room waits
export function soundReady(answered: () => void): boolean {
  askSound(answered);
  if (!sound.state && !document.hidden && Date.now() - sound.since > SOUND_ASK_MS) answer('ok');
  if (sound.state === 'ok') return true;
  if (sound.state === 'need') needClick();
  return false;
}
/** The room waits for this page's click, and says so. */
export function needClick(): void {
  if (sound.held || !R.P) return;
  sound.held = true;
  R.P.needGesture = true;
  msg('Click anywhere to join. The room is waiting for you.');
  R.tel('needclick');
}
