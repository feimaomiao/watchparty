// The subtitles against the sound: the room's offset, and the server's check (subsync.py).
// Asked once a text or ASS subtitle has been on SYNC_AFTER_MS and the room plays with this player
// well buffered (the server then reads the whole original, beside a stream that's under way), for
// the subtitle and sound track this player has; polled to the answer. The answer is only offered:
// Apply sets the room's offset (a plain shift), or plays the synced file for everyone (a fix that
// changes speed, which an offset can't make).
import { el } from '../dom.ts';
import type { Player } from '../app.ts';
import { readSyncAnswer, syncView, toRoomOffset } from '../subtitles.ts';
import type { SyncView } from '../subtitles.ts';
import { audioPos, soundOf } from '../tracks.ts';
import type { SubtitleKind } from '../tracks.ts';
import { BASE, R, send } from './from-room.ts';

const SYNC_AFTER_MS = 20000,
  SYNC_POLL_MS = 4000,
  NOT_YET_MS = 5000,
  RETRY_MS = 30000;
let shown = '', // what the row and the chip say
  hidden: string | null = null; // the suggestion whose chip was closed

/** Seconds the room shows this item's subtitles earlier. */
export const subOffset = (): number => (R.P && R.suboffsets[R.P.item]) || 0;
/** What the popover says of it. */
export function renderOffset(): void {
  const off = subOffset(),
    offv = el('wp-offv'),
    t = (off > 0 ? '+' : '') + off.toFixed(1) + ' s';
  if (offv.textContent !== t) offv.textContent = t; // (4×/s from renderBar: skip writes that change nothing)
  renderSync();
}
/** The room's offsets changed: said, and told to what draws the subtitle that is on (one put on later asks subOffset). */
export function applyOffset(): void {
  renderOffset();
  for (const drawer of [R.P?.octo, R.P?.pgs]) if (drawer) drawer.timeOffset = subOffset();
}

/** The kind of file the server lines up for it, null for one it can't. */
export const syncFmt = (kind: SubtitleKind | null): 'srt' | 'ass' | null =>
  kind === 'text' ? 'srt' : kind === 'ass' ? 'ass' : null;
interface Want {
  sub: number;
  pos: number; // the sound track's place in the file
  fmt: string;
}
/** A subtitle came on, or none (index null). */
export function scheduleSync(p: Player, index: number | null, kind: SubtitleKind | null): void {
  const pos = audioPos(p.ms, soundOf(p)),
    fmt = syncFmt(kind),
    want = R.subsyncOn && index !== null && index >= 0 && fmt && pos >= 0 ? { sub: index, pos, fmt } : null,
    key = want && index + ':' + pos + ':' + fmt;
  if (p.syncFor === key) return; // (the same subtitle again: a reload of it keeps its answer)
  clearTimeout(p.syncT);
  p.syncFor = key;
  p.sync = null;
  p.syncPrev = null;
  if (want) p.syncT = setTimeout(() => checkSync(p, want, key), SYNC_AFTER_MS);
  renderSync();
}
function checkSync(p: Player, want: Want, key: string | null): void {
  const over = (): boolean => R.P !== p || p.syncFor !== key;
  const again = (ms: number): void => {
    p.syncT = setTimeout(() => checkSync(p, want, key), ms);
  };
  if (over()) return;
  if (!p.sync && (R.TL?.phase !== 'playing' || !p.v || p.v.readyState < 3)) {
    again(NOT_YET_MS);
    return;
  }
  fetch(BASE + '/subsync', {
    method: 'POST',
    cache: 'no-store',
    body: JSON.stringify({ token: R.A?.token, item: p.item, msid: p.ms?.Id, ...want })
  })
    .then((r): Promise<unknown> => r.json())
    .then(
      x => {
        if (over()) return;
        p.sync = readSyncAnswer(x);
        renderSync();
        if (p.sync?.state === 'queued' || p.sync?.state === 'running') again(SYNC_POLL_MS);
      },
      () => {
        if (!over()) again(RETRY_MS);
      }
    );
}
/** The synced file the room plays for the subtitle that is on. */
function fileKey(p: Player): string | null {
  const sf = R.subfiles[p.item];
  return sf && sf.sub === p.subNow ? sf.key : null;
}
const viewOf = (p: Player | null): SyncView | null => p && syncView(p.sync, subOffset(), fileKey(p), p.syncPrev);
function renderSync(): void {
  const v = viewOf(R.P),
    look = v ? v.text + '|' + v.act + '|' + v.hint : '';
  if (look === shown) return; // (called with every bar render)
  shown = look;
  el('wp-sync').hidden = !v;
  el('wp-synct').textContent = v ? v.text : '';
  el('wp-syncbtn').hidden = !v?.act;
  el('wp-syncbtn').textContent = v?.act === 'undo' ? 'Undo' : 'Apply';
  // worth acting on: a chip in the bar too (until its ×: the same suggestion stays hidden; a new one shows)
  const chip = !!v?.hint && v.act === 'apply' && look !== hidden;
  el('wp-syncchip').hidden = !chip;
  el('wp-syncchip-t').textContent = chip ? v.short || v.text : '';
  el('wp-avbtn').classList.toggle('wp-hint', !!v?.hint && !chip); // hidden from the bar: a dot on tune
}
export function hideSyncChip(): void {
  hidden = shown;
  shown = '';
  renderSync();
}
export function applySync(): void {
  const p = R.P,
    v = viewOf(p);
  if (!p?.sync || !v?.act) return;
  const { scale = 1, offset = 0, key, fmt } = p.sync;
  if (v.act === 'undo') {
    if (fileKey(p)) send({ type: 'subfile', item: p.item, key: null });
    send({ type: 'suboffset', item: p.item, s: p.syncPrev ?? 0 });
    p.syncPrev = null;
  } else {
    p.syncPrev = subOffset();
    const drifts = Math.abs(scale - 1) >= 0.0005;
    if (drifts) send({ type: 'subfile', item: p.item, sub: p.subNow, key: key ?? null, fmt });
    send({ type: 'suboffset', item: p.item, s: drifts ? 0 : toRoomOffset(offset) });
  }
  renderSync();
}
