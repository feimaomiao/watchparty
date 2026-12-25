// One load of the room's player, as a telemetry row.
import type { RollInfo } from '../copies/app.ts';
import { PIECES_SAFE_S } from '../shared/buffer.ts';
import type { ItemSource } from '../shared/jellyfin.ts';
import type { LoadOptions, Player } from './app.ts';
import { itemTitle } from './words.ts';

// Seconds of a movie in pieces on disk past pos, unbroken (i: the roll's info(), end: the item's end):
// PIECES_SAFE_S once all that's left is here, or its last two minutes would read as running out.
export function piecesHere(i: RollInfo | null | undefined, pos: number, end: number): number {
  const here = i?.aheadS || 0;
  return i?.done && end > 0 && pos + here >= end - 1 ? PIECES_SAFE_S : here;
}
// -- a load of the room's player, as telemetry (player/play-row.ts posts one `play` row per load) --
// why this load won't ask for a copy at all ('': it asks). o: loadItem's; lc: local-copy.js has answered
export function copyGate(o: Pick<LoadOptions, 'noCopy' | 'why' | 'burn'>, lc: unknown): string {
  return o.noCopy ? o.why || 'error' : !lc ? 'not-ready' : o.burn != null ? 'burned-subs' : '';
}
// whether a movie's pieces play this sound: none asked for, or the track the roll's conversion
// carries (sound: its index; null: it doesn't say, so only what Jellyfin picks by itself). The
// room's PlaybackInfo now names the pick, so its DefaultAudioStreamIndex IS the pick: not a test.
export function piecesSound(want: number | null | undefined, sound: number | null | undefined): boolean {
  return want == null || want < 0 || (sound != null && want === sound);
}
const KINDS = { DirectPlay: 'direct', DirectStream: 'remux', Transcode: 'transcode' } as const;
export function srcKindOf(p: Pick<Player, 'copy' | 'kind' | 'method'>): string {
  if (p.copy) return p.kind === 'file' ? 'copy' : 'pieces';
  return (p.method && KINDS[p.method]) ?? '';
}
// p: the player; action: ok | timeout | stopped | failed; o: {ts, now (ms), user, deviceId, ahead, pct, call,
// link (bits/s, link.ts linkSummary's usual), level (a stream's cap, bits/s)}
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
    // the sound asked for and the one heard (Jellyfin indexes; 2026-11-10's English label over
    // Japanese sound), and the subtitle on (-1 none)
    audioPick: num(p.audioPick),
    sound: num(p.sound),
    soundLang: langOf(p.ms, p.sound),
    sub: num(p.subNow),
    early: p.early || undefined, // (made ready while the item before played: 'info' its details, 'media' its file too)
    // a Jellyfin stream: how late hls.js put the picture, s (0 but for a bug: trueTimeLoader)
    ptsShift: num(p.ptsShift),
    // the connection to the server as this browser usually measures it, and a stream's cap, kbps
    linkKbps: o.link && o.link > 0 ? Math.round(o.link / 1000) : undefined,
    levelKbps: o.level && o.level > 0 ? Math.round(o.level / 1000) : undefined,
    detail: p.failWhy || undefined
  }; // (what stopped a stream: player/hls.ts hlsWhy)
}
function num(v: number | null | undefined): number | undefined {
  return typeof v === 'number' && isFinite(v) ? v : undefined;
}
function langOf(ms: ItemSource | null | undefined, index: number | null | undefined): string | undefined {
  if (index == null) return undefined;
  const s = ms?.MediaStreams?.find(x => x.Type === 'Audio' && x.Index === index);
  return s?.Language ? s.Language.slice(0, 8) : undefined;
}
// Per-fragment throughput samples {t, bps, shared} since t0, as bps. shared: loaded while a party
// copy downloaded alongside the stream (local-copy.js, window.__wpLcShare) -- that fragment shared
// the connection, so its rate says nothing about the pipe; left out of every decision.
export function cleanBps(samples: { t: number; bps: number; shared: boolean }[], t0: number): number[] {
  return samples.filter(s => s.t >= t0 && !s.shared).map(s => s.bps);
}
