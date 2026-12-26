import { NEXT_TRIES, pauseAuto } from './copies/ahead.ts';
import type { CopyAnswer, LocalCopy } from './copies/app.ts';
import { brings, callOn } from './copies/feed.ts';
import { loadIndex } from './copies/opening.ts';
import { isCopyUrl, movieOf, onChange, throwLater } from './copies/page.ts';
import { settled, standAside } from './copies/pieces/end.ts';
import { status as rollStatus, sweepSoon } from './copies/pieces/fill.ts';
import { open as openPieces } from './copies/pieces/open.ts';
import { fetching, pieces } from './copies/pieces/state.ts';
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
  quality,
  setPref,
  storeKind,
  streamOnly,
  usedBytes,
  wantWhole
} from './copies/settings.ts';
import { SHARE_EVERY_MS, SHARE_TAG_MS, makeWay, shareCalm, shareJob, shareStop, shareTick } from './copies/share.ts';
import { deletedHere, ready, readyResolve, resolved, room, share, st, triesOf } from './copies/state.ts';
import { copyUrl, folderHandle, hearOthers, markStale, rollDir, saveIndex, supports } from './copies/store.ts';
import { netEvent } from './copies/transfer.ts';
import { WATCH_TICK_MS, giveBack, watchTick } from './copies/watched.ts';
import { engine } from './copies/window/engine.ts';
import { open, settingsInto } from './copies/window/mount.tsx';
import { jobProgress } from './copies/words.ts';
import { host } from './room/host.ts';
import { bufferAhead } from './shared/buffer.ts';
import { readConfig } from './shared/config.ts';
import type { ItemSource } from './shared/jellyfin.ts';

const api: LocalCopy = {
  enabled: () => !!st.enabled,
  open: open,
  settingsInto: settingsInto,
  onChange: onChange,
  isCopyUrl: isCopyUrl,
  ahead: ahead,
  streamOnly: streamOnly,
  prefChanged: prefChanged,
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
    if (sig !== was) share.retryAt = 0;
  },
  status: copyStatus,
  movieHow: movieHow,
  whole: wantWhole,
  setWhole: setWhole,
  nowState: nowState,
  downloadNow: downloadNow,
  roll: (itemId, o) =>
    ready.then(() => {
      sweepSoon();
      return openPieces(itemId, { play: true, pos: o?.pos });
    }),
  rollWhy: () => pieces.why,
  rollSound: itemId =>
    ready
      .then(() => getPlan(itemId))
      .then(
        plan => (plan.how !== 'refuse' && plan.audio ? plan.audio.index : null),
        () => null
      ),
  rollStatus: rollStatus,
  rollBusy: fetching,
  budget: budget,
  budgetSet: budgetSet,
  usedBytes: usedBytes,
  copyFor(itemId, ms, audio, early) {
    const id = String(itemId || '').toLowerCase();
    return ready
      .then(() => {
        const size = st.idx?.rolls[id]?.size ?? 0;
        if (early || !(size > 0) || !wantWhole(id)) return resolved();
        sweepSoon();
        return settled(id);
      })
      .then(null, () => {})
      .then(() => copyOf(id, ms, audio, !!early));
  },
  copyBad(itemId) {
    const rec = st.idx?.copies[String(itemId || '').toLowerCase()];
    if (rec) markStale(rec);
  },
  soundPick(show, ms, index) {
    const lang = byIndex(audioTracks(ms), index)?.lang;
    if (realLang(lang)) setPref(langKey({ Id: show }), lang);
  },
  getItem: itemId => getItem(String(itemId || '').toLowerCase())
};

function copyOf(id: string, ms: ItemSource, audio: number | null | undefined, early: boolean): Promise<CopyAnswer> {
  if (!early) giveBack(id);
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
        st.playingAt = Date.now();
      }
      return { url: url, why: '', pct: pct, sound: rec.audio ? rec.audio.index : null };
    },
    (e: unknown) => {
      if (copyGone(e)) markStale(rec);
      return no('unreadable');
    }
  );
}

const DRIVE_MS = 500,
  READY_AT_LATEST_MS = 4000;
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
      throwLater(e);
    }
  }
}

function listen(): void {
  try {
    window.addEventListener('online', netEvent);
    window.addEventListener('offline', netEvent);
  } catch {}
  // media events don't bubble: capture
  document.addEventListener(
    'playing',
    e => {
      const v = movieOf(e);
      if (v && !isCopyUrl(v.currentSrc || v.src) && !shareJob()) pauseAuto();
    },
    true
  );
  for (const k of ['waiting', 'seeking']) {
    // (media events don't bubble: capture)
    document.addEventListener(
      k,
      e => {
        const v = movieOf(e);
        if (!v || isCopyUrl(v.currentSrc || v.src)) return;
        if (k === 'seeking' && bufferAhead(v.buffered, v.currentTime) > 0) return;
        shareCalm();
        shareStop(k === 'waiting' ? 'stall' : 'seek');
      },
      true
    );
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
      void ready.then(() => storageReport('start'));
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
          { every: ROOM_EVERY_MS, tick: roomTick, at: at },
          { every: SHARE_EVERY_MS, tick: shareTick, at: at }
        ];
      setInterval(() => drive(sources), DRIVE_MS);
      hearOthers();
    });
}
const forTests = {
  ...engine,
  brings,
  callOn,
  getPlan,
  openPieces,
  pieces,
  quality,
  rollDir,
  standAside,
  storageReport
};
window.__WP_LC_TEST__ = forTests;
setTimeout(() => readyResolve(), READY_AT_LATEST_MS);
listen();
window.__wpLcShare = () => !!shareJob() || Date.now() - share.endedAt < SHARE_TAG_MS;
window.__wpLocalCopy = api;
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();

declare global {
  interface Window {
    __WP_LC_TEST__?: typeof forTests;
  }
}
