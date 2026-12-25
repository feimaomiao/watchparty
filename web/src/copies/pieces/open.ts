import { dict } from '../../shared/dict.ts';
import { codeOf } from '../../shared/errors.ts';
import type { RollAs, RollInfo, RollSession } from '../app.ts';
import { brings } from '../feed.ts';
import { emit, toast } from '../page.ts';
import { getItem, getPlan } from '../plans.ts';
import { itemName, rollBytes } from '../record.ts';
import { ROLL_FRONT_S, ROLL_FRONT_WAIT_MS, rollWhyOf } from '../roll-plan.ts';
import type { RollRecord } from '../index-file.ts';
import { budget, playCopies, streamOnly } from '../settings.ts';
import { bookSlot, releaseSlot } from '../slot.ts';
import { err, st } from '../state.ts';
import { rollDir, root, saveIndex } from '../store.ts';
import { explain } from '../words.ts';
import { close, handOver } from './end.ts';
import { at, loop, plan, refreshIx } from './fetch.ts';
import { loaders } from './read.ts';
import { FAKE_URL, isLive, isPlaced, openNow, pieces, rolls } from './state.ts';
import type { Placed, Session } from './state.ts';

// Open itemId (a movie) in pieces, for the player (o.play) or to fill its window ahead (o.pos: where
// it starts). -> the session, or null: not a movie, copies off here, Jellyfin plays the file as is (no
// conversion to cut), the server's slot busy, or its cache full (then nothing can come in pieces).
export function open(itemId: string, o: RollAs = {}): Promise<RollSession | null> {
  const id = String(itemId || '').toLowerCase();
  if (o.play) pieces.why = ''; // (only the player's: a fill ahead has no play row)
  function none(why: string): Promise<null> {
    if (o.play) pieces.why = why;
    return Promise.resolve(null);
  }
  const off = !st.enabled
    ? 'off'
    : !st.idx
      ? 'not-ready'
      : streamOnly()
        ? 'streaming-only'
        : !playCopies()
          ? 'play-off'
          : '';
  if (off) return none(off);
  const given = (s: Session): Promise<RollSession | null> =>
    inTime(s, o).then(x => {
      if (!x && o.play && !pieces.why) pieces.why = 'error';
      return x ? sessionApi(x) : null;
    });
  const cur = openNow();
  if (cur?.itemId === id) {
    if (o.play) cur.play = true;
    if (o.now) cur.now = true;
    if (o.pos != null) at(cur, o.pos, true);
    return given(cur);
  }
  if (cur && !cur.play) close(cur); // (filling another movie ahead: this one comes first)
  if (openNow()) return none('roll-busy');
  const s: Session = {
    itemId: id,
    play: !!o.play,
    now: !!o.now,
    pos: o.pos || 0,
    closed: false,
    files: new Map(),
    fetch: null,
    bursting: false,
    job: { itemId: id, auto: !o.play && !o.now },
    ix: null,
    samples: [],
    speed: 0
  };
  pieces.cur = s;
  s.ready = begin(s).then(null, (e: unknown) => {
    const code = codeOf(e);
    if (s.play && !s.late) pieces.why = rollWhyOf(code);
    s.error = e;
    // not converted far enough yet: the player streams, but the conversion goes on (the booking kept),
    // so the movie's download picks it up from the server instead of Jellyfin starting over (2026-11-25)
    if (!s.closed) close(s, code, code === 'front');
    if (s.play && code && !/^(notmovie|asis|nocache|front|stopped)$/.test(String(code)))
      toast("Your copy of this movie can't come in pieces: " + explain(e));
    return null;
  });
  return given(s);
}
// each step of an open; null: closed meanwhile, or the index didn't come
function begin(s: Session): Promise<Session | null> {
  const id = s.itemId;
  return getItem(id)
    .then(item => {
      if (s.closed) return null;
      if (item.Type !== 'Movie') throw err('notmovie');
      s.item = item;
      return getPlan(id);
    })
    .then(plan => {
      if (!plan || s.closed) return null;
      if (plan.how !== 'convert') throw err('asis');
      s.plan = plan;
      handOver(id);
      return bookSlot(s.job, plan).then(() => {
        // closed while the booking was asked for (the player displaced this fill): free what came back
        if (s.closed) {
          releaseSlot(s.job, 'stopped');
          return null;
        }
        if (!s.job.file) throw err('nocache');
        return root(false);
      });
    })
    .then(top => {
      if (!top || s.closed) return null;
      s.root = top;
      return lockRoll(s).then(() => top);
    })
    .then(top => {
      if (!top || s.closed) return null;
      const rec = recordOf(s, top);
      if (!rec) return null;
      s.rec = rec;
      return top.getDirectoryHandle(rec.dir, { create: !!s.owner });
    })
    .then(dir => {
      if (!dir || s.closed) return null;
      s.dir = dir;
      if (!isPlaced(s)) return null;
      const placed = s;
      return refreshIx(placed).then(() => (s.play ? frontWait(placed, Date.now()) : null));
    })
    .then(() => {
      if (s.closed) return null;
      if (!isLive(s)) {
        close(s, 'noindex');
        return null;
      } // (the index didn't come: not left open, holding every other movie off as "busy")
      const live = s;
      if (s.play && behind(s)) throw err('front'); // nowhere near converted yet: it streams
      void saveIndex();
      emit();
      s.tick = setInterval(() => loop(live), 1000);
      s.ixT = setInterval(() => {
        if (!live.ix.done) refreshIx(live).then(null, () => {});
      }, 5000);
      loop(s);
      return s;
    });
}
// its record: the one there is, unless its bytes are another fetch's of the conversion
function recordOf(s: Session, top: FileSystemDirectoryHandle): RollRecord | null {
  const { item, plan: p } = s,
    id = s.itemId;
  if (!item || !p) return null;
  const ver = s.job.ver;
  let prev: RollRecord | null = rolls()[id] ?? null;
  if (s.owner && prev && prev.ver !== ver) {
    top.removeEntry(prev.dir, { recursive: true }).catch(() => {});
    prev = null;
  }
  // (another tab holding it keeps the record: this one only reads the parts, as that tab saves them)
  const rec: RollRecord = prev ?? {
    itemId: id,
    name: itemName(item),
    ver: ver,
    dir: rollDir(item),
    parts: dict(),
    init: 0,
    runTicks: item.RunTimeTicks || 0,
    added: Date.now(),
    cap: p.cap ? p.cap.bps : 0,
    level: p.quality === 'small' ? p.bps : 0 // (settings.ts smallBps: what the movie keeps)
  };
  if (s.owner) {
    rec.used = Date.now();
    rec.copy = {
      msId: p.msId,
      cap: p.cap ? p.cap.bps : 0,
      container: p.container,
      audio: p.audio || null,
      estimate: p.estimate || null,
      sourceSize: p.sourceSize || null
    };
    rolls()[id] = rec;
    void saveIndex(); // (before its folder: another tab's start-up sweep spares only listed ones)
  }
  return rec;
}
// The player's open, in time. Every step of it is a fetch or the disk, and none has a timeout of
// its own: one that went quiet would leave the room's player on "Loading…", and this movie's
// session open for good (nothing else could come in pieces after it). Past ROLL_OPEN_MS it's
// closed and the movie streams; a fill ahead (not o.play) holds nobody up and just waits.
const ROLL_OPEN_MS = 30000;
function inTime(s: Session, o: RollAs): Promise<Session | null> {
  const ready = s.ready ?? Promise.resolve(null);
  if (!o.play) return ready;
  return new Promise(res => {
    const t = setTimeout(() => {
      s.late = true;
      pieces.why = 'slow';
      close(s, 'slow', true);
      res(null);
    }, ROLL_OPEN_MS);
    void ready.then(x => {
      clearTimeout(t);
      res(x);
    });
  });
}
// The room starts past what the server has converted (a movie resumed mid-way, its conversion just
// started): wait a little for the conversion to get there -- as is, it runs ~80x real time.
function behind(s: Session): boolean {
  const ix = s.ix;
  return !ix?.init || !ix.frags.length || (!ix.done && s.pos > ix.frontS - ROLL_FRONT_S);
}
function frontWait(s: Placed, t0: number): Promise<void> {
  if (s.closed || !s.ix || !behind(s) || Date.now() - t0 > ROLL_FRONT_WAIT_MS) return Promise.resolve();
  return new Promise<void>(r => {
    setTimeout(r, 1000);
  })
    .then(() => refreshIx(s))
    .then(() => frontWait(s, t0));
}
// One tab fetches and deletes a movie's parts (a lock per movie, held as long as it's open); another
// tab playing it too reads the parts that one keeps, and fetches nothing.
function lockRoll(s: Session): Promise<void> {
  if (!navigator.locks?.request) {
    s.owner = true;
    return Promise.resolve();
  }
  return new Promise(got => {
    void navigator.locks.request('wp-lc-roll:' + s.itemId, { ifAvailable: true }, lock => {
      if (s.closed) {
        got();
        return null;
      } // (closed meanwhile: not held for the tab's life)
      s.owner = !!lock;
      got();
      return lock
        ? new Promise<void>(r => {
            s.unlock = r;
          })
        : null;
    });
  });
}

