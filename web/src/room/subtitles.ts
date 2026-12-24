// The room's subtitle timing, and the text subtitles this page draws.
import { number, shape, text } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';

// ffsubsync moves the subtitle by x s (later when x > 0); the room's offset is added to the video's
// time before the subtitle is looked up (cuesAt(cues, t + off), and libass / libpgs's timeOffset),
// so a positive offset shows them EARLIER and the same fix as an offset is -x.
export function toRoomOffset(x: number): number {
  return Math.round(-x * 100) / 100 + 0;
}
/** The server's answer about a subtitle's timing (subsync.py). A refusal has an `error` and no `state`. */
export const readSyncAnswer = shape(
  {},
  { state: text, error: text, scale: number, offset: number, key: text, fmt: text, sub: number }
);
export type SyncAnswer = Shaped<typeof readSyncAnswer>;

// What the subtitle timing row says of a sync answer (subsync.py; null: nothing to say):
// {text, act: 'apply' | 'undo' | null, hint: worth pointing at, short: the bar chip's words (with hint)}. cur: the room's offset now;
// fileKey: the synced file the room plays for this subtitle, if any; prev: the offset before an
// Apply here (undo puts it back).
export interface SyncView {
  text: string;
  act: 'apply' | 'undo' | null;
  hint: boolean;
  short?: string;
}
export function syncView(
  j: SyncAnswer | null | undefined,
  cur: number,
  fileKey: string | null | undefined,
  prev: number | null | undefined
): SyncView | null {
  if (!j) return null;
  if (j.state === 'queued' || j.state === 'running')
    return { text: 'Checking the subtitles against the sound…', act: null, hint: false };
  // another episode's lines (subsync.py mismatch): no timing makes them right
  if (j.error === 'mismatch')
    return {
      text: "These subtitles don't match what's said: they may be another episode's. Try another track.",
      act: null,
      hint: true
    };
  if (j.state !== 'done')
    return {
      text: "Couldn't check the subtitles against the sound" + (j.error ? ' (' + j.error + ')' : '') + '.',
      act: null,
      hint: false
    };
  const { scale = 1, offset = 0 } = j,
    undo = prev != null ? 'undo' : null;
  if (Math.abs(scale - 1) >= 0.0005) {
    if (fileKey && fileKey === j.key)
      return {
        text: 'Synced to this sound (they ran ×' + scale.toFixed(3) + ').',
        act: undo || 'undo',
        hint: false
      };
    return {
      text: 'The subtitles drift against this sound (×' + scale.toFixed(3) + ').',
      act: 'apply',
      hint: true,
      short: 'Subtitles drift from the sound'
    };
  }
  const d = toRoomOffset(offset) - cur;
  if (fileKey || Math.abs(d) < 0.1) return { text: 'In step with this sound.', act: undo, hint: false };
  const how = Math.abs(d).toFixed(1) + ' s ' + (d > 0 ? 'late' : 'early');
  return {
    text: 'The subtitles are ' + how + ' for this sound.',
    act: 'apply',
    hint: true,
    short: 'Subtitles ' + how
  };
}
function vttTime(t: string): number | null {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(t.trim());
  if (!m) return null;
  const [, h = '0', min = '0', s = '0', ms = '0'] = m;
  return +h * 3600 + +min * 60 + +s + +(ms + '00').slice(0, 3) / 1000;
}
// WebVTT (what Jellyfin delivers for every text format) -> [{start, end, text}]; tags dropped.
export interface Cue {
  start: number;
  end: number;
  text: string;
}
export function parseVtt(vtt: string | null | undefined): Cue[] {
  const out: Cue[] = [],
    blocks = String(vtt || '')
      .replace(/\r/g, '')
      .split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n'),
      j = lines.findIndex(l => l.includes('-->'));
    const [from, to] = lines[j]?.split('-->') ?? [];
    if (from === undefined) continue;
    const a = vttTime(from),
      b = vttTime((to ?? '').trim().split(/\s+/)[0] ?? '');
    if (a === null || b === null || b <= a) continue;
    const t = lines
      .slice(j + 1)
      .join('\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .trim();
    if (t) out.push({ start: a, end: b, text: t });
  }
  return out.sort((x, y) => x.start - y.start);
}
// The cues showing at subtitle time t (video time + offset), as one string.
export function cuesAt(cues: Cue[], t: number): string {
  return cues
    .filter(c => c.start <= t && t < c.end)
    .map(c => c.text)
    .join('\n');
}
