import type { Player } from '../app.ts';
import { say } from '../shown.ts';
import { readSyncAnswer, syncView, toRoomOffset } from '../subtitles.ts';
import type { SyncView } from '../subtitles.ts';
import { audioPos, soundOf } from '../tracks.ts';
import type { SubtitleKind } from '../tracks.ts';
import { BASE, R } from '../page/core.ts';
import { send } from '../page/wire.ts';

const SYNC_AFTER_MS = 20000,
  SYNC_POLL_MS = 4000,
  NOT_YET_MS = 5000,
  RETRY_MS = 30000;
let closed: string | null = null;

export const subOffset = (): number => (R.P && R.suboffsets[R.P.item]) || 0;
export function renderOffset(): void {
  say(R.shown.bar, { offset: subOffset() });
  renderSync();
}
export function shiftSubs(by: number): void {
  if (R.P) send({ type: 'suboffset', item: R.P.item, s: Math.round((subOffset() + by) * 100) / 100 });
}
export function applyOffset(): void {
  renderOffset();
  for (const drawer of [R.P?.octo, R.P?.pgs]) if (drawer) drawer.timeOffset = subOffset();
}

export const syncFmt = (kind: SubtitleKind | null): 'srt' | 'ass' | null =>
  kind === 'text' ? 'srt' : kind === 'ass' ? 'ass' : null;
interface Want {
  sub: number;
  pos: number;
  fmt: string;
}
export function scheduleSync(p: Player, index: number | null, kind: SubtitleKind | null): void {
  const pos = audioPos(p.ms, soundOf(p)),
    fmt = syncFmt(kind),
    want = R.subsyncOn && index !== null && index >= 0 && fmt && pos >= 0 ? { sub: index, pos, fmt } : null,
    key = want && index + ':' + pos + ':' + fmt;
  if (p.syncFor === key) return;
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
function fileKey(p: Player): string | null {
  const sf = R.subfiles[p.item];
  return sf && sf.sub === p.subNow ? sf.key : null;
}
const viewOf = (p: Player | null): SyncView | null => p && syncView(p.sync, subOffset(), fileKey(p), p.syncPrev);
const lookOf = (v: SyncView): string => v.text + '|' + v.act + '|' + v.hint;
function renderSync(): void {
  const v = viewOf(R.P);
  if (!v) return say(R.shown.bar, { check: null });
  const chip = v.hint && v.act === 'apply' && lookOf(v) !== closed ? v.short || v.text : null;
  say(R.shown.bar, { check: { text: v.text, act: v.act, chip, dot: v.hint && chip === null } });
}
export function hideSyncChip(): void {
  const v = viewOf(R.P);
  closed = v && lookOf(v);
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
