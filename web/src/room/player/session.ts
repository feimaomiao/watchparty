// Jellyfin's session: Continue Watching / Played, and Stopped ends the transcode at once. A player the
// room moved on from (p.done) stops at the full runtime: Jellyfin counts that as watched whatever its
// MaxResumePct (90), and leaving in the credits, short of that, would keep it in Continue Watching.
import type { Player, RoomPlayer } from '../app.ts';
import { soundOf } from '../tracks.ts';
import { R } from '../page/core.ts';
import { jf } from '../page/jellyfin.ts';

const PROGRESS_MS = 10000;
// the last Stopped, answered or failed. The next item's Playing waits for it. One that overtook it was
// wiped by it (Jellyfin keeps one item per device, whichever Stopped names), and the room's viewer
// looked idle there until the next Progress (2026-12-16: an item made ready says Playing at once).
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
    AudioStreamIndex: soundOf(p), // (Jellyfin remembers it: the account's next default)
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
/** Once its <video> knows what it plays: Playing, and where it is from then on. */
export function reportPlaying(p: Player): void {
  void stopping.then(() => {
    if (R.P !== p || p.reported) return;
    p.reported = true;
    void report('Playing');
    p.progress = setInterval(() => void report('Progress'), PROGRESS_MS);
  });
}
