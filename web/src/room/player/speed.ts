// The stream's cap, once per page. A 2 MB test before PlaybackInfo cost a remote viewer ~3 s of
// the page's first load (5 Mbps; production startup marks 2026-11..12: 4-6 s before PlaybackInfo,
// a copy's load too), so a connection this browser measured lately stands in for it (link.ts
// linkStandIn: copies, pieces and earlier tests keep it fresh).
import { clamp } from '../numbers.ts';
import { R } from '../page/core.ts';
import { authHeader } from '../page/jellyfin.ts';
import { pref } from '../page/prefs.ts';

const TEST_MS = 15000,
  TEST_BYTES = 2000000,
  SLOWEST = 1.5e6,
  NO_CAP = 1e9;
const capOf = (bps: number): number => Math.round(clamp(bps * 0.7, SLOWEST, NO_CAP)); // 0.7: headroom

/** bits/s, for this load. */
export async function measureBitrate(): Promise<number> {
  const forced = +pref('wp_room_bitrate', '0');
  if (forced > 0) return (R.bitrate = forced);
  if (R.bitrate) return R.bitrate;
  const known = R.linkStandIn();
  if (!(known > 0)) return bitrateTest();
  R.bitrate = capOf(known);
  R.qualityMenu();
  return R.bitrate;
}
async function bitrateTest(): Promise<number> {
  // (stopped after TEST_MS: a test that went quiet would hold the load, and one this slow
  // is under the lowest rate anyway -- that rate for this load only, measured again on the next)
  const t0 = performance.now(),
    ctrl = new AbortController();
  let late = false;
  const t = setTimeout(() => {
    late = true;
    ctrl.abort();
  }, TEST_MS);
  let got: number;
  try {
    const r = await fetch(R.JF + '/Playback/BitrateTest?size=' + TEST_BYTES, {
      headers: { Authorization: authHeader() },
      cache: 'no-store',
      signal: ctrl.signal
    });
    got = (await r.arrayBuffer()).byteLength;
  } catch {
    clearTimeout(t);
    return late ? SLOWEST : (R.bitrate = NO_CAP);
  }
  clearTimeout(t);
  const bps = (got * 8) / Math.max(0.05, (performance.now() - t0) / 1000);
  if (got >= TEST_BYTES / 2) R.linkSample(bps, 'test'); // (the connection to the server: link.ts)
  R.bitrate = capOf(bps);
  R.qualityMenu();
  return R.bitrate;
}
