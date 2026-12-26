// Jellyfin counts a stop at the full runtime as watched whatever its MaxResumePct (90); short of that, leaving in
// the credits keeps it in Continue Watching.
import type { Player, RoomPlayer } from '../app.ts';
import { soundOf } from '../tracks.ts';
import { R } from '../page/core.ts';
import { jf } from '../page/jellyfin.ts';

const PROGRESS_MS = 10000;
// Jellyfin keeps one playing item per device, whichever item a Stopped names: a Playing that overtakes a Stopped
// is wiped by it.
let stopping: Promise<unknown> = Promise.resolve();

export const report: RoomPlayer['report'] = (kind, p = R.P) => {
  if (!p?.ms) return Promise.resolve();
  const v = p.v,
    done = kind === 'Stopped' && p.done && p.info?.RunTimeTicks;
  const body = {
    ItemId: p.item,
    MediaSourceId: p.ms.Id,
    PlaySessionId: p.psid,
    PlayMethod: p.method,
    PositionTicks: done || Math.round((v?.currentTime || 0) * 1e7),
    IsPaused: !v || v.paused,
    CanSeek: true,
    AudioStreamIndex: soundOf(p),
    SubtitleStreamIndex: p.subNow ?? -1
  };
  return jf('/Sessions/Playing' + (kind === 'Playing' ? '' : '/' + kind), {
    method: 'POST',
    body,
    keepalive: kind === 'Stopped'
  }).catch(() => {});
};
export function reportStopped(p: Player): void {
  if (p.reported) stopping = report('Stopped', p);
}
export function reportPlaying(p: Player): void {
  void stopping.then(() => {
    if (R.P !== p || p.reported) return;
    p.reported = true;
    void report('Playing');
    p.progress = setInterval(() => void report('Progress'), PROGRESS_MS);
  });
}
