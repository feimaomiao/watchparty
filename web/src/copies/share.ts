import { host } from '../room/host.ts';
import { bufferAhead } from '../shared/buffer.ts';
import type { Item } from '../shared/jellyfin.ts';
import { autoFetch } from './ahead.ts';
import { stop } from './download.ts';
import { brings } from './feed.ts';
import type { Job } from './job.ts';
import { isCopyUrl, playerVideo } from './page.ts';
import { standsAside } from './play.ts';
import { itemName } from './record.ts';
import { shareReport } from './report.ts';
import { ahead, quality, shareOn, shareParams, smallBps } from './settings.ts';
import { shareBudget, shareDepth, shareGate, sharePace } from './spare.ts';
import { jobNow, resolved, room, share, st, untry } from './state.ts';
import { kbps } from './words.ts';

export const SHARE_EVERY_MS = 2000,
  SHARE_RETRY_MS = 60000,
  SHARE_QUIET_MS = 10 * 60000,
  SHARE_TAG_MS = 10000;
export function shareJob(): Job | null {
  return st.job?.share ? st.job : null;
}
export function shareCalm(): void {
  share.calmAt = Date.now();
  share.hist = [];
}
export function shareStop(why: string): void {
  const j = shareJob();
  if (!j || j.state === 'verifying') return;
  share.why = share.why || why;
  untry(j.itemId);
  stop('share:' + (share.why || why));
}
function playingId(): string | null {
  let it = null;
  try {
    it = host().nowItem();
  } catch {}
  return it?.Id ? String(it.Id).toLowerCase() : null;
}
function itemDuration(v: HTMLVideoElement): number {
  if (isFinite(v.duration) && v.duration > 0) return v.duration;
  const pid = playingId();
  return ((pid && st.items[pid]?.RunTimeTicks) || 0) / 1e7;
}
function spellNote(): void {
  const j = shareJob(),
    sp = share.spell;
  if (sp && sp.job !== j) {
    share.spell = null;
    share.endedAt = Date.now();
    shareReport('stop', {
      reason: share.why || (sp.job.rec?.complete ? 'done' : 'ended'),
      mode: sp.mode,
      item: sp.item,
      ahead: Math.round(share.ahead),
      mb: Math.round((sp.job.shareBytes || 0) / 1e5) / 10
    });
  }
  if (j && !share.spell) {
    const it = st.items[j.itemId];
    share.spell = { job: j, mode: share.mode, item: (it && itemName(it)) || '' };
    shareReport('start', {
      mode: share.mode,
      item: share.spell.item,
      ahead: Math.round(share.ahead),
      rateKbps: share.mode === 'mid' ? kbps(share.rateBps) : 0,
      pipeKbps: kbps(share.pipe),
      contentKbps: kbps(share.content),
      peakS: Math.round(share.peak),
      startS: share.depth ? Math.round(share.depth.startS) : null
    });
  }
}
function shareCandidates(eps: Item[]): Item[] {
  const P = shareParams(),
    runs: number[] = [],
    need: number[] = [];
  for (const ep of eps) {
    const ms = ep.MediaSources?.[0],
      run = (ep.RunTimeTicks || ms?.RunTimeTicks || 0) / 1e7;
    let bps = ms?.Bitrate || 0;
    const rec = st.idx?.copies[String(ep.Id).toLowerCase()];
    if (quality() === 'small' && bps > smallBps(ep.Id)) bps = smallBps(ep.Id);
    runs.push(run);
    need.push((run * bps) / 8 - (rec?.bytes || 0));
  }
  const budget = shareBudget(share.left, runs, {
    capS: share.peak,
    startS: share.depth ? share.depth.startS : P.startS,
    calmS: P.calmMs / 1000,
    tailBps: brings.best * 8 || share.pipe,
    midBps: sharePace(share.pipe, share.content, P)
  });
  return eps.filter((_, k) => {
    const may = budget[k] ?? Infinity;
    return (need[k] ?? 0) <= may;
  });
}
export function shareTick(): void {
  const v = playerVideo(),
    now = Date.now(),
    j = shareJob(),
    pid = playingId();
  const streamOn = v && pid && !v.ended && !isCopyUrl(v.currentSrc || v.src);
  if (!shareOn() || !st.enabled || !ahead() || !st.idx || !streamOn) {
    share.mode = null;
    share.hist = [];
    if (j) shareStop(shareOn() ? 'no-stream' : 'off');
    spellNote();
    return;
  }
  const P = shareParams(),
    a = bufferAhead(v.buffered, v.currentTime),
    dur = itemDuration(v);
  share.hist.push([now, a]);
  share.hist = share.hist.filter(([at]) => now - at <= P.fallWindowMs);
  const top = Math.max(a, ...share.hist.map(([, bank]) => bank));
  if (share.peakItem !== pid) {
    share.peakItem = pid;
    share.peak = share.peakMark = 0;
    share.peakAt = now;
    share.held = null;
  }
  if (a > share.peakMark + P.riseS) {
    share.peakMark = a;
    share.peakAt = now;
  }
  if (a > share.peak) share.peak = a;
  const depth = (share.depth = shareDepth(share.peak, now - share.peakAt, P, share.held));
  if (now - share.peakAt >= P.plateauMs) share.held = depth;
  const g = shareGate(
    {
      ahead: a,
      toEnd: dur > 0 ? Math.max(0, dur - v.currentTime - a) : Infinity,
      calmMs: now - share.calmAt,
      fall: top - a,
      sharing: !!j
    },
    { calmMs: P.calmMs, tailS: P.tailS, startS: depth.startS, stopS: depth.stopS, fallS: P.fallS }
  );
  let abr = null;
  try {
    abr = host().stream();
  } catch {}
  share.mode = g.go ? g.mode : null;
  share.ahead = a;
  share.left = dur > 0 ? Math.max(0, dur - v.currentTime) : 0;
  share.pipe = abr ? abr.pipeBps() : null;
  share.content = abr ? abr.contentBps() : null;
  share.rateBps = share.mode === 'mid' ? sharePace(share.pipe, share.content, P) : 0;
  if (j && !g.go) shareStop(g.why);
  spellNote();
  if (j || !g.go || jobNow() || share.busy || now < share.retryAt) return;
  const fromId = pid;
  if (!room.list.some(e => String(e.Id).toLowerCase() !== fromId)) return;
  const still = () => shareOn() && share.mode !== null && playingId() === fromId && !!playerVideo();
  share.busy = true;
  share.why = null;
  resolved(room.list.filter(e => e.Type !== 'Movie' && String(e.Id).toLowerCase() !== fromId))
    .then(eps => {
      const c = shareCandidates(eps);
      share.looked = { eps: eps.length, candidates: c.length, at: Date.now() };
      return autoFetch(c, still, true);
    })
    .then(
      function (r) {
        share.busy = false;
        if (share.looked) share.looked.result = r;
        const w = share.why;
        share.retryAt =
          Date.now() +
          (w === 'low' || w === 'falling'
            ? SHARE_RETRY_MS
            : w
              ? 0
              : r === 'more'
                ? 0
                : r === 'none'
                  ? SHARE_QUIET_MS
                  : SHARE_RETRY_MS);
        spellNote();
      },
      function () {
        share.busy = false;
        share.retryAt = Date.now() + SHARE_RETRY_MS;
      }
    );
}
export function makeWay(id: string): void {
  room.quietAt = share.calmAt = Date.now();
  const j = st.job;
  if (!j || !standsAside(j, id)) return;
  if (j.share) {
    shareStop('load');
    return;
  }
  untry(j.itemId);
  stop('load');
}
