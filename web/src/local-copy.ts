/* Party copies — watch a party room from a copy downloaded ahead of time instead of streaming it.
 * The room's server keeps the timeline (play, pause, seek, with a position); every viewer's player
 * fetches its own video. So a viewer who downloaded the movie can play it from disk and stay in
 * the room: nothing about the sync changes, only where that one player reads its bytes.
 *
 * How the player is pointed at the file: the room's player (room-player.js) asks copyFor() what it
 * plays of an item; when this browser holds a complete copy of it, that is a blob URL of the copy,
 * and the player plays it as a plain file (no hls.js, no server stream). Movies can also come in
 * pieces (local-copy-roll.js) and play through hls.js from what's here.
 *
 * What gets downloaded is the server's decision for THIS browser: a device profile of what it can
 * decode (fallbackProfile, per canPlayType) with its HLS video target swapped for one
 * progressive mp4. A file the browser plays as is → the original bytes (/Items/{id}/Download,
 * which honours the account's download permission, and resumes with Range). Anything else
 * (2026-10-13: 39 of 43 movies, mkv with AC3/EAC3/DTS/TrueHD) → Jellyfin's own one-file
 * conversion: picture copied, sound to AAC stereo, fragmented mp4, ~80x real time. Through the
 * server's copy cache it resumes from that very file (canResume); straight from Jellyfin it can't,
 * and starts over if interrupted.
 *
 * "Smaller" (the default quality, wp_lc_quality): the same request with a bitrate cap and a width
 * limit, so Jellyfin re-encodes anything well over the cap to 1080p at ~5 Mbps (its VideoToolbox
 * HEVC on the test host, ~7x real time; HDR comes out SDR). Measured 2026-10-18 (VMAF on five films):
 * 96-97 on most, 93-95 on grainy ones, ~4.4 GB for two hours instead of the original's ~19 GB.
 *
 * Copies are kept in 32 MiB parts (each committed when full — a stop or a closed tab loses at
 * most one part) in this browser's private storage (OPFS) or a folder the viewer picks (Chrome/Edge), and
 * played as one Blob stitched from the part Files (no copy into memory; seeks measured the same
 * as one file). Streaming only (nothing downloads, no copy plays) is per user per party room (room.js
 * __wpHost.streamOnly(), kept by the server). Settings (the room's own where room.js says so, else this
 * browser's): where copies go (wp_lc_store), whether to use them (wp_lc_play), quality (wp_lc_quality),
 * episodes kept ahead (wp_lc_ahead; alongside a stream that can spare it, wp_lc_stream_share), what
 * goes once watched (wp_lc_clean for episodes, wp_lc_movie_days for movies).
 * Several tabs share one index file (mergeIndex). On unless the server's config.json says partyCopies
 * false (/admin). Spike + measurements: 2026-10-13. What it is made of is in copies/. */
import { NEXT_TRIES, pauseAuto } from './copies/ahead.ts';
import type { CopyAnswer, LocalCopy } from './copies/app.ts';
import { core } from './copies/core.ts';
import { loadIndex } from './copies/opening.ts';
import { isCopyUrl, movieOf, onChange, open, part, settingsInto } from './copies/page.ts';
import { audioTracks, byIndex, fixOwnSound, realLang } from './copies/plan.ts';
import { getItem, getPlan, movieHow } from './copies/plans.ts';
import { copyGone, copyWhy, soundFits, sourceDiff } from './copies/play.ts';
import { itemName, langKey } from './copies/record.ts';
import { STORAGE_EVERY_MS, storageReport } from './copies/report.ts';
import {
  ROOM_EVERY_MS,
  copyStatus,
  downloadNow,
  nowState,
  prefChanged,
  roomTick,
  setWhole
} from './copies/room-list.ts';
import {
  ahead,
  budget,
  budgetSet,
  pref,
  setPref,
  storeKind,
  streamOnly,
  usedBytes,
  wantWhole
} from './copies/settings.ts';
import { SHARE_EVERY_MS, SHARE_TAG_MS, makeWay, shareCalm, shareJob, shareStop, shareTick } from './copies/share.ts';
import { LC, deletedHere, ready, readyResolve, resolved, room, share, st, triesOf } from './copies/state.ts';
import { copyUrl, folderHandle, hearOthers, markStale, saveIndex, supports } from './copies/store.ts';
import { netEvent } from './copies/transfer.ts';
import { WATCH_TICK_MS, watchTick } from './copies/watched.ts';
import { jobProgress } from './copies/words.ts';
import { host } from './room/host.ts';
import { bufferAhead } from './shared/buffer.ts';
import { readConfig } from './shared/config.ts';
import type { ItemSource } from './shared/jellyfin.ts';

