import { LINK_HEADROOM } from '../link.ts';
import { clamp } from '../numbers.ts';
import { R } from '../page/core.ts';
import { authHeader } from '../page/jellyfin.ts';
import { pref } from '../page/prefs.ts';

const TEST_MS = 15000,
  TEST_BYTES = 2000000,
  SLOWEST = 1.5e6,
  NO_CAP = 1e9;
const capOf = (bps: number): number => Math.round(clamp(bps * LINK_HEADROOM, SLOWEST, NO_CAP));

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
  if (got >= TEST_BYTES / 2) R.linkSample(bps, 'test');
  R.bitrate = capOf(bps);
  R.qualityMenu();
  return R.bitrate;
}
