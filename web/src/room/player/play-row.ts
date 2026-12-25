// What a load played, for /telemetry: one `play` row (../play-row.ts says what is in it).
// Sent at the first canplay (not playing: the start gate ties that to the other viewers), or when the
// load gives up, is stopped or fails first.
import { bufferAhead } from '../../shared/buffer.ts';
import type { Player } from '../app.ts';
import { playRow } from '../play-row.ts';
import { dropFrame } from './frame.ts';
import { BASE, R } from '../page/core.ts';
import { deviceId } from '../page/jellyfin.ts';
import { playerFailed } from '../page/stage.ts';

function callOn(): boolean {
  try {
    return !!window.__wpCall?.inCall();
  } catch {
    return false;
  }
}
/** Seconds this player has in hand; null: it has no <video> yet. */
export function aheadOf(p: Player): number | null {
  if (p.roll) return p.roll.info().aheadS;
  if (!p.v) return null;
  return p.copy ? Math.max(0, (p.duration || 0) - p.v.currentTime) : bufferAhead(p.v.buffered, p.v.currentTime);
}
function piecesPct(p: Player): number | null {
  const st = window.__wpLocalCopy?.rollStatus(p.item);
  return st?.size ? Math.min(100, Math.round((st.held / st.size) * 100)) : null;
}
export function playDone(action: string, p = R.P): void {
  if (!p || p.played) return;
  p.played = action;
  clearTimeout(p.playT);
  let row: string;
  try {
    row = JSON.stringify(
      playRow(p, action, {
        ts: new Date().toISOString(),
        now: Date.now(),
        user: R.A && R.A.name,
        deviceId: deviceId(),
        ahead: aheadOf(p),
        pct: p.roll ? piecesPct(p) : p.pct,
        call: callOn(),
        hidden: document.hidden,
        link: R.link().usual,
        level: !p.copy && R.bitrate && R.bitrate > 0 && R.bitrate < 1e9 ? R.bitrate : 0
      })
    );
  } catch {
    return;
  }
  try {
    if (navigator.sendBeacon(BASE + '/telemetry', row)) return;
  } catch {}
  fetch(BASE + '/telemetry', { method: 'POST', body: row, keepalive: true }).catch(() => {});
}
/** This player gives up: Retry, and the others aren't held. */
export function failed(text: string): void {
  dropFrame();
  playDone('failed');
  playerFailed(text);
}
