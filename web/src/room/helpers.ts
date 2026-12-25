// The room's pure helpers that are taken from R: tests/e2e_hls/stream_restart.ts plays a stream with these, as the page
// does. Our scripts import them.
import { HOLE_STUCK_MS, atHole, farSeek } from './loading.ts';
import { trueTimeLoader } from './true-time.ts';

export const helpers = { HOLE_STUCK_MS, atHole, farSeek, trueTimeLoader };
