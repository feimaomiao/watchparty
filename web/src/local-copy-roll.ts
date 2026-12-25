/* Party copies: movies in pieces.
 * A part of local-copy.js (its header says what party copies are), which loads it beside itself the
 * first time a party room plays or lists a movie; they share window.__wpLocalCopyApp (LC).
 *
 * A whole copy plays only once it's all here: ~4.4 GB of a two-hour movie before the first frame.
 * So a movie's copy is a ROLLING one instead: the server's conversion (its copy cache) cut into the
 * same 32 MiB parts, each fetched on its own (/copies/file &from= &to=), as many ahead of where the
 * room is as this browser's storage budget allows (wp_lc_budget_gb), and each one deleted once the
 * room is well past it. Played through hls.js from a byte-range playlist the server's index gives
 * (/copies/index: fmp4.py): a fragment held here is read from disk, one that isn't (a seek out of
 * the window, a part not in yet) straight from the server's cache, as a stream would be.
 * Fetched in bursts: the window is filled while the link allows, then nothing until a quarter of it
 * has played -- the link stays the call's. In a call the burst is paced like downloading ahead, unless
 * the movie is nearly out of what's here (ROLL_URGENT_S): then the movie comes first.
 * A viewer can have all of a movie instead (wp_lc_whole, per room): nothing is dropped while it fits
 * the storage, it plays from what's here all along, and once every part is in it becomes a whole copy
 * (settle): it needs no server from then on.
 * Rolling copies live in their own map (idx.rolls), apart from idx.copies: no whole-copy path (the
 * dialog's list, the start-up sweep, verify) ever sees one. */
import { close, settle, settling } from './copies/pieces/end.ts';
import { fillNow, filled, forget, noCache, prefetch, removeRoll, status, sweep } from './copies/pieces/fill.ts';
import { open } from './copies/pieces/open.ts';
import { core, openNow, pieces } from './copies/pieces/state.ts';
import type { Parts } from './copies/app.ts';

/** What the core and the room reach of it. */
const roll = {
  rollOpen: open,
  rollPrefetch: prefetch,
  rollNow: fillNow,
  rollFilled: filled,
  rollForget: forget,
  rollSettle(id) {
    settle(id);
    return settling.get(id) ?? Promise.resolve();
  },
  rollNoCache: id => noCache.has(id),
  rollPlaying() {
    const cur = openNow();
    return cur?.play ? cur.itemId : null;
  },
  rollFill() {
    const cur = openNow();
    return cur && !cur.play && (cur.fetch || cur.bursting || !cur.tick) ? { itemId: cur.itemId, now: cur.now } : null;
  },
  rollStatus: status,
  rollRemove: removeRoll,
  rollBusy() {
    const cur = openNow();
    return !!cur?.fetch || !!cur?.bursting;
  },
  liveRoll() {
    const cur = openNow();
    return cur?.owner && cur.rec ? cur.rec : null;
  },
  // An episode is due (roomTick): a movie's fill ahead stops, what's here stays, and it picks up after.
  // Only once the server holds the whole conversion: until then the slot is taken anyway, and freeing
  // the booking would stop the server's fetch and cost the parts. -> whether it stopped.
  rollYield() {
    const cur = openNow();
    if (!cur || cur.play || cur.now || !cur.ix?.done) return false;
    close(cur);
    return true;
  }
} satisfies Parts;

function start(): void {
  const LC = core();
  pieces.part = LC.partSize();
  Object.assign(LC, roll);
  setTimeout(sweep, 30000);
  (LC.parts = LC.parts ?? {}).roll = true;
}
// (without local-copy.js there is nothing to be a part of)
if (window.__wpLocalCopyApp) start();
