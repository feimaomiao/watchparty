import type { RollInfo } from '../copies/app.ts';
import { PIECES_SAFE_S } from '../shared/buffer.ts';
import type { ItemSource } from '../shared/jellyfin.ts';
import type { LoadOptions, Player } from './app.ts';
import { itemTitle } from './words.ts';

export function piecesHere(i: RollInfo | null | undefined, pos: number, end: number): number {
  const here = i?.aheadS || 0;
  return i?.done && end > 0 && pos + here >= end - 1 ? PIECES_SAFE_S : here;
}
export function copyGate(o: Pick<LoadOptions, 'noCopy' | 'why' | 'burn'>, lc: unknown): string {
  return o.noCopy ? o.why || 'error' : !lc ? 'not-ready' : o.burn != null ? 'burned-subs' : '';
}
export function piecesSound(want: number | null | undefined, sound: number | null | undefined): boolean {
  return want == null || want < 0 || (sound != null && want === sound);
}
const KINDS = { DirectPlay: 'direct', DirectStream: 'remux', Transcode: 'transcode' } as const;
export function srcKindOf(p: Pick<Player, 'copy' | 'kind' | 'method'>): string {
  if (p.copy) return p.kind === 'file' ? 'copy' : 'pieces';
  return (p.method && KINDS[p.method]) ?? '';
}
export function playRow(
  p: Player,
  action: string,
  o: {
    ts: string;
    now: number;
    user: string | null | undefined;
    deviceId: string;
    ahead?: number | null;
    pct?: number | null;
    call?: boolean;
    hidden?: boolean;
    link?: number;
    level?: number;
  }
) {
  return {
    type: 'play',
    ts: o.ts,
    user: o.user,
    deviceId: o.deviceId,
    item: p.info ? itemTitle(p.info) : '',
    itemId: p.item,
    pos: Math.round((p.startAt ?? NaN) * 100) / 100,
    srcKind: srcKindOf(p),
    reason: p.why || undefined,
    ahead: o.ahead == null ? undefined : Math.round(o.ahead),
    pct: o.pct ?? undefined,
    trigger: p.trigger,
    durationMs: Math.max(0, o.now - p.t0),
    action,
    call: !!o.call,
    hidden: !!o.hidden,
    startHidden: !!p.hidden0,
    audioPick: num(p.audioPick),
    sound: num(p.sound),
    soundLang: langOf(p.ms, p.sound),
    sub: num(p.subNow),
    early: p.early || undefined,
    ptsShift: num(p.ptsShift),
    linkKbps: o.link && o.link > 0 ? Math.round(o.link / 1000) : undefined,
    levelKbps: o.level && o.level > 0 ? Math.round(o.level / 1000) : undefined,
    detail: p.failWhy || undefined
  };
}
function num(v: number | null | undefined): number | undefined {
  return typeof v === 'number' && isFinite(v) ? v : undefined;
}
function langOf(ms: ItemSource | null | undefined, index: number | null | undefined): string | undefined {
  if (index == null) return undefined;
  const s = ms?.MediaStreams?.find(x => x.Type === 'Audio' && x.Index === index);
  return s?.Language ? s.Language.slice(0, 8) : undefined;
}
export function cleanBps(samples: { t: number; bps: number; shared: boolean }[], t0: number): number[] {
  return samples.filter(s => s.t >= t0 && !s.shared).map(s => s.bps);
}