window.__WP_LC_TEST__ = { st: st, share: share };
setTimeout(() => readyResolve(), 4000); // never hold playback up for long
try {
  window.addEventListener('online', netEvent);
  window.addEventListener('offline', netEvent);
} catch {}
// media events don't bubble: capture
document.addEventListener(
  'playing',
  e => {
    const v = movieOf(e);
    // a stream again: the bandwidth goes back to it (a copy plays from disk: keep going), unless
    // the download is one alongside the stream (shareTick decides: a group resume isn't a reason)
    if (v && !isCopyUrl(v.currentSrc || v.src) && !shareJob()) pauseAuto();
  },
  true
);
// room-player.js: a fragment loading now shares the connection with a download (or did moments ago)
window.__wpLcShare = () => !!shareJob() || Date.now() - share.endedAt < SHARE_TAG_MS;
for (const k of ['waiting', 'seeking']) {
  // (media events don't bubble: capture)
  document.addEventListener(
    k,
    e => {
      const v = movieOf(e);
      if (!v || isCopyUrl(v.currentSrc || v.src)) return;
      if (k === 'seeking' && bufferAhead(v.buffered, v.currentTime) > 0) return; // inside the bank: nothing to load
      shareCalm();
      shareStop(k === 'waiting' ? 'stall' : 'seek');
    },
    true
  );
}

window.__wpLocalCopyApp = Object.assign(LC, core);

const api: LocalCopy = {
  enabled: () => !!st.enabled,
  open: open,
  settingsInto: settingsInto,
  onChange: onChange,
  isCopyUrl: isCopyUrl, // stall-telemetry.js: a copy, not hls.js's MediaSource
  ahead: ahead,
  streamOnly: streamOnly,
  prefChanged: prefChanged, // room.js: this user's choice for the room came in
  // the party room (room.js): its Up next list ([{Id, Name, Type, SeriesName}], first = next),
  // a copy's state, and what its player plays (copyFor)
  job() {
    const j = st.job;
    if (!j) return null;
    const it = st.items[j.itemId],
      p = jobProgress(j);
    return {
      itemId: j.itemId,
      name: (it ? itemName(it) : j.rec?.name) || '',
      pct: p.pct,
      text: p.text,
      share: !!j.share,
      mode: j.share ? share.mode : null
    };
  },
  makeWay: makeWay,
  setRoomList(items) {
    const list = Array.isArray(items) ? items.filter(x => x?.Id) : [];
    const sig = list.map(x => x.Id).join(),
      was = room.list.map(x => x.Id).join();
    room.list = list;
    if (sig !== was) share.retryAt = 0; // a new list: worth a look now, whatever the last one said
  },
  status: copyStatus,
  movieHow: movieHow,
  whole: wantWhole,
  setWhole: setWhole,
  nowState: nowState,
  downloadNow: downloadNow,
  roll: (itemId, o) =>
    ready
      .then(() => part('roll'))
      .then(
        () => LC.rollOpen?.(itemId, { play: true, pos: o?.pos }) ?? null,
        () => {
          LC.rollWhy = 'error';
          return null;
        }
      ),
  rollWhy: () => LC.rollWhy || '',
  // (its plan's: the same getPlan it opens with)
  rollSound: itemId =>
    ready
      .then(() => getPlan(itemId))
      .then(
        plan => (plan.how !== 'refuse' && plan.audio ? plan.audio.index : null),
        () => null
      ),
  rollStatus: itemId => LC.rollStatus?.(itemId) ?? null,
  rollBusy: () => !!LC.rollBusy?.(),
  budget: budget,
  budgetSet: budgetSet,
  usedBytes: usedBytes,
  // early: asked while the item before it plays (room-player.js aheadLook): it isn't on screen yet, and
  // nothing is put together for it
  copyFor(itemId, ms, audio, early) {
    const id = String(itemId || '').toLowerCase();
    return ready
      .then(() => {
        // all of it here in pieces, wanted whole: a whole copy before it plays (local-copy-roll.js settle)
        const size = st.idx?.rolls[id]?.size ?? 0;
        if (early || !(size > 0) || !wantWhole(id)) return resolved();
        return part('roll')
          .then(() => LC.rollSettle?.(id))
          .then(null, () => {});
      })
      .then(() => copyOf(id, ms, audio, !!early));
  },
  // the room's player: this copy won't decode. It goes as an outdated one does
  copyBad(itemId) {
    const rec = st.idx?.copies[String(itemId || '').toLowerCase()];
    if (rec) markStale(rec);
  },
  // a sound picked in the room's player: the show's from now on, so its next copies carry it. show:
  // the series, or the movie
  soundPick(show, ms, index) {
    const lang = byIndex(audioTracks(ms), index)?.lang;
    if (realLang(lang)) setPref(langKey({ Id: show }), lang);
  },
  // a queued item, as Jellyfin knows it (the room's queue has only ids)
  getItem: itemId => getItem(String(itemId || '').toLowerCase())
};
window.__wpLocalCopy = api;

