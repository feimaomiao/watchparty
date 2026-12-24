// The slow-night pop-up (slowDue): stalls counted from the player's health (stall-telemetry.js).
import { roomApp } from '../app.ts';
import { R } from './core.ts';
import { slowDue, slowText } from '../link.ts';
import { stream } from './page-host.ts';

const told = new Set<string>(); // the items it was said for
let slow: { item: string; seen: number; stalls: number[] } | null = null;

export function slowTick(): void {
  const h = window.__wpPlayHealth,
    p = R.P;
  if (!h || !p || !window.__wpNotice) return;
  if (slow?.item !== p.item) slow = { item: p.item, seen: h.stalledAt || 0, stalls: [] };
  if (h.stalledAt && h.stalledAt !== slow.seen) {
    slow.seen = h.stalledAt;
    if (h.stallKind === 'network-starved') slow.stalls.push(h.stalledAt);
  }
  if (told.has(p.item) || !slowDue(slow.stalls, Date.now())) return;
  told.add(p.item);
  window.__wpNotice.show(
    slowText({ kind: p.copy ? 'copy' : 'stream', ...rates(p.item, !!p.copy) }),
    'slow',
    'network_check'
  );
}
/** bits/s: what comes in right now, and what the item plays at; 0 for what isn't known. */
function rates(item: string, copy: boolean): { now: number; need: number } {
  try {
    if (!copy) {
      const auto = R.bitrate && R.bitrate < 1e9 ? R.bitrate : 0;
      return { now: stream.pipeBps() ?? 0, need: stream.contentBps() || auto };
    }
    const st = window.__wpLocalCopy?.rollStatus(item),
      secs = (R.P?.info?.RunTimeTicks ?? 0) / 1e7;
    return { now: roomApp().link().now, need: st && secs ? ((st.need || st.size || 0) * 8) / secs : 0 };
  } catch {
    return { now: 0, need: 0 };
  }
}
