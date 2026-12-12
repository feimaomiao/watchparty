/* Party copies: movies in pieces (spec `git show 9272cfa:docs/superpowers/specs/2026-11-02-watchparty-movie-chunks-design.md`).
 * A part of local-copy.js (its header says what party copies are), which loads it beside itself the
 * first time a party room plays or lists a movie; they share window.__wpLocalCopyApp (LC). ES5 only.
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
(function () {
  'use strict';

  var ROLL_BACK_S = 120; // kept behind the room: a rewind or a late joiner needn't fetch
  var ROLL_URGENT_S = 120; // less than this here, ahead of the room: fetched at full speed
  var ROLL_LOW = 0.25; // a full window refills once this share of it is missing
  // what the server has converted must be this far past the room, or the player streams instead
  // (playing at its edge, hls.js would wait at the end of what it's told, and the room take it for
  // the movie's end); at the start, it waits this long for the conversion to get there (as is ~80x
  // real time, Smaller ~7x)
  var ROLL_FRONT_S = 30,
    ROLL_FRONT_WAIT_MS = 15000;
  // the slowest a burst is paced to in a call: with the movie well ahead here it can trickle (whole
  // downloads ahead keep their 250 kB/s floor: they have no lead to live on)
  var ROLL_PACE_FLOOR = 65536;

  // ---- pure helpers (node-tested in test-localcopy-roll-logic.js) ----

  // Jellyfin's fragments carry an absolute base-data-offset in each tfhd, which Chrome's MSE refuses
  // ("TFHD base-data-offset not allowed by MSE"). Patched in place, the same length: the field goes,
  // default-base-is-moof comes, an 8-byte free box after the tfhd keeps every size; each trun's data
  // offset moves by (base - the moof's own file offset), 0 for Jellyfin's. buf: an ArrayBuffer whose
  // byte 0 is at file offset off. -> trafs patched.
  function mseFix(buf, off) {
    var u = new Uint8Array(buf),
      dv = new DataView(buf),
      n = 0;
    function each(s, e, fn) {
      while (s + 8 <= e) {
        var sz = dv.getUint32(s);
        if (sz < 8 || s + sz > e) return;
        fn(String.fromCharCode(u[s + 4], u[s + 5], u[s + 6], u[s + 7]), s, sz);
        s += sz;
      }
    }
    each(0, u.length, function (t, ms, msz) {
      if (t !== 'moof') return;
      each(ms + 8, ms + msz, function (t2, ts, tsz) {
        if (t2 !== 'traf') return;
        var tf = -1,
          runs = [];
        each(ts + 8, ts + tsz, function (t3, s3) {
          if (t3 === 'tfhd') tf = s3;
          else if (t3 === 'trun') runs.push(s3);
        });
        if (tf < 0) return;
        var vf = dv.getUint32(tf + 8),
          flags = vf & 0xffffff;
        if (!(flags & 1)) return;
        var sz = dv.getUint32(tf),
          base = dv.getUint32(tf + 16) * 4294967296 + dv.getUint32(tf + 20),
          delta = base - (off + ms);
        u.copyWithin(tf + 16, tf + 24, tf + sz);
        dv.setUint32(tf, sz - 8);
        dv.setUint32(tf + 8, (vf >>> 24) * 16777216 + ((flags & ~1) | 0x020000));
        dv.setUint32(tf + sz - 8, 8);
        u[tf + sz - 4] = 102;
        u[tf + sz - 3] = 114;
        u[tf + sz - 2] = 101;
        u[tf + sz - 1] = 101; // 'free'
        runs.forEach(function (p) {
          if (dv.getUint32(p + 8) & 1) dv.setInt32(p + 16, dv.getInt32(p + 16) + delta);
        });
        n++;
      });
    });
    return n;
  }

  // the fragment playing at t s: the last one starting at or before it (-1: none yet)
  function fragAt(frags, t) {
    var lo = 0,
      hi = frags.length - 1,
      k = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (frags[mid][2] <= t + 0.001) {
        k = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return k;
  }

  // The hls.js playlist of a copy's index ({init, frags [[offset, length, start, length s]], done}):
  // one byte range per fragment of `url` (never fetched: the loaders read the ranges). Not done yet:
  // EVENT, which hls.js reloads and which only grows; done: VOD (ENDLIST).
  function playlist(ix, url) {
    var max = 1,
      out;
    ix.frags.forEach(function (f) {
      if (f[3] > max) max = f[3];
    });
    out = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:' + Math.ceil(max),
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:' + (ix.done ? 'VOD' : 'EVENT'),
      '#EXT-X-INDEPENDENT-SEGMENTS',
      '#EXT-X-MAP:URI="' + url + '",BYTERANGE="' + ix.init + '@0"'
    ];
    ix.frags.forEach(function (f) {
      out.push('#EXTINF:' + f[3].toFixed(3) + ',', '#EXT-X-BYTERANGE:' + f[1] + '@' + f[0], url);
    });
    if (ix.done) out.push('#EXT-X-ENDLIST');
    return out.join('\n') + '\n';
  }

  // whether part i is here whole: held[i] bytes from i*part on, the part's full size or up to the end
  function partFull(held, i, part, size) {
    var n = held[i];
    return !!n && (n >= part || (size > 0 && i * part + n >= size));
  }
  // whether all of it is here (rec: a rolls record; size: the whole conversion's, once the server has it)
  function allHere(rec, part) {
    var n = rec && rec.size > 0 ? Math.ceil(rec.size / part) : 0;
    for (var i = 0; i < n; i++) if (!partFull(rec.parts || {}, i, part, rec.size)) return false;
    return n > 0;
  }
  // the whole copy's record (idx.copies) a movie in pieces becomes, all of it here: rec.copy is what its
  // plan said, its parts stay where they are, under their own names (pre)
  function wholeRec(rec, part, now) {
    var parts = [],
      n = Math.ceil(rec.size / part),
      out = {};
    for (var i = 0; i < n; i++) parts.push(rec.parts[i]);
    Object.keys(rec.copy || {}).forEach(function (k) {
      out[k] = rec.copy[k];
    });
    out.itemId = rec.itemId;
    out.name = rec.name;
    out.kind = 'convert';
    out.ver = rec.ver;
    out.dir = rec.dir;
    out.pre = 'p';
    out.parts = parts;
    out.bytes = rec.size;
    out.expected = null;
    out.runTicks = rec.runTicks || 0;
    out.dl = null;
    out.type = 'Movie';
    out.added = rec.added || now;
    out.done = now;
    out.complete = true;
    return out;
  }
  // whether bytes [a, b) are all here
  function rangeHere(held, a, b, part) {
    for (var i = Math.floor(a / part); i * part < b; i++) {
      var n = held[i];
      if (!n || i * part + n < Math.min(b, (i + 1) * part)) return false;
    }
    return true;
  }

  // What a rolling copy should hold now. o: {pos (s, where the room is), ix {init, frags, end (bytes
  // there are, while fetching), size, done}, held {i: bytes}, part, budget (bytes this movie may
  // hold), backS, whole (all of it, while it fits the budget: estimate until the size is known)}. The window: from the part ROLL_BACK_S behind the room to as many parts as the
  // budget allows (at least 2 ahead), only parts the server has whole (or the last, once done).
  // -> {at: the room's part, from, to, want: [parts to fetch, nearest first], drop: [parts held
  //     outside it], missing (parts of [at, to] not here, fetchable or not), aheadS (s here,
  //     unbroken, from pos), frontS (s the server has converted, Infinity once done), whole (it's after
  //     all of it: nothing dropped, the parts behind the room fetched last), need (bytes of all of it)}
  function rollPlan(o) {
    var P = o.part,
      ix = o.ix,
      frags = ix.frags || [],
      k = fragAt(frags, o.pos);
    var kb = fragAt(frags, Math.max(0, o.pos - o.backS));
    var at = Math.floor((k >= 0 ? frags[k][0] : 0) / P),
      back = Math.floor((kb >= 0 ? frags[kb][0] : 0) / P);
    var room = Math.max(3, Math.floor(o.budget / P));
    var from = Math.max(back, at - (room - 3)),
      to = from + room - 1;
    var total = ix.done && ix.size > 0 ? Math.ceil(ix.size / P) - 1 : Infinity;
    to = Math.min(to, total);
    var fetchable = ix.done ? total : Math.floor((ix.end || 0) / P) - 1;
    var need = ix.done ? ix.size : Math.max(o.estimate || 0, ix.end || 0),
      whole = !!o.whole && need <= o.budget;
    if (whole) {
      from = 0;
      to = fetchable;
    }
    var want = [],
      missing = 0,
      drop = [],
      i;
    for (i = at; i <= to; i++) {
      if (partFull(o.held, i, P, ix.done ? ix.size : 0)) continue;
      missing++;
      if (i <= fetchable) want.push(i);
    }
    for (i = 0; whole && i < at && i <= to; i++)
      if (!partFull(o.held, i, P, ix.done ? ix.size : 0)) {
        missing++;
        want.push(i);
      }
    if (!whole)
      Object.keys(o.held).forEach(function (s) {
        var j = +s;
        if (j < from || j > to) drop.push(j);
      });
    drop.sort(function (a, b) {
      return a - b;
    });
    var aheadS = 0;
    if (k >= 0) {
      for (i = k; i < frags.length; i++) {
        var f = frags[i];
        if (!rangeHere(o.held, f[0], f[0] + f[1], P)) break;
        aheadS = f[2] + f[3] - o.pos;
      }
    }
    var last = frags.length ? frags[frags.length - 1] : null;
    return {
      at: at,
      from: from,
      to: to,
      want: want,
      drop: drop,
      missing: missing,
      aheadS: Math.max(0, aheadS),
      whole: whole,
      need: need,
      frontS: ix.done ? Infinity : last ? last[2] + last[3] : 0
    };
  }
  // whether to fetch now: a burst under way goes on while anything is wanted; otherwise one starts
  // when the room's part or the next is missing, or a quarter (ROLL_LOW) of the window is
  function rollGo(plan, bursting, low) {
    if (!plan.want.length) return false;
    if (bursting || plan.whole) return true;
    if (plan.want[0] <= plan.at + 1) return true;
    return plan.missing >= Math.max(1, Math.ceil((plan.to - plan.at + 1) * (low == null ? ROLL_LOW : low)));
  }
  // bytes/s a burst is held to (0: not paced): in a call, unless the movie is nearly out of what's here
  function rollPace(aheadS, inCall, rate, urgentS) {
    return inCall && aheadS >= (urgentS == null ? ROLL_URGENT_S : urgentS) ? rate : 0;
  }
  // bytes the other copies here hold, and this movie's share of the budget (at least 3 parts)
  function rollBudget(budget, others, part) {
    return Math.max(3 * part, budget - others);
  }
  // What the link brings, bytes/s, from each part as it came: one at full speed says so; a paced one
  // only when it came slower than its pace (the link, not the pace, held it: a bad spell) -- one at its
  // pace says nothing. Down at once (a bad spell: the call needs the room now), up halfway.
  function rollLink(prev, rate, paced, lim) {
    if (!(rate > 0) || (paced && !(rate < lim * 0.8))) return prev || 0;
    return prev > 0 && rate > prev ? (prev + rate) / 2 : rate;
  }
  // the pace in a call: a share of what the link brings (o: {share, floor, max}); fallback while unknown
  function rollRate(link, fallback, o) {
    return link > 0 ? Math.max(o.floor, Math.min(o.max, link * o.share)) : fallback;
  }
  // why open() gave the player no session: the `reason` of the room's play row, from what stopped it
  var ROLL_WHY = {
    asis: 'as-is',
    slot: 'slot-busy',
    slotdown: 'slot-error',
    nocache: 'no-cache',
    front: 'not-converted'
  };
  function rollWhyOf(code) {
    return Object.prototype.hasOwnProperty.call(ROLL_WHY, code) ? ROLL_WHY[code] : 'error';
  }

  // A range of the server's conversion, whole, for the player: the bytes or a failure, never neither.
  // hls.js's own loaders time out, and its retries follow from that; these stand in for them, and a
  // fetch has no timeout of its own -- one that went quiet (a connection dead on a link that roamed or
  // slept) left the player stalled and the room waiting for it, with no end (2026-11-10 review). No
  // answer, or no more of the body, for quietMs: stopped, as code 'timeout'. signal: the player's own
  // stop. What's asked for is in the index, so the server has it: it never waits for the conversion.
  var READ_QUIET_MS = 15000;
  function coded(code) {
    var e = new Error(code);
    e.code = code;
    return e;
  }
  function quietRead(url, signal, quietMs, fetchFn) {
    var ctrl = new AbortController(),
      late = false,
      t = null;
    function arm() {
      clearTimeout(t);
      t = setTimeout(function () {
        late = true;
        ctrl.abort();
      }, quietMs || READ_QUIET_MS);
    }
    function stop() {
      ctrl.abort();
    }
    function over() {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', stop);
    }
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', stop);
    }
    arm();
    return (fetchFn || fetch)(url, { signal: ctrl.signal, cache: 'no-store' })
      .then(function (r) {
        if (r.status === 409 || r.status === 403 || r.status === 404) throw coded('gone');
        if (r.status !== 206) throw coded('http' + r.status);
        arm();
        if (!r.body || !r.body.getReader) return r.arrayBuffer(); // (nothing to watch: the one wait is for all of it)
        var reader = r.body.getReader(),
          chunks = [],
          n = 0;
        function step() {
          return reader.read().then(function (x) {
            if (x.done) return null;
            arm();
            chunks.push(x.value);
            n += x.value.length;
            return step();
          });
        }
        return step().then(function () {
          var out = new Uint8Array(n),
            at = 0;
          chunks.forEach(function (c) {
            out.set(c, at);
            at += c.length;
          });
          return out.buffer;
        });
      })
      .then(
        function (b) {
          over();
          return b;
        },
        function (e) {
          over();
          throw late ? coded('timeout') : e;
        }
      );
  }

  var helpers = {
    mseFix: mseFix,
    fragAt: fragAt,
    playlist: playlist,
    partFull: partFull,
    allHere: allHere,
    wholeRec: wholeRec,
    rangeHere: rangeHere,
    rollWhyOf: rollWhyOf,
    quietRead: quietRead,
    READ_QUIET_MS: READ_QUIET_MS,
    rollPlan: rollPlan,
    rollGo: rollGo,
    rollPace: rollPace,
    rollBudget: rollBudget,
    rollLink: rollLink,
    rollRate: rollRate,
    ROLL_BACK_S: ROLL_BACK_S,
    ROLL_URGENT_S: ROLL_URGENT_S,
    ROLL_FRONT_S: ROLL_FRONT_S
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = helpers;
  }
  if (typeof window === 'undefined' || !window.__wpLocalCopyApp) return;

  // ---- browser half ----
  var LC = window.__wpLocalCopyApp;
  var BASE = LC.BASE,
    bookSlot = LC.bookSlot,
    callOn = LC.callOn,
    emit = LC.emit,
    err = LC.err,
    explain = LC.explain,
    fmtBytes = LC.fmtBytes,
    getItem = LC.getItem,
    getPlan = LC.getPlan,
    itemName = LC.itemName,
    paceRate = LC.paceRate,
    playCopies = LC.playCopies,
    releaseSlot = LC.releaseSlot,
    resolved = LC.resolved,
    root = LC.root,
    rollDir = LC.rollDir,
    saveIndex = LC.saveIndex,
    st = LC.st,
    streamOnly = LC.streamOnly,
    toast = LC.toast,
    usedBytes = LC.usedBytes;
  var PART = LC.partSize(),
    FAKE_URL = 'https://wp-copy.invalid/movie.mp4';
  var cur = null; // the movie held in pieces now (one at a time): see open()

  function rolls() {
    return st.idx ? (st.idx.rolls = st.idx.rolls || {}) : {};
  }
  function heldBytes(rec) {
    var t = 0;
    Object.keys(rec.parts || {}).forEach(function (k) {
      t += rec.parts[k];
    });
    return t + (rec.init || 0);
  }

  // Open itemId (a movie) in pieces, for the player (o.play) or to fill its window ahead (o.pos: where
  // it starts). -> the session, or null: not a movie, copies off here, Jellyfin plays the file as is (no
  // conversion to cut), the server's slot busy, or its cache full (then nothing can come in pieces).
  function open(itemId, o) {
    o = o || {};
    var id = String(itemId || '').toLowerCase();
    if (o.play) LC.rollWhy = ''; // (only the player's: a fill ahead has no play row)
    function none(why) {
      if (o.play) LC.rollWhy = why;
      return resolved(null);
    }
    var off = !st.enabled
      ? 'off'
      : !st.idx
        ? 'not-ready'
        : streamOnly()
          ? 'streaming-only'
          : !playCopies()
            ? 'play-off'
            : '';
    if (off) return none(off);
    function given(x, api) {
      if (!x && o.play && !LC.rollWhy) LC.rollWhy = 'error';
      return x ? api : null;
    }
    if (cur && cur.itemId === id && !cur.closed) {
      if (o.play) cur.play = true;
      if (o.now) cur.now = true;
      if (o.pos != null) at(cur, o.pos, true);
      return inTime(cur, o).then(function (x) {
        return given(x, x && x.api);
      });
    }
    if (cur && !cur.play) close(cur); // (filling another movie ahead: this one comes first)
    if (cur && !cur.closed) return none('roll-busy');
    var s = (cur = {
      itemId: id,
      play: !!o.play,
      now: !!o.now,
      pos: o.pos || 0,
      closed: false,
      files: {},
      fetch: null,
      bursting: false,
      job: { itemId: id, auto: !o.play && !o.now },
      ix: null,
      samples: [],
      speed: 0
    });
    s.ready = getItem(id)
      .then(function (item) {
        if (s.closed) return null;
        if (item.Type !== 'Movie') throw err('notmovie');
        s.item = item;
        return getPlan(id);
      })
      .then(function (plan) {
        if (!plan || s.closed) return null;
        if (plan.how !== 'convert') throw err('asis');
        s.plan = plan;
        handOver(id);
        return bookSlot(s.job, plan).then(function () {
          // closed while the booking was asked for (the player displaced this fill): free what came back
          if (s.closed) {
            releaseSlot(s.job, 'stopped');
            return null;
          }
          if (!s.job.file) throw err('nocache');
          return root(false);
        });
      })
      .then(function (dir) {
        if (!dir || s.closed) return null;
        s.root = dir;
        return lockRoll(s);
      })
      .then(function () {
        if (!s.root || s.closed) return null;
        var prev = rolls()[id];
        if (s.owner && prev && prev.ver !== s.job.ver) {
          // another fetch of the conversion: not the same bytes
          s.root.removeEntry(prev.dir, { recursive: true }).catch(function () {});
          prev = null;
        }
        // (another tab holding it keeps the record: this one only reads the parts, as that tab saves them)
        s.rec = prev || {
          itemId: id,
          name: itemName(s.item),
          ver: s.job.ver,
          dir: rollDir(s.item),
          parts: {},
          init: 0,
          runTicks: s.item.RunTimeTicks || 0,
          added: Date.now(),
          cap: s.plan.cap ? s.plan.cap.bps : 0,
          level: s.plan.quality === 'small' ? s.plan.bps : 0 // (local-copy.js smallBps: what the movie keeps)
        };
        if (s.owner) {
          s.rec.used = Date.now();
          var p = s.plan;
          s.rec.copy = {
            msId: p.msId,
            reencode: !!p.reencode,
            cap: p.cap ? p.cap.bps : 0,
            container: p.container,
            audio: p.audio || null,
            estimate: p.estimate || null,
            sourceSize: p.sourceSize || null,
            title: s.item.Name || ''
          };
          rolls()[id] = s.rec;
          LC.liveRoll = function () {
            return cur && !cur.closed && cur.owner ? cur.rec : null;
          };
          saveIndex(); // (before its folder: another tab's start-up sweep spares only listed ones)
        }
        return s.root.getDirectoryHandle(s.rec.dir, { create: s.owner });
      })
      .then(function (d) {
        if (!d || s.closed) return null;
        s.dir = d;
        return refreshIx(s).then(function () {
          return s.play ? frontWait(s, Date.now()) : null;
        });
      })
      .then(function () {
        if (s.closed) return null;
        if (!s.ix) {
          close(s, 'noindex');
          return null;
        } // (the index didn't come: not left open, holding every other movie off as "busy")
        if (s.play && behind(s)) throw err('front'); // nowhere near converted yet: it streams
        saveIndex();
        emit();
        s.tick = setInterval(function () {
          loop(s);
        }, 1000);
        s.ixT = setInterval(function () {
          if (!s.ix.done) refreshIx(s).then(null, function () {});
        }, 5000);
        loop(s);
        return s;
      })
      .then(null, function (e) {
        if (s.play && !s.late) LC.rollWhy = rollWhyOf(e && e.code);
        s.error = e;
        // not converted far enough yet: the player streams, but the conversion goes on (the booking kept),
        // so the movie's download picks it up from the server instead of Jellyfin starting over (2026-11-25)
        if (!s.closed) close(s, e && e.code, !!(e && e.code === 'front'));
        if (s.play && e && e.code && !/^(notmovie|asis|nocache|front|stopped)$/.test(e.code))
          toast("Your copy of this movie can't come in pieces: " + explain(e));
        return null;
      });
    s.api = sessionApi(s);
    return inTime(s, o).then(function (x) {
      return given(x, s.api);
    });
  }
  // The player's open, in time. Every step of it is a fetch or the disk, and none has a timeout of
  // its own: one that went quiet would leave the room's player on "Loading…", and this movie's
  // session open for good (nothing else could come in pieces after it). Past ROLL_OPEN_MS it's
  // closed and the movie streams; a fill ahead (not o.play) holds nobody up and just waits.
  var ROLL_OPEN_MS = 30000;
  function inTime(s, o) {
    if (!o.play) return s.ready;
    return new Promise(function (res) {
      var t = setTimeout(function () {
        s.late = true;
        LC.rollWhy = 'slow';
        close(s, 'slow', true);
        res(null);
      }, ROLL_OPEN_MS);
      s.ready.then(function (x) {
        clearTimeout(t);
        res(x);
      });
    });
  }
  // The room starts past what the server has converted (a movie resumed mid-way, its conversion just
  // started): wait a little for the conversion to get there -- as is, it runs ~80x real time.
  function behind(s) {
    return !s.ix.init || !s.ix.frags.length || (!s.ix.done && s.pos > s.ix.frontS - ROLL_FRONT_S);
  }
  function frontWait(s, t0) {
    if (s.closed || !s.ix || !behind(s) || Date.now() - t0 > ROLL_FRONT_WAIT_MS) return resolved();
    return new Promise(function (r) {
      setTimeout(r, 1000);
    })
      .then(function () {
        return refreshIx(s);
      })
      .then(function () {
        return frontWait(s, t0);
      });
  }
  // One tab fetches and deletes a movie's parts (a lock per movie, held as long as it's open); another
  // tab playing it too reads the parts that one keeps, and fetches nothing.
  function lockRoll(s) {
    if (!(navigator.locks && navigator.locks.request)) {
      s.owner = true;
      return resolved();
    }
    return new Promise(function (got) {
      navigator.locks.request('wp-lc-roll:' + s.itemId, { ifAvailable: true }, function (lock) {
        if (s.closed) {
          got();
          return null;
        } // (closed meanwhile: not held for the tab's life)
        s.owner = !!lock;
        got();
        return lock
          ? new Promise(function (r) {
              s.unlock = r;
            })
          : null;
      });
    });
  }
  // keep: the movie goes on as a stream here (the room went past what's converted), so the booking
  // that holds the server's fetch from Jellyfin stays until the server has it all -- the others
  // watching it in pieces need the rest. Otherwise it's freed now (a closed tab lets it lapse).
  function close(s, why, keep) {
    if (!s || s.closed) return;
    s.closed = true;
    clearInterval(s.tick);
    clearInterval(s.ixT);
    if (s.fetch) s.fetch.ctrl.abort();
    if (s.unlock) s.unlock();
    if (keep && s.job.lease && s.job.file && !(s.ix && s.ix.done)) {
      var t0 = Date.now();
      s.ixP = null;
      lingering[s.itemId] = s;
      s.linger = setInterval(function () {
        fetch(ticketUrl(s, '/copies/index') + '&from=999999999', { cache: 'no-store' })
          .then(function (r) {
            return r.json();
          })
          .then(
            function (j) {
              if ((j && j.done) || !(j && j.ok) || Date.now() - t0 > 4 * 3600000) {
                clearInterval(s.linger);
                if (lingering[s.itemId] === s) delete lingering[s.itemId];
                releaseSlot(s.job, 'done');
              }
            },
            function () {}
          );
      }, 15000);
    } else releaseSlot(s.job, why ? 'stopped' : 'done');
    if (cur === s) cur = null;
    if (s.rec && s.owner) {
      s.rec.used = Date.now();
      saveIndex();
    }
    if (s.rec && s.owner)
      setTimeout(function () {
        settle(s.itemId);
      }, 1000); // (its lock is let go a moment later)
    emit();
  }
  // All of a movie this viewer wants whole is here: it's a whole copy from now on (idx.copies), played
  // from disk with no server, and no longer one that rolls. The server's word that these bytes are that
  // file, whole, stands (cacheVouches: the index as it was when the server had all of it). Every part is
  // looked at once more; one that isn't what the record says is fetched again. -> whether it's under way
  // (settling[id]: its promise)
  var settling = {};
  function settle(itemId) {
    var id = String(itemId || '').toLowerCase(),
      r = rolls()[id];
    if (!r || settling[id] || !r.copy || !r.ix || !LC.wantWhole || !LC.wantWhole(id) || !allHere(r, PART)) return false;
    if ((cur && cur.itemId === id && !cur.closed) || (st.job && st.job.itemId === id) || LC.savedHere(id)) return false;
    var c = wholeRec(r, PART, Date.now());
    if (!LC.cacheVouches(r.ix, c, (r.runTicks || 0) / 1e7)) return false;
    settling[id] = LC.withLockIfFree('wp-lc-roll:' + id, function () {
      var dir;
      return root(false)
        .then(function (d) {
          dir = d;
          return d.getDirectoryHandle(r.dir);
        })
        .then(function (d) {
          return Promise.all(
            c.parts.map(function (n, i) {
              return d
                .getFileHandle('p' + i)
                .then(function (h) {
                  return h.getFile();
                })
                .then(
                  function (f) {
                    return f.size === n;
                  },
                  function () {
                    return false;
                  }
                );
            })
          ).then(function (ok) {
            if (rolls()[id] !== r || (cur && cur.itemId === id && !cur.closed)) return;
            var bad = false;
            ok.forEach(function (x, i) {
              if (!x) {
                bad = true;
                delete r.parts[i];
              }
            });
            if (bad) {
              delete r.full;
              return saveIndex();
            }
            var prev = st.idx.copies[id]; // (part of a whole copy, from before: not needed)
            if (prev && prev.dir && prev.dir !== c.dir)
              dir.removeEntry(prev.dir, { recursive: true }).catch(function () {});
            st.idx.copies[id] = c;
            delete rolls()[id];
            LC.copyEvent('saved', c, 'whole', null, true);
            return saveIndex().then(function () {
              d.removeEntry('init').catch(function () {});
              toast('Saved ' + c.name + ' (' + fmtBytes(c.bytes) + '): the whole movie is here.');
            });
          });
        });
    })
      .then(null, function () {})
      .then(function () {
        delete settling[id];
        emit();
      });
    return true;
  }

  // A booking kept for a conversion going on with nobody fetching (close's keep): the next open of that
  // movie here books it again and the server hands the fetch over (taken over). This one lets go of it
  // without a word, so the two don't each book it back from the other every renewal.
  var lingering = {};
  function handOver(id) {
    var o = lingering[id];
    if (!o) return;
    delete lingering[id];
    clearInterval(o.linger);
    clearInterval(o.job.renewT);
    o.job.lease = null;
  }
  function ticketUrl(s, path) {
    return BASE + path + '?t=' + encodeURIComponent(s.job.file);
  }
  // the server's index, what's new of it (one ask at a time: the playlist's reloads and the timer share it)
  function refreshIx(s) {
    if (s.ixP) return s.ixP;
    var n = s.ix ? s.ix.frags.length : 0;
    // (stopped when it goes quiet: s.ixP would stand for every later ask, and the index never move again)
    var ctrl = new AbortController(),
      quietT = setTimeout(function () {
        ctrl.abort();
      }, READ_QUIET_MS);
    var p = (s.ixP = fetch(ticketUrl(s, '/copies/index') + '&from=' + n, { cache: 'no-store', signal: ctrl.signal })
      .then(function (r) {
        if (r.status === 403 || r.status === 404) throw err('gone');
        return r.json();
      })
      .then(function (j) {
        if (s.closed || !j || !j.ok) return;
        if (j.ver !== s.rec.ver) throw err('gone');
        if (j.bad) throw err('notfmp4', j.bad);
        var frags = (s.ix ? s.ix.frags.slice(0, j.from) : []).concat(j.frags || []);
        var last = frags.length ? frags[frags.length - 1] : null;
        s.ix = {
          init: j.init,
          frags: frags,
          end: j.end,
          size: j.size,
          done: !!j.done,
          frontS: j.done ? Infinity : last ? last[2] + last[3] : 0
        };
        if (j.done) {
          s.rec.size = j.size;
          s.rec.ix = { ok: true, done: true, ver: j.ver, init: j.init, whole: j.whole, secs: j.secs, size: j.size }; // (settle)
        }
      })
      .then(null, function (e) {
        if (e && (e.code === 'gone' || e.code === 'notfmp4')) {
          close(s, e.code);
          throw e;
        }
      })
      .then(
        function () {
          clearTimeout(quietT);
          s.ixP = null;
        },
        function (e) {
          clearTimeout(quietT);
          s.ixP = null;
          throw e;
        }
      ));
    return p;
  }

  function at(s, t, seek) {
    if (!(t >= 0)) return;
    s.pos = t;
    if (seek) loop(s, true);
  }
  function plan(s) {
    var share = shareOf(s.rec),
      p = rollPlan({
        pos: s.pos,
        ix: s.ix,
        held: s.rec.parts,
        part: PART,
        backS: ROLL_BACK_S,
        budget: share,
        whole: !!(LC.wantWhole && LC.wantWhole(s.itemId)),
        estimate: s.plan ? s.plan.estimate : 0
      });
    // a conversion that came out over its estimate, so all of it doesn't fit after all: what came in as a
    // whole movie stays (the storage made smaller, or In parts picked, does drop it)
    if (p.whole) s.wholeAt = share;
    else if (s.wholeAt && share >= s.wholeAt && LC.wantWhole(s.itemId)) p.drop = [];
    return p;
  }
  // the bytes this movie may hold: what the other copies leave of the budget
  function shareOf(rec) {
    return rollBudget(LC.budget(), usedBytes() - heldBytes(rec), PART);
  }
  // Each second, and at once after a seek: drop what's outside the window, stop a fetch that no
  // longer belongs (a seek far away), start the next one when it's time.
  function loop(s, seeked) {
    if (s.closed || !s.ix || !s.owner) return;
    var p = (s.last = plan(s));
    p.drop.forEach(function (i) {
      if (!(s.fetch && s.fetch.i === i)) dropPart(s, i);
    });
    if (s.fetch) {
      var f = s.fetch.i; // (the init, -1: always finished)
      if (f >= 0 && held(s)) {
        s.fetch.ctrl.abort();
        return;
      }
      if (f >= 0 && (p.want.indexOf(f) < 0 || (seeked && p.want[0] !== f && p.want[0] <= p.at + 1)))
        s.fetch.ctrl.abort();
      return;
    }
    if (s.retryAt > Date.now() || s.full) return;
    if (held(s)) return;
    if (!s.rec.init) {
      if (s.ix.init) fetchInit(s);
      return;
    }
    s.bursting = rollGo(p, s.bursting);
    if (s.bursting) fetchPart(s, p.want[0]);
  }
  // a fill ahead waits while this page streams (that link is the stream's), unless it was asked for now
  function held(s) {
    if (s.play || s.now || !(LC.roomStreaming && LC.roomStreaming())) return false;
    s.bursting = false;
    return true;
  }
  function dropPart(s, i) {
    delete s.rec.parts[i];
    delete s.files[i];
    s.dir.removeEntry('p' + i).catch(function () {});
    saveIndex();
    emit();
  }
  function fetchInit(s) {
    var ctrl = new AbortController();
    s.fetch = { i: -1, ctrl: ctrl };
    quietRead(
      ticketUrl(s, '/copies/file') + '&from=0&to=' + s.ix.init + '&ver=' + encodeURIComponent(s.rec.ver),
      ctrl.signal
    )
      .then(function (b) {
        return writeFile(s, 'init', [new Uint8Array(b)]).then(function () {
          s.rec.init = b.byteLength;
          s.files.init = null;
          saveIndex();
        });
      })
      .then(null, function (e) {
        failed(s, e);
      })
      .then(function () {
        s.fetch = null;
      });
  }
  function writeFile(s, name, chunks) {
    return s.dir
      .getFileHandle(name, { create: true })
      .then(function (h) {
        return h.createWritable();
      })
      .then(function (w) {
        return w.write(new Blob(chunks)).then(function () {
          return w.close();
        });
      });
  }
  // part i, whole, written to its file (p<i>) as it comes, committed only when all of it is here
  function fetchPart(s, i) {
    var ctrl = new AbortController(),
      a = i * PART,
      b = s.ix.done ? Math.min((i + 1) * PART, s.ix.size) : (i + 1) * PART;
    // (whether the movie needs this part at once is decided as it starts: one judged per chunk flapped
    // in and out of the pace while what's here hovered round ROLL_URGENT_S)
    var job = (s.fetch = {
        i: i,
        ctrl: ctrl,
        got: 0,
        at: Date.now(),
        bytes: 0,
        t0: Date.now(),
        paced: false,
        ahead0: s.last ? s.last.aheadS : 0
      }),
      w = null;
    s.samples = [];
    // Nothing of it for ROLL_PART_QUIET_MS (the answer, then each read): stopped, and tried again later
    // (failed). Without it one part that went quiet stood for the session's life: no part after it, and
    // rollBusy() true, so no episode downloaded ahead either. Long, as the server may be waiting for
    // the conversion to reach this part; never counted while the call's pace holds the reading back.
    var quietT = null,
      late = false;
    function arm() {
      clearTimeout(quietT);
      quietT = setTimeout(function () {
        late = true;
        ctrl.abort();
      }, ROLL_PART_QUIET_MS);
    }
    function calm() {
      clearTimeout(quietT);
    }
    freeHere()
      .then(function (free) {
        if (free != null && free < 2 * PART) throw err('space');
        arm();
        return fetch(
          ticketUrl(s, '/copies/file') + '&from=' + a + '&to=' + b + '&ver=' + encodeURIComponent(s.rec.ver),
          { signal: ctrl.signal, cache: 'no-store' }
        );
      })
      .then(function (r) {
        calm();
        if (r.status === 409 || r.status === 403 || r.status === 404) throw err('gone');
        if (r.status !== 206 || !r.body) throw err('http' + r.status);
        return s.dir
          .getFileHandle('p' + i, { create: true })
          .then(function (h) {
            return h.createWritable();
          })
          .then(function (wr) {
            w = wr;
            var reader = r.body.getReader(),
              buf = [],
              bufN = 0;
            function flush() {
              if (!bufN) return resolved();
              var bl = new Blob(buf);
              buf = [];
              bufN = 0;
              return w.write(bl);
            }
            function step() {
              arm();
              return reader.read().then(function (x) {
                calm();
                if (x.done) return flush();
                buf.push(x.value);
                bufN += x.value.length;
                job.got += x.value.length;
                speed(s, x.value.length);
                return (bufN >= 4194304 ? flush() : resolved())
                  .then(function () {
                    return pace(s, job, x.value.length);
                  })
                  .then(step);
              });
            }
            return step();
          });
      })
      .then(function () {
        if (job.got !== b - a) throw err('short');
        return w.close().then(function () {
          w = null;
          s.rec.parts[i] = job.got;
          delete s.files[i];
          var rate = (job.got / Math.max(1, Date.now() - job.t0)) * 1000;
          s.link = rollLink(s.link, rate, job.paced, job.lim || 0);
          // a part at full speed, already converted when asked for: the connection (room.js linkSample)
          if (!job.paced && rate > 0 && Date.now() - (s.linkAt || 0) >= 30000) {
            s.linkAt = Date.now();
            LC.linkSample(rate * 8, 'pieces');
          }
          s.lastPart = {
            i: i,
            bytes: job.got,
            ms: Date.now() - job.t0,
            paced: job.paced,
            lim: job.lim || 0,
            link: Math.round(s.link)
          };
          s.fails = 0;
          saveIndex();
          emit();
        });
      })
      .then(null, function (e) {
        calm();
        if (w) w.abort().catch(function () {});
        if (late || !ctrl.signal.aborted) failed(s, late ? err('stall') : e);
      })
      .then(function () {
        if (s.fetch === job) s.fetch = null;
        if (!s.closed && !(s.retryAt > Date.now())) loop(s);
      });
  }
  // A part or the init that didn't come: the server's copy gone, or this browser's storage full (no
  // more parts, the player reads the rest from the server); anything else again, later each time
  // (5 s, 10 s, ... 2 min), and after ROLL_FAILS in a row no more fetching for this movie.
  var ROLL_FAILS = 8,
    ROLL_PART_QUIET_MS = 90000;
  function failed(s, e) {
    var code = e && (e.code || e.name);
    if (code === 'gone') {
      close(s, 'gone');
      return;
    }
    if (code === 'space' || code === 'QuotaExceededError') {
      s.full = true;
      s.bursting = false;
      if (LC.storageReport) LC.storageReport('full');
      toast("This browser's storage is full: the rest of the movie streams.");
      return;
    }
    s.fails = (s.fails || 0) + 1;
    if (s.fails >= ROLL_FAILS) {
      s.full = true;
      s.bursting = false;
      return;
    }
    s.retryAt = Date.now() + Math.min(120000, 5000 * Math.pow(2, s.fails - 1));
  }
  // bytes the browser lets this site still use (null: unknown, or a folder store)
  var freeAt = 0,
    freeLast = null;
  function freeHere() {
    if (Date.now() - freeAt < 30000) return resolved(freeLast);
    freeAt = Date.now();
    return LC.freeSpace().then(
      function (f) {
        freeLast = f;
        return f;
      },
      function () {
        return null;
      }
    );
  }
  function speed(s, n) {
    var now = Date.now();
    s.samples.push([now, n]);
    while (s.samples.length > 2 && now - s.samples[0][0] > 8000) s.samples.shift();
    var t = 0;
    s.samples.forEach(function (x) {
      t += x[1];
    });
    s.speed = now > s.samples[0][0] + 500 ? t / ((now - s.samples[0][0]) / 1000) : s.speed;
  }
  // a burst in a call is held to the call's pace (half what the link brings: rollLink), unless the
  // movie was nearly out of parts when this one started
  function pace(s, job, n) {
    var lim = rollPace(
      job.ahead0,
      callOn(),
      rollRate(s.link, paceRate(), { floor: ROLL_PACE_FLOOR, max: LC.CALL_PACE.max, share: LC.CALL_PACE.share })
    );
    if (!lim) {
      job.at = Date.now();
      job.bytes = 0;
      return resolved();
    }
    if (job.lim !== lim) {
      job.lim = lim;
      job.at = Date.now();
      job.bytes = 0;
    } // (a new pace: its budget starts over)
    job.paced = true;
    job.bytes += n;
    return paceWait(s, job);
  }
  // the budget waited out in steps of at most 2 s, so a stop, a seek or the call ending takes effect
  // within one (one capped wait per chunk ran far over the pace: on a slow link chunks are over a MB)
  function paceWait(s, job) {
    var wait = job.at + (job.bytes / job.lim) * 1000 - Date.now();
    if (wait <= 20 || job.ctrl.signal.aborted || s.closed || !callOn()) return resolved();
    return new Promise(function (r) {
      setTimeout(r, Math.min(wait, 2000));
    }).then(function () {
      return paceWait(s, job);
    });
  }

  // -- reading for the player --
  function partFile(s, i) {
    var name = i === 'init' ? 'init' : 'p' + i;
    if (s.files[i]) return resolved(s.files[i]);
    return s.dir
      .getFileHandle(name)
      .then(function (h) {
        return h.getFile();
      })
      .then(function (f) {
        s.files[i] = f;
        return f;
      });
  }
  // bytes [a, b) of the conversion: from the parts here when they hold all of it, else from the server
  function readRange(s, a, b, signal) {
    var rec = (!s.owner && rolls()[s.itemId]) || s.rec,
      rd; // (another tab holds it: its record as last saved)
    if (a === 0 && b === s.ix.init && rec.init === b)
      rd = partFile(s, 'init').then(function (f) {
        return f.slice(0, b).arrayBuffer();
      });
    else if (rangeHere(rec.parts, a, b, PART)) {
      var ps = [];
      for (var i = Math.floor(a / PART); i * PART < b; i++) ps.push(i);
      rd = Promise.all(
        ps.map(function (j) {
          return partFile(s, j).then(function (f) {
            return f.slice(Math.max(0, a - j * PART), Math.min(PART, b - j * PART));
          });
        })
      ).then(function (sl) {
        return new Blob(sl).arrayBuffer();
      });
    } else rd = Promise.reject(err('here'));
    return rd.then(
      function (buf) {
        s.hits = (s.hits || 0) + 1;
        return buf;
      },
      function () {
        if (signal && signal.aborted) throw err('stopped');
        s.misses = (s.misses || 0) + 1;
        return quietRead(
          ticketUrl(s, '/copies/file') + '&from=' + a + '&to=' + b + '&ver=' + encodeURIComponent(rec.ver),
          signal
        );
      }
    );
  }
  function stats() {
    var t = performance.now();
    return {
      aborted: false,
      loaded: 0,
      retry: 0,
      total: 0,
      chunkCount: 0,
      bwEstimate: 0,
      loading: { start: t, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, first: 0, end: 0 }
    };
  }
  // hls.js's loaders (config.pLoader, config.fLoader): the playlist from the index, fragments by range
  function loaders(s) {
    function Loader() {
      this.stats = stats();
      this.context = null;
      this.ctrl = null;
    }
    Loader.prototype.abort = function () {
      this.stats.aborted = true;
      if (this.ctrl) this.ctrl.abort();
    };
    Loader.prototype.destroy = function () {
      this.abort();
    };
    function done(self, ctx, cb, data, n) {
      var t = performance.now();
      self.stats.loaded = self.stats.total = n;
      self.stats.loading.first = self.stats.loading.end = t;
      cb.onSuccess({ url: ctx.url, data: data }, self.stats, ctx, null);
    }
    function PLoader() {
      Loader.call(this);
    }
    PLoader.prototype = Object.create(Loader.prototype);
    PLoader.prototype.load = function (ctx, cfg, cb) {
      var self = this;
      self.context = ctx;
      self.stats = stats();
      (s.ix.done ? resolved() : refreshIx(s)).then(
        function () {
          if (self.stats.aborted) return;
          var txt = playlist(s.ix, FAKE_URL);
          done(self, ctx, cb, txt, txt.length);
        },
        function (e) {
          if (!self.stats.aborted) cb.onError({ code: 0, text: String(e && e.message) }, ctx, null, self.stats);
        }
      );
    };
    function FLoader() {
      Loader.call(this);
    }
    FLoader.prototype = Object.create(Loader.prototype);
    FLoader.prototype.load = function (ctx, cfg, cb) {
      var self = this,
        a = ctx.rangeStart || 0,
        b = ctx.rangeEnd || 0,
        init = ctx.frag && ctx.frag.sn === 'initSegment';
      self.context = ctx;
      self.stats = stats();
      self.ctrl = new AbortController();
      if (!(b > a)) {
        cb.onError({ code: 0, text: 'no range' }, ctx, null, self.stats);
        return;
      }
      readRange(s, a, b, self.ctrl.signal).then(
        function (buf) {
          if (self.stats.aborted) return;
          if (!init) mseFix(buf, a);
          done(self, ctx, cb, buf, buf.byteLength);
        },
        function (e) {
          if (self.stats.aborted) return;
          // (a timeout is hls.js's to retry by its own rule for them, as with its own loader)
          if (e && e.code === 'timeout' && cb.onTimeout) cb.onTimeout(self.stats, ctx, null);
          else cb.onError({ code: 0, text: String(e && e.message) }, ctx, null, self.stats);
        }
      );
    };
    return { pLoader: PLoader, fLoader: FLoader };
  }

  // what the room reports and shows: {ahead s here past the room, held bytes, budget, front s, done, fetching}
  function info(s) {
    var p = s.last || (s.ix && s.rec ? plan(s) : null);
    return {
      item: s.itemId,
      aheadS: p ? Math.round(p.aheadS) : 0,
      link: Math.round(s.link || 0),
      held: s.rec ? heldBytes(s.rec) : 0,
      budget: LC.budget(),
      frontS: s.ix ? s.ix.frontS : 0,
      done: !!(s.ix && s.ix.done),
      fetching: !!(s.fetch && s.fetch.i >= 0),
      speed: s.fetch ? Math.round(s.speed) : 0,
      owner: !!s.owner,
      last: s.lastPart || null,
      win: p
        ? { at: p.at, from: p.from, to: p.to, want: p.want.slice(0, 4), missing: p.missing, bursting: !!s.bursting }
        : null
    };
  }
  function sessionApi(s) {
    return {
      itemId: s.itemId,
      loaders: function () {
        return loaders(s);
      },
      url: FAKE_URL,
      at: function (t, seek) {
        at(s, t, seek);
      },
      info: function () {
        return info(s);
      },
      // the sound track (Jellyfin index) its conversion carries, or null (the room's piecesSound)
      sound: function () {
        return s.plan && s.plan.audio ? s.plan.audio.index : null;
      },
      // whether the server has converted it all; how far it has (s, Infinity once done)
      done: function () {
        return !!(s.ix && s.ix.done);
      },
      front: function () {
        return s.ix ? s.ix.frontS : 0;
      },
      frontLead: ROLL_FRONT_S,
      close: function () {
        close(s);
      },
      // the player streams the rest of it instead (the room is past what's converted): the server
      // goes on converting it for the others
      toStream: function () {
        close(s, 'stream', true);
      }
    };
  }

  // The room's list (room.js), its movies: each one's first window downloaded ahead while this
  // page is quiet, one at a time (roomTick asks). Its booking is held until the server has the whole
  // conversion (freed sooner, the server would stop fetching it from Jellyfin, and the parts here
  // would be of a file that's gone). -> true while one is coming in.
  // A movie that can't come in pieces here (Jellyfin plays it as is, the server's slot or cache busy)
  // isn't asked again for PREFETCH_RETRY_MS, nor one filled lately for PREFETCH_AGAIN_MS: either
  // would hold the room's other movies and episodes back, and book the server's slot every tick.
  var PREFETCH_RETRY_MS = 10 * 60000,
    PREFETCH_AGAIN_MS = 60 * 60000,
    tried = {},
    noCache = {};
  function prefetch(item, pos) {
    if (cur && !cur.closed) return !!(cur.fetch || cur.bursting);
    if (!item || item.Type !== 'Movie' || !playCopies() || streamOnly()) return false;
    var id = String(item.Id).toLowerCase(),
      now = Date.now();
    if (st.idx.done && st.idx.done[id] > 0) return false; // (deleted here: not by itself again)
    if (settle(id)) return true;
    if (filled(id)) return false;
    if (tried[id] && now - tried[id] < PREFETCH_RETRY_MS) return false;
    fill(id, pos, false);
    return true;
  }
  // what was wanted of it came in lately: all of it, the window, or (all of it wanted) as much as the
  // storage takes -- which, changed since, may take the rest
  function filled(id) {
    var r = rolls()[id];
    if (!r || !r.full) return false;
    if (LC.wantWhole && LC.wantWhole(id) && !allHere(r, PART)) return r.nofit > shareOf(r);
    return Date.now() - r.full < PREFETCH_AGAIN_MS;
  }
  // -> null once it's coming in, or the code of what stopped it
  function fill(id, pos, now) {
    tried[id] = Date.now();
    var p = open(id, { pos: pos || 0, now: now }),
      s = cur && cur.itemId === id ? cur : null;
    return p.then(function (sx) {
      if (!sx) {
        var e = s && s.error,
          code = (e && e.code) || 'error';
        if (code === 'nocache') noCache[id] = true;
        if (now && code !== 'slot')
          toast("This movie can't download now: " + (e ? explain(e) : 'try again in a moment.'));
        return code;
      }
      delete tried[id];
      delete noCache[id];
      watchFill(sx.itemId);
      return null;
    });
  }
  var fillT = null;
  function watchFill(id) {
    clearInterval(fillT);
    fillT = setInterval(function () {
      // full: done, the link is free again
      if (!cur || cur.itemId !== id || cur.closed || cur.play) {
        clearInterval(fillT);
        return;
      }
      if (cur.full) {
        tried[id] = Date.now();
        clearInterval(fillT);
        close(cur, 'full');
        return;
      } // (no more comes: not left open, holding every other movie off)
      if (cur.ix.done && cur.last && !cur.last.want.length && cur.rec.init && !cur.fetch) {
        cur.rec.full = Date.now();
        if (LC.wantWhole && LC.wantWhole(id) && !cur.last.whole) cur.rec.nofit = cur.last.need;
        else delete cur.rec.nofit;
        clearInterval(fillT);
        close(cur);
      }
    }, 2000);
  }
  // Download now: at once, while streaming too -> null, or the code of what stopped it ('slot': the server's busy)
  function fillNow(item, pos) {
    var id = String(item.Id).toLowerCase();
    if (cur && !cur.closed && cur.itemId === id) {
      cur.now = true;
      if (cur.ix) loop(cur);
      emit();
      return resolved(null);
    }
    if (settle(id)) return resolved(null);
    return fill(id, pos, true);
  }
  // what was tried is tried again (the storage or the pick changed); id: that movie only
  function forget(id) {
    if (id) delete tried[id];
    else tried = {};
    var n = 0;
    Object.keys(rolls()).forEach(function (k) {
      if ((!id || k === id) && rolls()[k].full) {
        delete rolls()[k].full;
        delete rolls()[k].nofit;
        n++;
      }
    });
    if (n) saveIndex();
    if (id) settle(id);
  }
  // the movie's state for the room's panel: {held bytes, pct of it here, aheadS (when open), open}
  function status(itemId) {
    var id = String(itemId || '').toLowerCase(),
      r = rolls()[id];
    if (cur && cur.itemId === id && !cur.closed) {
      var i = info(cur);
      return {
        held: i.held,
        aheadS: i.aheadS,
        open: true,
        fetching: i.fetching,
        size: cur.ix ? cur.ix.size : 0,
        need: cur.last ? cur.last.need : 0,
        nofit: !!(cur.last && LC.wantWhole && LC.wantWhole(id) && !cur.last.whole),
        all: !!(cur.rec && allHere(cur.rec, PART))
      };
    }
    return r
      ? {
          held: heldBytes(r),
          aheadS: 0,
          open: false,
          fetching: false,
          size: r.size || 0,
          need: r.nofit || r.size || 0,
          nofit: r.nofit > shareOf(r),
          all: allHere(r, PART)
        }
      : null;
  }
  // Rolling copies of movies not opened for ROLL_KEEP_DAYS go (a movie half-watched long ago).
  var ROLL_KEEP_MS = 14 * 86400000;
  function sweep() {
    if (!st.idx) return;
    var gone = Object.keys(rolls()).filter(function (k) {
      var r = rolls()[k];
      return !(cur && cur.itemId === k) && Date.now() - (r.used || r.added || 0) > ROLL_KEEP_MS;
    });
    if (!gone.length) return;
    root(false).then(
      function (dir) {
        gone.forEach(function (k) {
          dir.removeEntry(rolls()[k].dir, { recursive: true }).catch(function () {});
          delete rolls()[k];
        });
        saveIndex();
        emit();
      },
      function () {}
    );
  }
  // a movie in pieces deleted here (the copies dialog's Delete: LC.removeRoll)
  function removeRoll(itemId) {
    var id = String(itemId || '').toLowerCase(),
      r = rolls()[id];
    if (cur && cur.itemId === id) close(cur, 'stopped');
    if (!r) return resolved();
    (st.idx.done = st.idx.done || {})[id] = Date.now(); // (not downloaded ahead again by itself)
    return root(false)
      .then(
        function (dir) {
          return dir.removeEntry(r.dir, { recursive: true }).catch(function () {});
        },
        function () {}
      )
      .then(function () {
        delete rolls()[id];
        saveIndex();
        emit();
      });
  }

  LC.rollOpen = open;
  LC.rollPrefetch = prefetch;
  LC.rollNow = fillNow;
  LC.rollFilled = filled;
  LC.rollForget = forget;
  LC.rollSettle = function (id) {
    return settle(id) || settling[id] ? settling[id] : resolved();
  };
  LC.rollNoCache = function (id) {
    return !!noCache[id];
  };
  LC.rollPlaying = function () {
    return cur && !cur.closed && cur.play ? cur.itemId : null;
  };
  LC.rollFill = function () {
    return cur && !cur.closed && !cur.play && (cur.fetch || cur.bursting || !cur.tick)
      ? { itemId: cur.itemId, now: !!cur.now }
      : null;
  };
  LC.rollStatus = status;
  LC.rollRemove = removeRoll;
  LC.rollBusy = function () {
    return !!(cur && !cur.closed && (cur.fetch || cur.bursting));
  };
  // An episode is due (roomTick): a movie's fill ahead stops, what's here stays, and it picks up after.
  // Only once the server holds the whole conversion: until then the slot is taken anyway, and freeing
  // the booking would stop the server's fetch and cost the parts. -> whether it stopped.
  LC.rollYield = function () {
    if (!cur || cur.closed || cur.play || cur.now || !cur.ix || !cur.ix.done) return false;
    close(cur);
    return true;
  };
  setTimeout(sweep, 30000);
  (LC.parts = LC.parts || {}).roll = true;
})();