// what the room reports and shows
export function info(s: Session): RollInfo {
  const p = s.last ?? (isLive(s) ? plan(s) : null);
  return {
    item: s.itemId,
    aheadS: p ? Math.round(p.aheadS) : 0,
    link: Math.round(brings.now),
    held: s.rec ? rollBytes(s.rec) : 0,
    budget: budget(),
    frontS: s.ix ? s.ix.frontS : 0,
    done: !!s.ix?.done,
    fetching: !!s.fetch && s.fetch.i >= 0,
    speed: s.fetch ? Math.round(s.speed) : 0,
    owner: !!s.owner,
    last: s.lastPart ?? null,
    win: p
      ? { at: p.at, from: p.from, to: p.to, want: p.want.slice(0, 4), missing: p.missing, bursting: s.bursting }
      : null
  };
}
function sessionApi(s: Session): RollSession {
  return (s.api ??= {
    itemId: s.itemId,
    loaders: () => loaders(s),
    url: FAKE_URL,
    at: (t, seek) => at(s, t, seek),
    info: () => info(s),
    sound: () => (s.plan?.audio ? s.plan.audio.index : null),
    done: () => !!s.ix?.done,
    front: () => (s.ix ? s.ix.frontS : 0),
    frontLead: ROLL_FRONT_S,
    close: () => close(s),
    // the server goes on converting it for the others
    toStream: () => close(s, 'stream', true)
  });
}