// a whole copy of the item, or why there's none to play
function copyOf(id: string, ms: ItemSource, audio: number | null | undefined, early: boolean): Promise<CopyAnswer> {
  const rec = st.idx?.copies[id],
    pct = copyStatus(id).pct;
  const no = (why: string): CopyAnswer => ({ url: null, why: why, pct: pct });
  const why = copyWhy({
    enabled: st.enabled,
    idx: !!st.idx,
    streamOnly: streamOnly(),
    playOff: pref('wp_lc_play', 'copy') === 'stream',
    rec: rec,
    downloading: st.job?.itemId === id,
    deleted: deletedHere(id),
    gaveUp: triesOf(id) >= NEXT_TRIES,
    listed: room.list.some(x => String(x.Id).toLowerCase() === id)
  });
  if (why || !rec) return resolved(no(why));
  const diff = sourceDiff(rec, ms);
  if (diff === 'size') markStale(rec);
  if (diff) return resolved(no('source-changed'));
  if (fixOwnSound(rec, ms)) void saveIndex();
  if (!soundFits(rec, ms, audio)) return resolved(no('other-audio'));
  return copyUrl(rec).then(
    url => {
      if (!early) {
        st.playing = id;
        st.playingAt = Date.now(); // watchTick: watched -> cleaned up
      }
      return { url: url, why: '', pct: pct, sound: rec.audio ? rec.audio.index : null }; // (the room's menu shows it)
    },
    (e: unknown) => {
      if (copyGone(e)) markStale(rec);
      return no('unreadable');
    }
  );
}

// What starts by itself, in one place (review S9): a copy kept when it's watched (watchTick), the
// party room's list downloaded ahead (roomTick), and downloads alongside the stream (shareTick). Each
// keeps its own period and its own gate -- the early returns at the top of
// its tick decide whether it may start anything now; the driver runs whichever are due. A source
// that throws doesn't stop the others; its error is thrown on (the console still shows it).
const DRIVE_MS = 500;
interface Source {
  every: number;
  tick: () => void;
  at: number;
}
function drive(sources: Source[]): void {
  const now = Date.now();
  for (const s of sources) {
    if (now - s.at < s.every) continue;
    s.at = now;
    try {
      s.tick();
    } catch (e) {
      setTimeout(() => {
        throw e;
      }, 0);
    }
  }
}

function start(): void {
  void host()
    .config()
    .then(
      c => {
        st.enabled = !!readConfig(c)?.partyCopies && supports('browser');
      },
      () => {
        st.enabled = false;
      }
    )
    .then(() => {
      if (!st.enabled) {
        readyResolve();
        void storageReport('start');
        return;
      }
      void ready.then(() => storageReport('start')); // (the index is read: what the copies hold)
      setInterval(() => void storageReport('used'), STORAGE_EVERY_MS);
      if (storeKind() === 'folder')
        folderHandle().then(
          h => {
            if (h) st.folderName = h.name;
          },
          () => {}
        );
      loadIndex(false).then(readyResolve, readyResolve);
      const at = Date.now(),
        sources: Source[] = [
          { every: WATCH_TICK_MS, tick: watchTick, at: at },
          { every: ROOM_EVERY_MS, tick: roomTick, at: at }, // the room's shows
          { every: SHARE_EVERY_MS, tick: shareTick, at: at } // and alongside the room's stream, when on
        ];
      setInterval(() => drive(sources), DRIVE_MS);
      hearOthers();
    });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
