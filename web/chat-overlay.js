/* Jellyfin Watch Party Chat overlay. Injected into the web client. */
(function () {
  'use strict';

  var POLL_MS = 4000;

  // Maps keyed by what other people choose (call ids, user names) are prototype-free, and are
  // iterated with own(): a key like "hasOwnProperty" must not shadow the method every loop calls
  // (review 2026-10-10; call.js snapshots come this way).
  function dict() {
    return Object.create(null);
  }
  function own(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }

  // ---- pure helpers (exported for node tests) ----
  function pickGroupId(groups, username) {
    if (!Array.isArray(groups) || !username) return null;
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      var p = (g && g.Participants) || [];
      if (Array.isArray(p) && p.indexOf(username) !== -1) return g.GroupId;
    }
    return null;
  }
  // The SyncPlay group list came back without us. One poll is not proof: SyncPlay/List fails or
  // lags around item changes, and people leave + rejoin the group to unstick it (2026-10-05:
  // 22:28 a failed poll and 22:52 a 36 s leave/rejoin each ended a call). In a call we wait out
  // a minute; otherwise two polls.
  var NO_GROUP_CALL_GRACE_MS = 60000,
    NO_GROUP_GRACE_MS = 7000;
  function noGroupPlan(since, now, inCall) {
    return now - since < (inCall ? NO_GROUP_CALL_GRACE_MS : NO_GROUP_GRACE_MS) ? 'wait' : 'leave';
  }
  // The group THIS page is in. SyncPlay/List names participants by account, so on its own it
  // also hands the party (pill, chat, call) to every other device or browser signed in as a
  // member, or a tab opened after the join (it never got GroupJoined).
  // page = what jellyfin-web's own SyncPlay messages say about this page (see hookSyncPlay): the
  // GroupId it joined, null = it's in no group, undefined = not known -> by account, as before.
  // "In no group" never ends a call (a call is left only the old way, with noGroupPlan's grace).
  function pageGroupId(groups, username, page, inCall) {
    if (page === undefined || (page === null && inCall)) return pickGroupId(groups, username);
    if (!page || !Array.isArray(groups) || !username) return null;
    var want = String(page).replace(/-/g, '').toLowerCase();
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i],
        p = (g && g.Participants) || [];
      if (
        g &&
        String(g.GroupId).replace(/-/g, '').toLowerCase() === want &&
        Array.isArray(p) &&
        p.indexOf(username) !== -1
      )
        return g.GroupId;
    }
    return null;
  }
  // What one jellyfin-web socket message says about this page's group: the GroupId it joined,
  // null = it left (or the server says it's in none), undefined = nothing about that.
  function syncPlayUpdate(msg) {
    var d = msg && msg.MessageType === 'SyncPlayGroupUpdate' ? msg.Data : null;
    if (!d) return undefined;
    if (d.Type === 'GroupJoined') return (d.Data && d.Data.GroupId) || d.GroupId || undefined;
    if (d.Type === 'GroupLeft' || d.Type === 'NotInGroup') return null;
    return undefined;
  }
  // A page that re-joins its group (see rjStart) is sent the group's queue as a PlayQueue update.
  // jellyfin-web's QueueCore drops one whose LastUpdate isn't newer than the last it applied, and
  // that state outlives a dropped socket, a NotInGroup and a leave: after a blip in which the
  // queue didn't change it never restarts playback, never reports Ready, and the server's Waiting
  // state holds everyone paused. q = the update's Data; baseline = the newest LastUpdate (ms) this
  // page has seen; live = this page's movie is loaded.
  //   'none'   the group plays nothing: nobody waits for this page
  //   'jf'     jellyfin-web applies it: restarts the item and reports Ready itself
  //   'ready'  it won't, and the movie is loaded: report Ready for it (rejoinReady)
  //   'reload' it won't, and nothing is loaded: only a fresh page (a QueueCore that never saw
  //            this queue) starts the item
  function rejoinQueuePlan(q, baseline, live) {
    if (!q || !Array.isArray(q.Playlist) || !q.Playlist[q.PlayingItemIndex]) return 'none';
    if (!(Date.parse(q.LastUpdate) <= baseline)) return 'jf';
    return live ? 'ready' : 'reload';
  }
  // Whether a rejoin that ended this way leaves the page outside the group. Given up once it got
  // in (joined, settle) it's a member still, only stuck.
  function rejoinLeftOut(outcome, step) {
    return (
      outcome === 'gone' || outcome === 'denied' || (outcome === 'gave-up' && step !== 'joined' && step !== 'settle')
    );
  }
  // The Ready jellyfin-web would have sent: paused, at the movie's position. Reporting it paused
  // makes the server check that position: within its tolerance the group resumes; otherwise it
  // sends a Seek, which jellyfin-web carries out and answers with a Ready of its own.
  function rejoinReady(q, posSec, now) {
    return {
      When: new Date(now).toISOString(),
      PositionTicks: Math.max(0, Math.round((Number(posSec) || 0) * 1e7)),
      IsPlaying: false,
      PlaylistItemId: q.Playlist[q.PlayingItemIndex].PlaylistItemId
    };
  }
  // Where the group is (s) at server time nowMs, from its last command c = {pos, when, playing}.
  function groupPosAt(c, nowMs) {
    return c.pos + (c.playing ? Math.max(0, nowMs - c.when) / 1000 : 0);
  }
  // Resync this page (see driftTick)? samples = [{t, d}], oldest first: d = the group's position
  // minus this page's (s). Due when the drift held past minS, one sign, steady within wobbleS, for
  // the whole window -- a drift that shrinks is the server's own catch-up (it holds the others
  // until the late page reaches them: 2b's 42 s hold) -- and the group's last state change is older
  // than that catch-up could take. Returns the drift (s) or null.
  function driftDue(samples, now, quietMs, o) {
    if (!samples.length || now - samples[0].t < o.windowMs) return null;
    var first = samples[0].d,
      d = samples[samples.length - 1].d;
    for (var i = 0; i < samples.length; i++) {
      var x = samples[i].d;
      if (Math.abs(x) < o.minS || x > 0 !== first > 0 || Math.abs(x - first) > o.wobbleS) return null;
    }
    if (quietMs < Math.abs(d) * 1000 + o.graceMs) return null;
    return d;
  }
  // What's wrong with a camera tile that should be showing a live picture (all plain numbers,
  // see checkTiles): [] when fine. 'stuck' needs two samples of the frame counter.
  function tileTrouble(i) {
    var out = [];
    if (!i.connected) out.push('detached');
    else if (i.hidden) out.push('hidden');
    else if (!(i.w > 0 && i.h > 0)) out.push('zero-size');
    else if (i.right <= 0 || i.bottom <= 0 || i.left >= i.vw || i.top >= i.vh) out.push('offscreen');
    if (!i.srcOk) out.push('no-stream');
    if (i.paused) out.push('paused');
    else if (i.frames !== null && i.lastFrames !== null && i.frames === i.lastFrames) out.push('stuck');
    return out;
  }
  function newMsgLabel(n) {
    return n + ' new message' + (n === 1 ? '' : 's');
  }
  function reactionView(users, me) {
    var list = Array.isArray(users) ? users : [];
    return { count: list.length, mine: list.indexOf(me) !== -1 };
  }
  // ---- emoticons ----
  // Classic text emoticons render as emoji. Deliberately NOT merged into the emote map:
  // entries there carry url/srcset, and a url-less one would break mkEmoteImg and the
  // picker grid. The emote map is looked up FIRST (see tokenizeEmotes), so a set that
  // defines an emote literally named ':)' overrides this table — that is the extension
  // mechanism, and it is why the set's own `:3` / `>:3` emotes keep their 7TV images.
  // Case-sensitive on purpose: ':P' and ':p' are separate keys, and lowercasing would
  // collide with real emote names (the set has `xdd`).
  var EMOTICONS = [
    [':)', '🙂', 'smile'],
    [':-)', '🙂', 'smile'],
    ['=)', '🙂', 'smile'],
    [':(', '🙁', 'frown'],
    [':-(', '🙁', 'frown'],
    [':D', '😄', 'grin'],
    [':-D', '😄', 'grin'],
    ['=D', '😄', 'grin'],
    ['xD', '😆', 'laugh'],
    ['XD', '😆', 'laugh'],
    [';)', '😉', 'wink'],
    [';-)', '😉', 'wink'],
    [':P', '😛', 'tongue'],
    [':-P', '😛', 'tongue'],
    [':p', '😛', 'tongue'],
    [';P', '😜', 'wink tongue'],
    [':O', '😮', 'surprise'],
    [':o', '😮', 'surprise'],
    [':/', '😕', 'unsure'],
    [':|', '😐', 'neutral'],
    [":'(", '😢', 'cry'],
    ['D:', '😧', 'anguish'],
    ['>:(', '😠', 'angry'],
    ['B)', '😎', 'cool'],
    ['o_O', '😳', 'confused'],
    ['O_o', '😳', 'confused'],
    ['<3', '❤️', 'heart'],
    ['</3', '💔', 'broken heart']
  ];
  var EMOTICON_INDEX = (function () {
    var o = {};
    for (var i = 0; i < EMOTICONS.length; i++) o[EMOTICONS[i][0]] = EMOTICONS[i];
    return o;
  })();
  function emoticonToken(word) {
    var w = String(word == null ? '' : word);
    if (!w || !Object.prototype.hasOwnProperty.call(EMOTICON_INDEX, w)) return null;
    var e = EMOTICON_INDEX[w];
    return { type: 'emoji', name: e[0], char: e[1], label: e[2] };
  }
  // Picker list: matches the emoticon as typed (case-sensitive, so `:P` and `:p` stay
  // distinct) or its label (case-insensitive, so "heart" finds `<3`). limit 0 = all.
  function emoticonList(query, limit) {
    var q = String(query == null ? '' : query);
    var ql = q.toLowerCase();
    var out = [];
    for (var i = 0; i < EMOTICONS.length; i++) {
      var e = EMOTICONS[i];
      if (!q || e[0].indexOf(q) !== -1 || e[2].indexOf(ql) !== -1) {
        out.push({ name: e[0], char: e[1], label: e[2] });
      }
      if (limit > 0 && out.length >= limit) break;
    }
    return out;
  }
  // Autocomplete list. Only fires on a word that STARTS with emoticon punctuation, so a
  // plain "D" (Don't) or "x" can never open the dropdown — `D:` and `xD` are two keystrokes
  // and need no completion. An exact match is excluded: once `:)` is fully typed there is
  // nothing left to complete, and an open dropdown would just cover the messages.
  function emoticonAcItems(query, limit) {
    var q = String(query == null ? '' : query);
    var lim = limit || 8;
    if (!q || ':;<>='.indexOf(q.charAt(0)) === -1) return [];
    var out = [];
    for (var i = 0; i < EMOTICONS.length && out.length < lim; i++) {
      var e = EMOTICONS[i];
      if (e[0] !== q && e[0].indexOf(q) === 0) out.push({ name: e[0], char: e[1], label: e[2] });
    }
    return out;
  }

  function tokenizeEmotes(text, map) {
    var s = String(text == null ? '' : text);
    var parts = s.split(/(\s+)/); // keep whitespace runs as their own tokens
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var w = parts[i],
        tok;
      if (w && map && Object.prototype.hasOwnProperty.call(map, w)) {
        out.push({ type: 'emote', name: w, url: map[w].url, srcset: map[w].srcset, zw: !!map[w].zw });
      } else if ((tok = emoticonToken(w))) {
        out.push(tok); // emote map wins; this is the fallback
      } else if (w !== '') {
        out.push({ type: 'text', value: w });
      }
    }
    return out.length ? out : [{ type: 'text', value: '' }];
  }
  function filterEmotes(map, query) {
    var q = String(query == null ? '' : query).toLowerCase();
    var out = [];
    var names = map ? Object.keys(map) : [];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (!q || name.toLowerCase().indexOf(q) !== -1)
        out.push({ name: name, url: map[name].url, srcset: map[name].srcset });
    }
    return out;
  }
  function deriveWsUrl(base) {
    var b = String(base || '').replace(/\/+$/, '');
    return b.replace(/^http/, 'ws') + '/ws';
  }
  // Old vs new emote map -> up to two system lines naming what changed. Pure: the caller
  // decides whether to print (it stays silent on first load) and handles the unread badge.
  function emoteChangeLines(oldMap, newMap, cap) {
    var o = oldMap || {},
      n = newMap || {};
    var lim = typeof cap === 'number' && cap > 0 ? cap : 6;
    function missingFrom(a, b) {
      // names present in b, absent from a
      var out = [];
      Object.keys(b).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(a, k)) out.push(k);
      });
      return out.sort();
    }
    function line(verb, names) {
      if (!names.length) return null;
      var extra = names.length - lim;
      return (
        '— emotes ' + verb + ': ' + names.slice(0, lim).join(', ') + (extra > 0 ? ' (+' + extra + ' more)' : '') + ' —'
      );
    }
    var out = [];
    var added = line('added', missingFrom(o, n));
    var removed = line('removed', missingFrom(n, o));
    if (added) out.push(added);
    if (removed) out.push(removed);
    return out;
  }
  function groupEmoteStacks(tokens) {
    var groups = [];
    var cur = null; // currently-open stack group, or null
    var list = Array.isArray(tokens) ? tokens : [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (t && t.type === 'emote') {
        if (t.zw && cur) {
          cur.overlays.push({ name: t.name, url: t.url, srcset: t.srcset });
        } else {
          cur = { type: 'stack', base: { name: t.name, url: t.url, srcset: t.srcset }, overlays: [] };
          groups.push(cur);
        }
      } else if (t && t.type === 'emoji') {
        // Its own group, and it closes any open stack: an emoji is never a stack base, and
        // falling through to the text branch below would emit an empty group (no `.value`).
        groups.push({ type: 'emoji', name: t.name, char: t.char, label: t.label });
        cur = null;
      } else {
        var isWs = !!(t && t.type === 'text' && /^\s+$/.test(t.value));
        var next = list[i + 1];
        if (isWs && cur && next && next.type === 'emote' && next.zw) {
          continue; // absorb the gap before a stacking overlay
        }
        groups.push({ type: 'text', value: (t && t.value) || '' });
        cur = null;
      }
    }
    return groups;
  }
  function currentWord(text, caret) {
    var s = String(text == null ? '' : text);
    var c = caret == null ? s.length : caret;
    if (c < 0) c = 0;
    if (c > s.length) c = s.length;
    var start = c;
    while (start > 0 && !/\s/.test(s.charAt(start - 1))) start--;
    return { word: s.slice(start, c), start: start, end: c };
  }
  function emoteSuggestions(map, query, limit) {
    var q = String(query == null ? '' : query).toLowerCase();
    var lim = limit || 8;
    if (!map || !q) return [];
    var pre = [],
      sub = [];
    Object.keys(map).forEach(function (name) {
      var i = name.toLowerCase().indexOf(q);
      if (i === 0) pre.push(name);
      else if (i > 0) sub.push(name);
    });
    return pre
      .concat(sub)
      .slice(0, lim)
      .map(function (n) {
        return { name: n, url: map[n].url, srcset: map[n].srcset };
      });
  }

  function formatPlaybackPos(seconds) {
    if (seconds == null) return null;
    var n = Number(seconds);
    if (!isFinite(n) || n < 0) return null;
    n = Math.floor(n);
    var s = n % 60,
      m = Math.floor(n / 60) % 60,
      h = Math.floor(n / 3600);
    function pad(x) {
      return (x < 10 ? '0' : '') + x;
    }
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }

  // Decides whether a local playback-sync system line should be printed, and what it says.
  // lastState: { hookedAt, lastAnnounceKind, lastAnnounceAt } — mutated by the caller, read-only here.
  function playbackEventLine(kind, pos, nowMs, lastState) {
    var ls = lastState || {};
    if (ls.hookedAt != null && nowMs - ls.hookedAt < 1500) return null; // autoplay/setup churn
    if (
      kind === 'seeked' &&
      ls.lastAnnounceAt != null &&
      (ls.lastAnnounceKind === 'pause' || ls.lastAnnounceKind === 'play') &&
      nowMs - ls.lastAnnounceAt < 300
    ) {
      return null; // pause/play + sync-seek combo
    }
    var posStr = formatPlaybackPos(pos);
    if (posStr == null) return null;
    if (kind === 'pause') return '— paused at ' + posStr + ' —';
    if (kind === 'play') return '— resumed at ' + posStr + ' —';
    if (kind === 'seeked') return '— jumped to ' + posStr + ' —';
    return null;
  }

  function parseCommand(text) {
    var s = String(text == null ? '' : text);
    var m = s.match(/^\/(nick|nickname)(?:\s+([\s\S]*))?$/i);
    if (m) return { cmd: 'nick', arg: (m[2] || '').trim() };
    m = s.match(/^\/(colou?r)(?:\s+([\s\S]*))?$/i);
    if (m) return { cmd: 'color', arg: (m[2] || '').trim() };
    m = s.match(/^\/help(?:\s+([\s\S]*))?$/i);
    if (m) return { cmd: 'help', arg: '' };
    return null;
  }
  function displayName(nick, user) {
    var n = (nick == null ? '' : String(nick)).trim();
    return n || (user == null ? '' : String(user));
  }

  // Curated CSS color names -> readable-on-dark hex. Lives only on the client; only hex
  // crosses the wire. Keep in sync with nothing — the server validates hex independently.
  var COLOR_NAMES = {
    red: '#ff4d4d',
    orange: '#ff9f40',
    yellow: '#ffd93d',
    green: '#4caf50',
    teal: '#1abc9c',
    cyan: '#33d6e0',
    blue: '#5b9cff',
    purple: '#b07cff',
    magenta: '#ff5cc8',
    pink: '#ff8fc7',
    brown: '#c08457',
    white: '#ffffff',
    gray: '#b0b4ba',
    grey: '#b0b4ba',
    lime: '#9ccc65',
    gold: '#ffca28'
  };
  function parseColor(input) {
    var s = String(input == null ? '' : input)
      .trim()
      .toLowerCase();
    if (!s) return null;
    if (Object.prototype.hasOwnProperty.call(COLOR_NAMES, s)) return COLOR_NAMES[s];
    var hex = s.charAt(0) === '#' ? s.slice(1) : s;
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return '#' + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
    }
    if (/^[0-9a-f]{6}$/.test(hex)) return '#' + hex;
    return null;
  }
  function validColor(s) {
    return /^#[0-9a-f]{6}$/i.test(String(s == null ? '' : s)) ? String(s) : '';
  }
  function formatEpisode(np) {
    if (!np) return '';
    function pad2(n) {
      n = Math.floor(Number(n));
      return (n < 10 ? '0' : '') + n;
    }
    var hasS = np.season != null && isFinite(Number(np.season));
    var hasE = np.episode != null && isFinite(Number(np.episode));
    var title = (np.title == null ? '' : String(np.title)).trim();
    if (hasS && hasE) {
      var label = 'S' + pad2(np.season) + 'E' + pad2(np.episode);
      return title ? label + ' · ' + title : label;
    }
    return title;
  }
  function typingLabel(names) {
    var list = (Array.isArray(names) ? names : []).filter(function (n) {
      return n;
    });
    if (list.length === 0) return '';
    if (list.length === 1) return list[0] + ' is typing…';
    if (list.length === 2) return list[0] + ' and ' + list[1] + ' are typing…';
    return 'Several people are typing…';
  }

  // Where a playback line should land: a new row, or folded into the one already there.
  // Scrubbing the timeline settles repeatedly, and appending a row per settle was the
  // clutter — consecutive lines of the SAME kind inside the window replace instead. The
  // caller must confirm the previous row is still the last thing in the log before replacing.
  function planPlaybackLine(kind, nowMs, last, windowMs) {
    var w = typeof windowMs === 'number' && windowMs > 0 ? windowMs : 12000;
    if (last && last.kind && last.kind === kind && typeof last.at === 'number' && nowMs - last.at < w) {
      return { op: 'replace' };
    }
    return { op: 'append' };
  }

  // ASCII word characters, plus any letter that has case (é, ß, ж, ω): "Jos" must not match
  // "José", and "José!" must still tint. Scripts without case (CJK) match as substrings, as before.
  function isWordChar(ch) {
    return ch !== '' && (/[0-9A-Za-z_]/.test(ch) || ch.toLowerCase() !== ch.toUpperCase());
  }
  // Does this message address me? Substring scan with word-boundary checks rather than a
  // built regex, so a username containing regex metacharacters can't blow up or over-match.
  function mentionsMe(text, names) {
    var s = String(text == null ? '' : text).toLowerCase();
    var list = Array.isArray(names) ? names : [];
    for (var i = 0; i < list.length; i++) {
      var n = String(list[i] == null ? '' : list[i])
        .trim()
        .toLowerCase();
      if (!n) continue;
      var from = 0,
        idx;
      while ((idx = s.indexOf(n, from)) !== -1) {
        var before = idx > 0 ? s.charAt(idx - 1) : '';
        var after = idx + n.length < s.length ? s.charAt(idx + n.length) : '';
        if (!isWordChar(before) && !isWordChar(after)) return true;
        from = idx + 1;
      }
    }
    return false;
  }
  // One whitespace-delimited token that names me — "@Alice", "Alice:", "alice". Used to tint
  // the word itself; multi-word nicknames still light the row up via mentionsMe.
  function mentionToken(word, names) {
    var core = String(word == null ? '' : word).replace(/^[@]+/, '');
    while (core && !isWordChar(core.charAt(core.length - 1))) core = core.slice(0, -1); // "Alice:" "José!"
    core = core.toLowerCase();
    if (!core) return false;
    var list = Array.isArray(names) ? names : [];
    for (var i = 0; i < list.length; i++) {
      if (
        core ===
        String(list[i] == null ? '' : list[i])
          .trim()
          .toLowerCase()
      )
        return true;
    }
    return false;
  }

  var REPLY_EXCERPT_MAX = 120; // code points, ellipsis included — mirrors the server
  // Mirror of the server's reply_excerpt(). The match() splits the string into code
  // POINTS (a surrogate pair counts as one), so the cap lands exactly where Python's
  // len()/slice puts it and an emoji is never cut into a replacement glyph. ES5 on
  // purpose: this file has no ES6 syntax or APIs, so Array.from is off the table.
  //
  // Known, accepted divergence: Python's \s matches U+0085 (NEL) but not U+FEFF (BOM);
  // JS's \s is the reverse, and .trim() strips BOM where Python's .strip() does not — so
  // the two disagree on strings containing NEL or BOM. Left open on purpose: this copy only
  // previews text in the compose chip before you send; the server's copy is what stamps the
  // quote everyone else actually sees. Two steps diverge — the \s collapse above and the
  // trim after it (the control-char class does NOT: /[\u0000-\u001f\u007f]/ and Python's
  // r"[\x00-\x1f\x7f]" are the same range, and neither covers NEL or BOM). Closing it means
  // hand-rolling both, for a mismatch that's cosmetic and needs BOM or NEL in a chat message
  // to even surface.
  function replyExcerpt(text) {
    var s = String(text == null ? '' : text)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    var cp = s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
    if (cp.length <= REPLY_EXCERPT_MAX) return s;
    return (
      cp
        .slice(0, REPLY_EXCERPT_MAX - 1)
        .join('')
        .replace(/ $/, '') + '…'
    );
  }
  // The first n code points of s, as the server counts them. A plain .slice(0, n) counts UTF-16
  // units and can cut an emoji in half: the lone surrogate left over wedged profiles.json
  // server-side (a 63-character /nick plus an emoji; review 2026-10-10).
  function cutCodePoints(s, n) {
    var cp = String(s == null ? '' : s).match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
    return cp.slice(0, n).join('');
  }
  // A name as typed -> as the server will keep it (wire.py _clean_field): no control characters,
  // trimmed, 64 code points at most. room.js has a copy, for the homepage's editor.
  function cleanNick(s) {
    return cutCodePoints(
      String(s || '')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim(),
      64
    );
  }
  // Jellyfin's own word that a user (its /Users/Me answer; ApiClient's current user) is an administrator
  function isAdminUser(u) {
    return !!(u && u.Policy && u.Policy.IsAdministrator === true);
  }

  // Consecutive messages from one author inside the gap render as a single block (the
  // follow-ups drop the name). A changed display name breaks the run, so a mid-burst
  // /nickname is still visible.
  function shouldGroupMessage(prev, cur, gapSec) {
    if (!prev || !cur) return false;
    if (cur.reply) return false; // a reply must show its author above the quote
    if (!prev.user || prev.user !== cur.user) return false;
    if (prev.name !== cur.name) return false;
    var g = typeof gapSec === 'number' && gapSec > 0 ? gapSec : 300;
    var a = Number(prev.ts),
      b = Number(cur.ts);
    if (!isFinite(a) || !isFinite(b) || b < a) return false; // out-of-order → don't group
    return b - a <= g;
  }

  // Split a token into leading text, an http(s) URL, and trailing punctuation; null when
  // there is no link. Only ever http/https — the caller assigns the result to an <a>.href,
  // so a javascript:/data: token must never survive this function.
  function splitLink(word) {
    var w = String(word == null ? '' : word);
    var m = /https?:\/\/[^\s]+/i.exec(w);
    if (!m) return null;
    var pre = w.slice(0, m.index),
      url = m[0],
      post = '';
    var trail = /[.,!?;:'"“”‘’]+$/.exec(url);
    if (trail) {
      post = trail[0];
      url = url.slice(0, url.length - trail[0].length);
    }
    while (url.charAt(url.length - 1) === ')' && url.split(')').length > url.split('(').length) {
      // unbalanced ")" → punctuation
      post = ')' + post;
      url = url.slice(0, -1);
    }
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return null;
    return { pre: pre, url: url, post: post };
  }

  // Most-recent-first, de-duplicated, capped. Persisted per-browser for the picker.
  function pushRecent(list, name, cap) {
    var n = String(name == null ? '' : name);
    var c = typeof cap === 'number' && cap > 0 ? cap : 16;
    var out = (Array.isArray(list) ? list : []).filter(function (x) {
      return typeof x === 'string' && x && x !== n;
    });
    if (n) out.unshift(n);
    return out.slice(0, c);
  }

  // The mouse wheel over a volume slider -> {steps, acc}: +1 louder (wheel up), -1 quieter, 0 not yet.
  // One step per mouse notch (a big delta); a trackpad's run of small deltas steps every WHEEL_STEP_PX,
  // carried in `acc` (reset when the direction turns). Copied in room.js and chat-overlay.js (a test
  // checks they agree).
  var WHEEL_STEP_PX = 40;
  function wheelSteps(acc, dy, mode) {
    var px = (+dy || 0) * (mode === 1 ? 33 : mode === 2 ? 400 : 1);
    if (!px) return { steps: 0, acc: acc || 0 };
    if (Math.abs(px) >= WHEEL_STEP_PX) return { steps: px < 0 ? 1 : -1, acc: 0 };
    acc = (acc || 0) * px > 0 ? acc + px : px;
    if (Math.abs(acc) >= WHEEL_STEP_PX) return { steps: acc < 0 ? 1 : -1, acc: 0 };
    return { steps: 0, acc: acc };
  }
  // A message that is nothing but emotes renders them large. Capped: a wall of emotes
  // stays small so it can't take over the panel. Emoticons count — a bare `<3` gets the
  // same jumbo treatment a bare emote does.
  function isEmoteOnly(tokens, cap) {
    var list = Array.isArray(tokens) ? tokens : [];
    var lim = typeof cap === 'number' && cap > 0 ? cap : 6;
    var emotes = 0;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (t && (t.type === 'emote' || t.type === 'emoji')) {
        emotes++;
        continue;
      }
      if (t && t.type === 'text' && /^\s*$/.test(String(t.value))) continue;
      return false;
    }
    return emotes > 0 && emotes <= lim;
  }

  // The movie <video>: the first one that is NOT ours. The chat panel carries its own videos
  // (call self-view and tiles) and is usually built before the player, so it comes first in
  // the DOM; in the Theater layout those videos sit in the floating .wp-float instead.
  // Identical copy in chat-overlay.js, stall-telemetry.js and abr-lite.js.
  // jellyfin-web's details page for an item: its id from the URL hash, or null
  function detailsIdFrom(hash) {
    var m = /^#\/details\?(?:.*&)?id=([0-9a-f]{32})/i.exec(hash || '');
    return m ? m[1].toLowerCase() : null;
  }
  // Which items get the Watch together button: what plays, and a series or season (the room
  // opens its Next Up / first episode)
  function watchTogetherFor(item) {
    if (!item) return false;
    if (item.Type === 'Series' || item.Type === 'Season') return true;
    return item.MediaType === 'Video' && item.Type !== 'TvChannel' && item.LocationType !== 'Virtual';
  }
  function movieVideo(doc) {
    var vs = (doc || document).getElementsByTagName('video');
    for (var i = 0; i < vs.length; i++) {
      if (!(vs[i].closest && vs[i].closest('.wp-panel, .wp-float'))) return vs[i];
    }
    return null;
  }
  // A soft clipper's curve for a sound boosted up to max x (the same copy as room.js's; test-overlay-logic.js
  // checks they agree): linear below 0.6 of full scale, peaks rounded off above it.
  function clipCurve(max, n) {
    n = n || 4097;
    var c = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var u = ((i / (n - 1)) * 2 - 1) * max,
        a = Math.abs(u);
      c[i] = a <= 0.6 ? u : (u < 0 ? -1 : 1) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
    }
    return c;
  }

  // ---- call UI (the call itself lives in call.js) ----
  // Sidebar video: the column splits into one section per camera (people first, you last).
  // Up to 3 stack in one column; from 4 they go two across, scrolling past 6.
  function gridLayout(n) {
    if (n <= 0) return { cols: 0, rows: 0, scroll: false };
    if (n <= 3) return { cols: 1, rows: n, scroll: false };
    return { cols: 2, rows: Math.ceil(n / 2), scroll: n > 6 };
  }
  // Which cameras this viewer sees (the rotation) and, in Speaker view, which one is large.
  //   cams  = people whose camera is on, in roster order: [{id, user, speaking}]
  //   prefs = {max (0 = all), pick: {user: 'pin'|'hide'}, spot: user|null, speaker: bool}
  //   prev  = the last call's .st (or null); now = ms
  // Pinned people always show (even past max); hidden never do (their voice still plays). The
  // other slots go to whoever spoke most recently, with hysteresis so tiles don't flicker:
  // speech counts after ROT_TALK_MS of continuous talking, a tile stays at least ROT_MIN_ON_MS
  // before a newer speaker can take its slot, and a large tile that has spoken holds ROT_LARGE_MS.
  var ROT_TALK_MS = 1500,
    ROT_MIN_ON_MS = 10000,
    ROT_LARGE_MS = 3000;
  function rotateCams(cams, prefs, prev, now) {
    cams = cams || [];
    prefs = prefs || {};
    prev = prev || {};
    var max = prefs.max > 0 ? prefs.max : Infinity,
      pick = prefs.pick || {};
    var pTalk = prev.talk || {},
      pLast = prev.last || {},
      pOn = prev.on || {};
    var talk = {},
      last = {},
      on = {},
      started = {},
      ids = [],
      pinned = [],
      rest = [],
      i,
      id;
    for (i = 0; i < cams.length; i++) {
      var c = cams[i],
        who = c.user || c.id;
      id = c.id;
      ids.push(id);
      last[id] = pLast[id] || 0;
      if (c.speaking) {
        talk[id] = pTalk[id] !== undefined ? pTalk[id] : now;
        if (now - talk[id] >= ROT_TALK_MS) last[id] = now;
      }
      if (pick[who] === 'hide') continue;
      (pick[who] === 'pin' ? pinned : rest).push(id);
    }
    var recent = function (a, b) {
      return last[b] - last[a] || ids.indexOf(a) - ids.indexOf(b);
    };
    var slots = Math.max(0, max - pinned.length);
    var inc = rest.filter(function (x) {
      return pOn[x] !== undefined;
    });
    if (inc.length > slots) inc = inc.slice().sort(recent).slice(0, slots); // max was lowered
    var out = rest
      .filter(function (x) {
        return inc.indexOf(x) === -1;
      })
      .sort(recent);
    while (inc.length < slots && out.length) inc.push(out.shift()); // free slots
    // a newer speaker takes the slot of the stalest incumbent that has had its minimum time
    for (i = 0; i < out.length; i++) {
      var ch = out[i],
        weak = null;
      if (!last[ch]) break; // sorted: nobody after this spoke
      for (var j = 0; j < inc.length; j++) {
        var x = inc[j];
        if (last[x] >= last[ch] || started[x] || now - (pOn[x] !== undefined ? pOn[x] : now) < ROT_MIN_ON_MS) continue;
        if (weak === null || recent(x, weak) > 0) weak = x;
      }
      if (weak === null) continue;
      inc[inc.indexOf(weak)] = ch;
      out[i] = weak;
      started[ch] = true; // its clock starts now
    }
    var shownSet = {};
    pinned.concat(inc).forEach(function (x) {
      shownSet[x] = true;
      on[x] = !started[x] && pOn[x] !== undefined ? pOn[x] : now;
    });
    var shown = ids.filter(function (x) {
      return shownSet[x];
    });
    var extra = ids.filter(function (x) {
      return !shownSet[x];
    });
    var large = null,
      largeSince = prev.largeSince || now;
    if (prefs.speaker && shown.length) {
      var spot = null;
      for (i = 0; i < cams.length; i++)
        if (prefs.spot && (cams[i].user || cams[i].id) === prefs.spot && shownSet[cams[i].id]) spot = cams[i].id;
      var cur = prev.large && shownSet[prev.large] ? prev.large : null;
      var best = shown.slice().sort(recent)[0];
      if (spot) large = spot;
      else if (!cur) large = best;
      else if (best !== cur && last[best] > last[cur] && (!last[cur] || now - largeSince >= ROT_LARGE_MS)) large = best;
      else large = cur;
      if (large !== prev.large) largeSince = now;
    }
    return {
      shown: shown,
      extra: extra,
      large: large,
      st: { talk: talk, last: last, on: on, large: large, largeSince: largeSince }
    };
  }
  // Speaker view grid: the large picture across the top, the strip in up to 3 columns under it.
  function speakerCols(n) {
    return Math.max(1, Math.min(3, n - 1));
  }

  // ---- pure call (spec 2026-10-10): the call takes the main screen ----
  // Where each camera goes on the stage, as rects inside it (W x H). Everyone: the grid whose
  // 16:9 pictures come out biggest, centred, a short last row centred too. Speaker: the first
  // camera as large as fits above a one-row strip of the others.
  var STAGE_PAD = 12,
    STAGE_GAP = 8;
  function fitGrid(n, W, H, gap) {
    var best = null;
    for (var cols = 1; cols <= n; cols++) {
      var rows = Math.ceil(n / cols);
      var w = Math.min((W - gap * (cols - 1)) / cols, (((H - gap * (rows - 1)) / rows) * 16) / 9);
      if (w > 0 && (!best || w > best.w + 0.5)) best = { cols: cols, rows: rows, w: w, h: (w * 9) / 16 };
    }
    return best;
  }
  function stageRects(n, W, H, speaker) {
    var out = [],
      P = STAGE_PAD,
      G = STAGE_GAP,
      iw = W - 2 * P,
      ih = H - 2 * P,
      i;
    if (!(n > 0) || iw <= 0 || ih <= 0) return out;
    var R = Math.round;
    var grid = function (count, x0, y0, aw, ah) {
      var g = fitGrid(count, aw, ah, G);
      if (!g) return;
      var tw = g.cols * g.w + (g.cols - 1) * G,
        th = g.rows * g.h + (g.rows - 1) * G;
      var left = x0 + (aw - tw) / 2,
        top = y0 + (ah - th) / 2;
      for (var k = 0; k < count; k++) {
        var r = Math.floor(k / g.cols),
          c = k % g.cols;
        var inRow = r === g.rows - 1 ? count - r * g.cols : g.cols;
        var rowLeft = left + (tw - (inRow * g.w + (inRow - 1) * G)) / 2;
        out.push({ left: R(rowLeft + c * (g.w + G)), top: R(top + r * (g.h + G)), width: R(g.w), height: R(g.h) });
      }
    };
    if (!speaker || n === 1) {
      grid(n, P, P, iw, ih);
      return out;
    }
    var stripH = Math.max(72, Math.min(200, R(ih * 0.2)));
    grid(1, P, P, iw, ih - stripH - G);
    var sw = Math.min((stripH * 16) / 9, (iw - G * (n - 2)) / (n - 1)),
      sh = (sw * 9) / 16;
    var x = P + (iw - ((n - 1) * sw + (n - 2) * G)) / 2,
      y = P + ih - stripH + (stripH - sh) / 2;
    for (i = 1; i < n; i++) out.push({ left: R(x + (i - 1) * (sw + G)), top: R(y), width: R(sw), height: R(sh) });
    return out;
  }
  // The movie is playing right now (pure call pauses it when switched on).
  function moviePlaying(v) {
    return !!v && !v.paused && !v.ended;
  }

  // ---- call photos (spec 2026-10-10 §3) ----
  // "watchparty-Bob-20261010-221502.jpg" (local time; the name keeps letters, digits, - and _)
  function photoFileName(name, d) {
    var p2 = function (n) {
      return (n < 10 ? '0' : '') + n;
    };
    var who =
      String(name || 'call')
        .replace(/[^0-9A-Za-z_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'call';
    return (
      'watchparty-' +
      who +
      '-' +
      d.getFullYear() +
      p2(d.getMonth() + 1) +
      p2(d.getDate()) +
      '-' +
      p2(d.getHours()) +
      p2(d.getMinutes()) +
      p2(d.getSeconds()) +
      '.jpg'
    );
  }
  // The settings line under "Allow call photos": what the room needs, by name (everyone sees it).
  // photos = call.js snapshot.photos {mine, allOn, off: other people with it off} (or null).
  function photoStatus(photos, inCall, mine) {
    if (!inCall || !photos) return mine ? 'On. Photos work once everyone in the call has this on.' : '';
    if (photos.allOn) return 'On for everyone: hover a camera and press its photo button.';
    var off = (photos.off || []).slice(0, 6).join(', ') + ((photos.off || []).length > 6 ? '…' : '');
    if (!photos.mine) return 'Off for you' + (off ? ' (also off: ' + off + ')' : '') + '.';
    return off ? 'Waiting for: ' + off + '.' : 'Needs at least two people in the call.';
  }

  // ---- per-viewer layout (localStorage; never synced to the other viewers) ----
  // Chat and video each pick Sidebar or Floating, independently:
  //   chat  sidebar = the docked panel; float = a see-through box over the movie (in and out
  //                   of calls). The chat can also be switched off during a call.
  //   video sidebar = one column section per camera; float = one draggable window per camera.
  // The sidebar docks on the side of the screen the chat button was last dragged to.
  var MODES = ['sidebar', 'float'];
  function effectiveLayout(prefs, inCall) {
    var cm = prefs && MODES.indexOf(prefs.chatMode) !== -1 ? prefs.chatMode : 'sidebar';
    var vm = prefs && MODES.indexOf(prefs.videoMode) !== -1 ? prefs.videoMode : 'sidebar';
    var chat = !inCall || !(prefs && prefs.chat === false); // chat can only be off in a call
    // pure call: the cameras take the main screen (the stage) instead of the video layout, which
    // is kept for when it's switched off
    return {
      chat: chat,
      chatMode: cm,
      videoMode: vm,
      chatFloat: chat && cm === 'float',
      pure: !!(inCall && prefs && prefs.pure)
    };
  }
  // Positions are stored as fractions of the free space (0 = left/top edge, 1 = right/bottom
  // edge) of the area over the movie (x0 = where it starts, past a left column), so a box
  // keeps its corner through window resizes, fullscreen and the column moving sides.
  var FLOAT_MARGIN = 8;
  var DOCK_SHOW_GUARD_MS = 600; // clicks the dock ignores right after reappearing (renderDockLook)
  function floatPlace(fx, fy, w, h, vw, vh, x0) {
    var M = FLOAT_MARGIN,
      cl = function (v) {
        return Math.min(1, Math.max(0, +v || 0));
      };
    return {
      left: Math.round((x0 || 0) + M + cl(fx) * Math.max(0, vw - w - 2 * M)),
      top: Math.round(M + cl(fy) * Math.max(0, vh - h - 2 * M))
    };
  }
  function floatFrac(left, top, w, h, vw, vh, x0) {
    var M = FLOAT_MARGIN,
      fw = vw - w - 2 * M,
      fh = vh - h - 2 * M;
    var cl = function (v) {
      return Math.min(1, Math.max(0, v));
    };
    return { fx: fw > 0 ? cl((left - (x0 || 0) - M) / fw) : 0, fy: fh > 0 ? cl((top - M) / fh) : 0 };
  }
  function chatWidth(w, vw) {
    // 260 px up to half the window (640 px cap)
    var max = Math.max(260, Math.min(640, Math.round(vw * 0.5)));
    return Math.min(max, Math.max(260, Math.round(+w || 340)));
  }
  function chatHeight(h, room) {
    // 200 px up to the room available
    return Math.max(200, Math.min(Math.max(200, Math.round(room)), Math.round(+h || 420)));
  }
  function floatWidth(w, vw) {
    // 200 px up to 60% of the window (960 px cap)
    var max = Math.max(200, Math.min(960, Math.round(vw * 0.6)));
    return Math.min(max, Math.max(200, Math.round(+w || 320)));
  }
  // The header Join button from a call.js snapshot. A live call only COLORS the button (the
  // call appears silently: no chat line, no sound).
  function callButtonView(snap) {
    if (!snap) return { state: 'hidden', text: '', title: '', disabled: true };
    var n = (snap.members || []).length;
    // In the call the count lives in the tooltip: the header is ~330 px and the "N here" pill
    // already shows presence, so a short label keeps the title readable.
    if (snap.inCall)
      return {
        state: 'in',
        text: 'In call',
        title: 'In the call (' + n + ') — show or hide the video',
        disabled: false
      };
    if (n > 0) return { state: 'live', text: 'Join · ' + n, title: n + ' in the call — join', disabled: false };
    return { state: 'idle', text: 'Call', title: 'Start a voice call (camera optional)', disabled: false };
  }
  // The call's people for the join / leave pop-ups (user, 12-10): Jellyfin user -> the name shown,
  // without this viewer (by call id, and by name: their own join is their own click).
  function callRoster(members, selfId, selfUser) {
    var out = dict();
    for (var i = 0; i < (members || []).length; i++) {
      var m = members[i];
      if (!m || !m.user || m.id === selfId || (selfUser && m.user === selfUser)) continue;
      out[m.user] = m.nick || m.user;
    }
    return out;
  }
  // One roster step: who joined and who left since `seen`. Only a live roster (a change as it
  // happened) counts. The one found on a (re)connect is merged in silently and drops no one: after a
  // server restart the call is rebuilt one resume at a time, and a later live roster settles who went.
  function rosterStep(seen, now, live) {
    var next = dict(),
      joined = [],
      left = [],
      k;
    for (k in now) if (own(now, k)) next[k] = now[k];
    if (!live) {
      for (k in seen) if (own(seen, k) && !own(next, k)) next[k] = seen[k];
      return { seen: next, joined: joined, left: left };
    }
    for (k in now) if (own(now, k) && !own(seen, k)) joined.push(k);
    for (k in seen) if (own(seen, k) && !own(now, k)) left.push(k);
    return { seen: next, joined: joined.sort(), left: left.sort() };
  }

  // --- Host theme adoption ---------------------------------------------------------------
  // Jellyfin themes (the built-ins, Finimalism, ElegantFin, JellySkin, …) agree on no variable
  // names or formats — the built-ins define none at all — so the overlay reads what the theme
  // actually RENDERS on Jellyfin's own accent-bearing elements (see sampleHostTheme) and derives
  // its two base colours from that. Nothing here knows any particular theme.
  // "rgb(0, 164, 220)" / "rgba(…, a)" / "rgb(0 164 220 / a)" → [r,g,b] when (near) opaque, else
  // null. Anything else a browser may report (transparent, color(), oklch()) → null.
  function parseRgb(s) {
    var m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(
      String(s == null ? '' : s).trim()
    );
    if (!m) return null;
    var a = m[4] == null ? 1 : m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (!(a >= 0.9)) return null;
    return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
  }
  // First opaque colour stop of a computed background-image ("linear-gradient(130deg, rgb(…) …)").
  function firstRgb(s) {
    var m = /rgba?\([^()]*\)/.exec(String(s == null ? '' : s));
    return m ? parseRgb(m[0]) : null;
  }
  function relLum(c) {
    function ch(v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  }
  function contrast(a, b) {
    var x = relLum(a),
      y = relLum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function chroma(c) {
    return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
  }
  // The accent is the colourful value the sampled elements agree on most (ties → the more
  // colourful). Greys, whites and near-blacks (text colour, panels) never qualify.
  function pickAccent(colors) {
    var tally = {},
      best = null;
    (colors || []).forEach(function (c) {
      if (!c || chroma(c) < 60) return;
      var l = relLum(c);
      if (l < 0.03 || l > 0.85) return;
      var k = c.join(',');
      tally[k] = (tally[k] || 0) + 1;
      if (!best || tally[k] > tally[best.join(',')] || (tally[k] === tally[best.join(',')] && chroma(c) > chroma(best)))
        best = c;
    });
    return best;
  }
  // The overlay is a dark panel over video with light text, so only a dark page colour is
  // adopted as its base; a light theme keeps the overlay's own dark base (accent still adopted).
  // null = light (use the default); undefined = nothing opaque to judge by (keep what we have —
  // e.g. the page is see-through for video).
  function pickBase(colors) {
    for (var i = 0; i < (colors || []).length; i++) {
      if (colors[i]) return relLum(colors[i]) <= 0.08 ? colors[i] : null;
    }
    return undefined;
  }
  // Mixes the accent toward white until it reads as text on the base (links, mentions): ≥ 4.5:1.
  function liftAccent(c, base) {
    var out = c.slice();
    for (var t = 0.1; contrast(out, base) < 4.5 && t <= 1.0001; t += 0.1) {
      out = c.map(function (v) {
        return Math.round(v + (255 - v) * t);
      });
    }
    return out;
  }
  // The theme colours as the overlay's CSS custom properties; null = the stylesheet default,
  // undefined = leave as is. currentBase: the base in effect now (to keep when undefined).
  function themeVars(accentCandidates, baseCandidates, defaultBase, currentBase) {
    var base = pickBase(baseCandidates),
      accent = pickAccent(accentCandidates);
    var b = base || (base === undefined && currentBase) || defaultBase;
    var vars = { '--wp-base-rgb': base ? base.join(', ') : base, '--wp-accent-rgb': null, '--wp-on-accent': null };
    if (accent) {
      accent = liftAccent(accent, b);
      vars['--wp-accent-rgb'] = accent.join(', ');
      // ink on accent fills (Join button, selected segment): the base or white, whichever reads
      vars['--wp-on-accent'] =
        contrast(b, accent) >= contrast([255, 255, 255], accent) ? 'rgb(' + b.join(', ') + ')' : '#fff';
    }
    return vars;
  }

  // ---- stickers + message pop-ups over the movie (pure parts) ----
  // Mirrors the server's numbers (watchparty_server.py STICKER_*): the server decides, these
  // only drive the drag preview.
  var STICKER_BUDGET = 5,
    STICKER_S_MIN = 0.5,
    STICKER_S_MAX = 2,
    STICKER_S_STEP = 0.25;
  var STICKER_BASE = 0.1; // a 1x sticker is this fraction of the picture's height
  function snapScale(s) {
    var v = Number(s);
    if (!isFinite(v)) return 1;
    v = Math.round(v / STICKER_S_STEP) * STICKER_S_STEP;
    return Math.min(STICKER_S_MAX, Math.max(STICKER_S_MIN, v));
  }
  function stickerCost(s) {
    return s * s;
  }
  // The picture inside a <video> box (object-fit: contain letterboxes it), so a sticker sits
  // on the same spot of the PICTURE on every screen shape. vw/vh 0 (not loaded) = the box.
  function contentRect(r, vw, vh) {
    if (!(vw > 0 && vh > 0 && r.width > 0 && r.height > 0))
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    var k = Math.min(r.width / vw, r.height / vh),
      w = vw * k,
      h = vh * k;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
  }
  // Sticker centre (x, y in 0..1 of the picture) and scale -> its square box, kept inside.
  function stickerBox(rect, x, y, s) {
    var size = Math.max(8, rect.height * STICKER_BASE * s);
    var left = rect.left + x * rect.width - size / 2,
      top = rect.top + y * rect.height - size / 2;
    left = Math.min(rect.left + rect.width - size, Math.max(rect.left, left));
    top = Math.min(rect.top + rect.height - size, Math.max(rect.top, top));
    return { left: left, top: top, size: size };
  }
  // A drop point (viewport px) -> {x, y} in 0..1 of the picture, or null when outside it.
  function stickerFrac(rect, cx, cy) {
    if (!rect || !(rect.width > 0 && rect.height > 0)) return null;
    var x = (cx - rect.left) / rect.width,
      y = (cy - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
  }
  // Chrome with Jellyfin's default subtitle setting draws text subs as NATIVE cues (the custom
  // .videoSubtitles element is only used on Safari/Firefox/Edge or with "Custom" styling;
  // jellyfin-web 10.11 htmlVideoPlayer), and a cue's box can't be measured. While one shows,
  // the pop-ups keep above the bottom NATIVE_CUE_LIFT of the picture instead.
  var NATIVE_CUE_LIFT = 0.22;
  function nativeCueShowing(video) {
    var tt = video && video.textTracks;
    if (!tt) return false;
    for (var i = 0; i < tt.length; i++) {
      if (tt[i] && tt[i].mode === 'showing' && tt[i].activeCues && tt[i].activeCues.length) return true;
    }
    return false;
  }
  // jellyfin-web 10.11's subtitle offset (player menu → Subtitle offset) is a range input of
  // -30..30 s, and the typed value goes through it too (slider.value = typed: clamped). A wider
  // range on that input is all it takes: the player shifts cues by whatever offset it is given.
  var SUB_OFFSET_MAX = 300,
    SUB_STEP = '0.05';
  function widenSubtitleOffset() {
    var s = document.querySelector('.subtitleSyncSlider');
    if (s && +s.max !== SUB_OFFSET_MAX) {
      s.min = String(-SUB_OFFSET_MAX);
      s.max = String(SUB_OFFSET_MAX);
    }
    // a range input snaps its value to its step, and every offset goes through this one: at
    // jellyfin-web's 0.1 the fine tuner's 2.85 came out 2.9
    if (s && s.step !== SUB_STEP) s.step = SUB_STEP;
    if (s) addSubFine(s);
  }
  // An offset as jellyfin-web takes it: seconds within ±SUB_OFFSET_MAX, to 0.01 s (null: not a number).
  function subRound(x) {
    var n = x === null || x === '' || typeof x === 'boolean' ? NaN : Number(x);
    if (!isFinite(n)) return null;
    n = Math.max(-SUB_OFFSET_MAX, Math.min(SUB_OFFSET_MAX, n));
    return Math.round(n * 100) / 100 || 0; // (never -0)
  }
  // A Jellyfin item id as the server keys a room's offsets: 32 lowercase hex ('' when it isn't one).
  function subItemKey(id) {
    var s = String(id || '')
      .toLowerCase()
      .replace(/-/g, '');
    return /^[0-9a-f]{32}$/.test(s) ? s : '';
  }
  function subOffsetText(s) {
    return (s > 0 ? '+' : s < 0 ? '−' : '') + Math.abs(s) + ' s';
  }
  // The joined frame's {item: offset} map, kept to what this page would accept from a live frame.
  function subOffsetMap(o) {
    var out = {};
    if (!o || typeof o !== 'object') return out;
    Object.keys(o).forEach(function (k) {
      var id = subItemKey(k),
        s = subRound(o[k]);
      if (id && s !== null) out[id] = s;
    });
    return out;
  }
  function toastDurationMs(text) {
    return Math.min(9000, 4000 + 40 * String(text || '').length);
  }
  function toastShouldShow(m, me, replay) {
    return !replay && !!m && !!m.user && m.user !== me && !!String(m.text || '').trim();
  }

  // -- script errors, as telemetry (jserror rows; 2026-11-11) --
  // Whose a page error is, by the file it came from: this server's script ('room.js', ...), '' for
  // one the browser hid ("Script error." with no file: a script from another origin loaded without
  // CORS, which on a Jellyfin page is most likely ours), or null (another script's: jellyfin-web's, a
  // plugin's, or the browser's own with no file, such as ResizeObserver's loop warning).
  function errSource(filename, base, msg) {
    var f = String(filename || '');
    if (!f) return /^(Uncaught )?Script error\.?$/.test(String(msg || '')) ? '' : null;
    f = f.split(/[?#]/)[0];
    var b = String(base || '').replace(/\/+$/, '');
    if (b && f.indexOf(b + '/') === 0) return f.slice(b.length + 1).slice(0, 40);
    return null;
  }
  // a message or stack with no URL query strings (stream URLs carry api_key, copies ?t= tickets) and
  // blob: URLs shortened, at most max chars
  function cleanErrText(text, max) {
    return String(text == null ? '' : text)
      .replace(/(blob:[^\s)'"]*)/g, 'blob:')
      .replace(/\?[^\s)'"#]*/g, '')
      .replace(/[\u0000-\u001f]+/g, ' ')
      .slice(0, max || 200);
  }
  // the first stack lines that are this server's (a frame "at f (https://wp/x.js:1:2)" -> "at f (x.js:1:2)")
  function errStack(stack, base, lines) {
    var b = String(base || '').replace(/\/+$/, ''),
      out = [];
    String(stack || '')
      .split('\n')
      .slice(1)
      .forEach(function (l) {
        if (out.length < (lines || 6))
          out.push(
            l
              .trim()
              .split(b + '/')
              .join('')
          );
      });
    return cleanErrText(out.join(' | '), 600);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      errSource: errSource,
      cleanErrText: cleanErrText,
      errStack: errStack,
      rejoinLeftOut: rejoinLeftOut,
      parseRgb: parseRgb,
      firstRgb: firstRgb,
      pickAccent: pickAccent,
      pickBase: pickBase,
      subRound: subRound,
      subItemKey: subItemKey,
      subOffsetText: subOffsetText,
      subOffsetMap: subOffsetMap,
      liftAccent: liftAccent,
      themeVars: themeVars,
      contrast: contrast,
      detailsIdFrom: detailsIdFrom,
      watchTogetherFor: watchTogetherFor,
      pickGroupId: pickGroupId,
      noGroupPlan: noGroupPlan,
      pageGroupId: pageGroupId,
      syncPlayUpdate: syncPlayUpdate,
      rejoinQueuePlan: rejoinQueuePlan,
      rejoinReady: rejoinReady,
      groupPosAt: groupPosAt,
      driftDue: driftDue,
      tileTrouble: tileTrouble,
      movieVideo: movieVideo,
      clipCurve: clipCurve,
      gridLayout: gridLayout,
      rotateCams: rotateCams,
      speakerCols: speakerCols,
      callButtonView: callButtonView,
      callRoster: callRoster,
      rosterStep: rosterStep,
      stageRects: stageRects,
      moviePlaying: moviePlaying,
      photoFileName: photoFileName,
      photoStatus: photoStatus,
      effectiveLayout: effectiveLayout,
      floatPlace: floatPlace,
      floatFrac: floatFrac,
      floatWidth: floatWidth,
      chatWidth: chatWidth,
      chatHeight: chatHeight,
      newMsgLabel: newMsgLabel,
      reactionView: reactionView,
      tokenizeEmotes: tokenizeEmotes,
      filterEmotes: filterEmotes,
      deriveWsUrl: deriveWsUrl,
      emoteChangeLines: emoteChangeLines,
      groupEmoteStacks: groupEmoteStacks,
      currentWord: currentWord,
      emoteSuggestions: emoteSuggestions,
      emoticonToken: emoticonToken,
      emoticonList: emoticonList,
      emoticonAcItems: emoticonAcItems,
      formatPlaybackPos: formatPlaybackPos,
      playbackEventLine: playbackEventLine,
      planPlaybackLine: planPlaybackLine,
      mentionsMe: mentionsMe,
      mentionToken: mentionToken,
      shouldGroupMessage: shouldGroupMessage,
      splitLink: splitLink,
      pushRecent: pushRecent,
      isEmoteOnly: isEmoteOnly,
      wheelSteps: wheelSteps,
      parseCommand: parseCommand,
      displayName: displayName,
      parseColor: parseColor,
      validColor: validColor,
      colorSwatches: colorSwatches,
      colorForUser: colorForUser,
      replyExcerpt: replyExcerpt,
      cutCodePoints: cutCodePoints,
      cleanNick: cleanNick,
      isAdminUser: isAdminUser,
      formatEpisode: formatEpisode,
      typingLabel: typingLabel,
      isDashboardRoute: isDashboardRoute,
      snapScale: snapScale,
      stickerCost: stickerCost,
      contentRect: contentRect,
      stickerBox: stickerBox,
      stickerFrac: stickerFrac,
      toastDurationMs: toastDurationMs,
      toastShouldShow: toastShouldShow,
      nativeCueShowing: nativeCueShowing
    };
  }
  if (typeof window === 'undefined') return; // node import stops here

  function ownScriptBase() {
    try {
      var s = document.currentScript;
      var src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/chat-overlay\.js(\?|$)/.test(all[i].src)) {
            src = all[i].src;
            break;
          }
        }
      }
      return src ? src.replace(/\/[^\/]*(\?.*)?$/, '') : '';
    } catch (e) {
      return '';
    }
  }
  // One-shot: emote maps used to be cached in localStorage for 6 hours, and that cache was
  // exactly the staleness the server-side refresh removes. Purge whatever older versions
  // of the overlay left behind so it doesn't sit in browsers forever.
  var BASE = (window.__WATCHPARTY_BASE || ownScriptBase() || location.origin).replace(/\/+$/, '');
  var WS_URL = deriveWsUrl(BASE);
  window.__wpBase = BASE; // call.js loads the voice-isolation worklet/wasm from here
  // Within 40px of the end counts as "following along": new rows keep it pinned there.
  function nearBottom(box) {
    return box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  }
  var MAX_MSG_ROWS = 400; // cap on .wp-msg rows kept in the DOM/rowsById
  var GROUP_GAP_SEC = 300; // same author inside 5 min renders as one block
  var RECENT_CAP = 16; // emotes remembered for the picker's "Recent" row
  var PAUSE_HOLD_MS = 1200; // a pause undone this fast is churn, not an event
  var SEEK_SETTLE_MS = 800; // scrub debounce before a jump is announced
  var SYNC_SEEK_MS = 1500; // a seek this close to a pause/play is SyncPlay lining everyone up
  var COALESCE_MS = 12000; // same-kind playback lines inside this window fold into one

  // ---- browser state ----
  // Two parts of this file (window.__wpOverlayApp, O): overlay-call.js (the call's UI) and
  // overlay-stickers.js, loaded beside it, in order, before start()'s second half. State a part
  // changes lives on O; a part reads the core's helpers once (they're in place before it loads) and
  // the core calls the parts through O, which only happens after they're in.
  var O = (window.__wpOverlayApp = {});
  // call / stk: what only overlay-call.js / overlay-stickers.js keep (they fill them in)
  var state = {
    call: {},
    stk: {},
    groupId: null,
    ws: null,
    user: null,
    nick: '',
    color: '',
    admin: false, // a Jellyfin administrator: Settings links to /admin (checkAdmin)
    setTab: 'general', // the Settings tab shown (setTab)
    setTabInCall: false, // Settings have opened during this call (its first opening shows the Call tab)
    present: [],
    open: false,
    unread: 0,
    newInPanel: 0,
    emoteRev: 0,
    emoteMapLoaded: false,
    emoteFetching: false,
    emotePending: false,
    reactionSet: [],
    rowsById: {},
    msgRowCount: 0,
    backoff: 1000,
    panel: null,
    btn: null,
    emoteMap: {},
    allGrids: {},
    acItems: [],
    acIndex: -1,
    recentEmotes: [],
    lastMsgMeta: null,
    dividerShown: false,
    replyTo: null,
    typingActive: false,
    lastTypingSent: 0,
    typingTimer: null,
    nowPlaying: null,
    subOffsets: {}, // item id -> the room's subtitle offset (s) for it
    stickers: {},
    fx: null,
    tray: null,
    stkDrag: null,
    rj: null,
    spQueueAt: 0,
    unloading: false,
    spd: null,
    reloadPage: function () {
      location.reload();
    }
  }; // a seam for the harness

  function api() {
    return window.ApiClient;
  }
  // The page this runs in: window.__wpHost, which every module here reads at call time. kind 'room':
  // watchparty's own party room page (spec 2026-10-30 §7), where room.js set it before loading this
  // file, with who's signed in (user, token: its own Quick Connect sign-in) and a pause() that goes
  // through the room's timeline. There: no SyncPlay, no host theme, no jellyfin-web slider, no __jfPM;
  // the room page narrates playback itself (window.__wpNotice), so no <video> is hooked here.
  // kind 'jellyfin': jellyfin-web, set here before any sibling module loads.
  //   group()      the party (SyncPlay group / room:<id>) this page is in, or null
  //   apiClient()  the Jellyfin client it signs in with (jellyfin-web's ApiClient; the room's own few calls)
  //   nowItem()    what its player is playing, null for nothing; undefined: nobody here can tell
  //   stream()     the stream's speed {pipeBps(), contentBps()} (abr-lite's __wpAbr), or null
  //   socket()     (a room only) a WebSocket-shaped channel on the page's own socket, for connect()
  if (!window.__wpHost)
    window.__wpHost = {
      kind: 'jellyfin',
      group: function () {
        return state.groupId || null;
      },
      apiClient: function () {
        return window.ApiClient || null;
      },
      // local-copy.js knows it from jellyfin-web's PlaybackInfo request
      nowItem: function () {
        var lc = window.__wpLocalCopy;
        return lc && lc.nowItem ? lc.nowItem() : undefined;
      },
      stream: function () {
        return window.__wpAbr || null;
      }
    };
  function host() {
    return window.__wpHost;
  }
  function room() {
    return host().kind === 'room' ? host() : null;
  }
  function hostNowItem() {
    try {
      return host().nowItem();
    } catch (e) {
      return null;
    }
  }

  function currentUser() {
    if (room()) {
      try {
        return Promise.resolve(room().user() || null);
      } catch (e) {
        return Promise.resolve(null);
      }
    }
    try {
      var a = api();
      if (a && a._currentUser && a._currentUser.Name) return Promise.resolve(a._currentUser.Name);
      if (a && a.getCurrentUser)
        return a.getCurrentUser().then(function (u) {
          return u && u.Name;
        });
    } catch (e) {}
    try {
      var creds = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
      var srv = (creds.Servers || [])[0] || {};
      return Promise.resolve(srv.UserId ? srv.UserName || null : null);
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function fetchGroups() {
    var a = api();
    if (!a) return Promise.resolve([]);
    try {
      // null = we couldn't ask (NOT "no group": that would end the call on a network blip)
      return a.getJSON(a.getUrl('SyncPlay/List')).then(
        function (g) {
          return Array.isArray(g) ? g : null;
        },
        function () {
          return null;
        }
      );
    } catch (e) {
      return Promise.resolve(null);
    }
  }
  // ---- this page's own SyncPlay group (see pageGroupId) ----
  // jellyfin-web 10.11 joins a group only from its menu, and the server never re-sends GroupJoined
  // to a page that connects (its SyncPlayManager has no such handler), so a page is outside
  // SyncPlay until a GroupJoined comes over its own socket: ApiClient's 'message' event, the feed
  // jellyfin-web's ServerNotifications hands to its SyncPlay manager. Hooked before that socket
  // opened (measured 2026-10-10: the overlay starts ~150 ms before it), nothing was missed; hooked
  // later, the page stays unknown (by account) until a join or leave comes. The tab's group is
  // carried in sessionStorage so a reload keeps the party (the call rejoins 4-10 s after it),
  // like call.js's rejoin mark; Jellyfin itself drops the page out of the group on a reload,
  // and rjStart puts it back. A hook that hears nothing (not even the ForceKeepAlive every
  // socket starts with) in SP_PROVE_MS vouches for nothing: by account.
  var SP_KEY = 'wp_sp_group',
    SP_PROVE_MS = 30000;
  var SP_EVENTS = ['message', 'websocketclose', 'websocketopen'];
  function hookSyncPlay() {
    var a = api(),
      ev = window.Events;
    if (!a || a === state.spApi || !ev || typeof ev.on !== 'function') return;
    if (state.spApi && state.spOn && typeof ev.off === 'function') {
      SP_EVENTS.forEach(function (t) {
        try {
          ev.off(state.spApi, t, state.spOn[t]);
        } catch (e) {}
      });
    }
    var early = false,
      carried = null;
    try {
      early = typeof a.isWebSocketOpen === 'function' && !a.isWebSocketOpen();
    } catch (e) {}
    try {
      carried = sessionStorage.getItem(SP_KEY);
    } catch (e) {}
    state.spApi = a;
    state.spAt = Date.now();
    state.spLive = false;
    state.spGroup = early ? carried || null : undefined;
    state.spOn = {
      message: function (e, msg) {
        state.spLive = true;
        rjOnMessage(msg);
        spdOnMessage(msg);
        var g = syncPlayUpdate(msg);
        if (g === undefined) return;
        // the answer a page that is on its way back gets (rjStart): not a leave
        if (g === null && state.rj && msg.Data.Type === 'NotInGroup') return;
        state.spGroup = g;
        try {
          if (g) sessionStorage.setItem(SP_KEY, g);
          else sessionStorage.removeItem(SP_KEY);
        } catch (x) {}
        tick(); // show / hide the party now, not at the next poll
      },
      websocketclose: function () {
        if (state.unloading) return; // a reload or a closed tab: rjResume's mark
        if (state.rj) {
          state.rj.step = 'socket';
          rjLater(state.rj.backoff);
          return;
        }
        if (state.spGroup) rjStart(state.spGroup, 'socket');
      },
      websocketopen: function () {
        var r = state.rj;
        if (r && r.step === 'socket') {
          r.step = 'check';
          rjLater(RJ_SETTLE_SOCKET_MS);
        }
      }
    };
    try {
      SP_EVENTS.forEach(function (t) {
        ev.on(a, t, state.spOn[t]);
      });
    } catch (e) {
      state.spApi = null;
      return;
    }
    rjWrapApi(a);
    rjResume();
  }

  // ---- back into the SyncPlay group after the page drops out of it ----
  // Jellyfin 10.11 ends a session the moment its socket closes, and that takes it out of its
  // SyncPlay group ("X has left the group" for everyone else). jellyfin-web never reopens a
  // dropped socket (only at sign-in, or when a hidden tab comes back) and never rejoins, so a
  // ~90 s network blip left a viewer playing on, unsynced, until they reloaded and picked the
  // group again (2026-10-10 23:22); a reload drops the page out the same way. The page's group is
  // the target: reopen the socket, make sure the server really dropped us, join, and get the
  // server its Ready even when jellyfin-web ignores the queue it is sent (rejoinQueuePlan).
  // state.rj = {group, why: 'socket'|'reload', since, step, backoff, tries, out, plan, baseline}.
  //   socket -> (open) check -> [probe ->] join -> joined -> (queue) settle -> done
  var RJ_KEY = 'wp_sp_rejoin',
    RJ_RELOAD_KEY = 'wp_sp_rejoin_reload';
  var RJ_MARK_MS = 120000; // a reload rejoins only if the page went away this recently
  var RJ_MAX_MS = 300000; // then give up and say so
  var RJ_SETTLE_SOCKET_MS = 1500; // after the socket opens, before asking (the server attaches it)
  var RJ_JOIN_MS = 8000; // per join attempt (3 attempts)
  var RJ_PROBE_MS = 4000; // for the NotInGroup a session outside any group gets
  var RJ_QUEUE_MS = 5000; // GroupJoined -> its PlayQueue
  var RJ_SETTLE_MS = 45000; // the queue -> a Ready or the group's next command; jellyfin-web
  // gives its own start 30 s before it halts
  var RJ_RELOAD_GAP_MS = 600000; // at most one rescue reload per tab per 10 min
  var RJ_HALT_LINE =
    'Jellyfin stopped your player because the episode took too long to load. To catch up, ' +
    'open the SyncPlay menu and choose “Resume local playback”.';
  var RJ_FAIL_LINE = 'Couldn’t get back into the SyncPlay group. Pick it again from Jellyfin’s SyncPlay menu.';
  function sameGroup(a, b) {
    return !!a && !!b && String(a).replace(/-/g, '').toLowerCase() === String(b).replace(/-/g, '').toLowerCase();
  }
  function findGroup(groups, id) {
    for (var i = 0; Array.isArray(groups) && i < groups.length; i++)
      if (groups[i] && sameGroup(groups[i].GroupId, id)) return groups[i];
    return null;
  }
  function rjStart(group, why) {
    if (!group || (state.rj && sameGroup(state.rj.group, group))) return;
    rjEnd(null);
    state.rj = {
      group: group,
      why: why,
      since: Date.now(),
      step: 'socket',
      backoff: 1000,
      tries: 0,
      out: false,
      plan: '',
      baseline: 0,
      timer: null,
      own: false
    };
    rjLater(1000);
  }
  function rjLater(ms) {
    var r = state.rj;
    if (!r) return;
    clearTimeout(r.timer);
    r.timer = setTimeout(rjStep, ms);
  }
  function rjEnd(outcome, line) {
    var r = state.rj;
    if (!r) return;
    clearTimeout(r.timer);
    state.rj = null;
    if (rejoinLeftOut(outcome, r.step)) {
      // (NotInGroup was held back while it tried)
      state.spGroup = null;
      try {
        sessionStorage.removeItem(SP_KEY);
      } catch (e) {}
    }
    if (outcome) rjReport(r, outcome);
    if (line) notice(line);
  }
  function rjStep() {
    var r = state.rj,
      a = api();
    if (!r) return;
    if (Date.now() - r.since > RJ_MAX_MS) {
      rjEnd('gave-up', RJ_FAIL_LINE);
      return;
    }
    if (!a) {
      rjLater(1000);
      return;
    }
    if (r.step === 'socket') {
      var open = false;
      try {
        open = a.isWebSocketOpen();
      } catch (e) {}
      if (open) {
        r.step = 'check';
        rjLater(r.why === 'reload' ? 3000 : RJ_SETTLE_SOCKET_MS);
        return;
      }
      // a reloaded page opens its own once signed in; before that there may be no token yet
      if (r.why !== 'reload' || Date.now() - r.since > 10000) {
        try {
          a.ensureWebSocket();
        } catch (e) {}
      }
      // a failed attempt is one refused connection: try every 5 s at most, so a viewer is
      // back within seconds of their network (a 15 s cap cost ~12 s in rejoin.js)
      r.backoff = Math.min(r.backoff * 2, 5000);
      rjLater(r.backoff);
    } else if (r.step === 'check') {
      r.step = 'asking';
      fetchGroups().then(function (groups) {
        if (state.rj !== r || r.step !== 'asking') return;
        r.step = 'check';
        if (groups === null) {
          rjLater(3000);
          return;
        }
        var g = findGroup(groups, r.group);
        if (!g) {
          rjEnd('gone');
          return;
        }
        // Listed under our account: another tab on this device may have kept the session (and
        // its membership). Ask: a session in no group answers a ping with NotInGroup. A Join
        // from a session still in the group would pause everyone for nothing.
        if (!r.out && Array.isArray(g.Participants) && state.user && g.Participants.indexOf(state.user) !== -1) {
          r.step = 'probe';
          try {
            a.sendSyncPlayPing({ Ping: 100 });
          } catch (e) {}
          rjLater(RJ_PROBE_MS);
        } else rjJoin(r, a);
      });
    } else if (r.step === 'probe') {
      rjEnd('still-in');
    } else if (r.step === 'join') {
      if (r.tries < 3) rjJoin(r, a);
      else rjEnd('gave-up', RJ_FAIL_LINE);
    } else if (r.step === 'joined') {
      rjEnd('synced'); // joined, and no queue came: the group plays nothing
    } else if (r.step === 'settle') {
      rjReload(r, 'stuck');
    }
  }
  function rjJoin(r, a) {
    r.step = 'join';
    r.tries++;
    r.baseline = state.spQueueAt || 0;
    try {
      a.joinSyncPlayGroup({ GroupId: r.group });
    } catch (e) {}
    rjLater(RJ_JOIN_MS);
  }
  // Every SyncPlay frame on the page's socket, before jellyfin-web's own handling matters.
  function rjOnMessage(msg) {
    var d = msg && msg.Data,
      r = state.rj;
    if (!d) return;
    if (msg.MessageType === 'SyncPlayGroupUpdate') {
      if (d.Type === 'PlayQueue' && d.Data) {
        if (r && r.step === 'joined') rjQueue(r, d.Data);
        var t = Date.parse(d.Data.LastUpdate);
        if (t > (state.spQueueAt || 0)) state.spQueueAt = t; // what jellyfin-web's QueueCore holds
        return;
      }
      if (!r) return;
      if (d.Type === 'NotInGroup') {
        r.out = true;
        if (r.step === 'probe') rjJoin(r, api());
      } else if (d.Type === 'GroupJoined') {
        var gid = (d.Data && d.Data.GroupId) || d.GroupId;
        if (!sameGroup(gid, r.group)) {
          rjEnd('other');
          return;
        } // they picked another group
        r.step = 'joined';
        rjLater(RJ_QUEUE_MS);
        notice(
          'Rejoined the SyncPlay group after ' + (r.why === 'reload' ? 'the page reloaded.' : 'the connection dropped.')
        );
      } else if (d.Type === 'GroupLeft') {
        rjEnd('left');
      } else if (d.Type === 'GroupDoesNotExist') {
        rjEnd('gone');
      } else if (d.Type === 'JoinGroupDenied' || d.Type === 'LibraryAccessDenied') {
        rjEnd('denied', RJ_FAIL_LINE);
      }
    } else if (
      msg.MessageType === 'SyncPlayCommand' &&
      r &&
      r.step === 'settle' &&
      (d.Command === 'Unpause' || d.Command === 'Pause')
    ) {
      rjEnd('synced'); // the group moved on with this page in it
    }
  }
  // The queue a fresh member is sent: who brings this page's player along (rejoinQueuePlan)
  function rjQueue(r, q) {
    var v = movieVideo(),
      live = !!(v && v.currentSrc && !v.ended && v.readyState >= 1);
    r.plan = rejoinQueuePlan(q, r.baseline, live);
    if (r.plan === 'none') {
      rjEnd('synced');
      return;
    }
    if (r.plan === 'reload') {
      rjReload(r, 'idle');
      return;
    }
    if (r.plan === 'ready') {
      try {
        v.pause();
      } catch (e) {} // local: only jellyfin-web's own calls become group requests
      r.own = true;
      try {
        api().requestSyncPlayReady(rejoinReady(q, v.currentTime, Date.now()));
      } catch (e) {}
      r.own = false;
    }
    r.step = 'settle';
    rjLater(RJ_SETTLE_MS);
  }
  // A fresh page has a QueueCore that never saw this queue: reload and let rjResume rejoin.
  function rjReload(r, why) {
    var last = 0;
    try {
      last = Number(sessionStorage.getItem(RJ_RELOAD_KEY)) || 0;
    } catch (e) {}
    if (Date.now() - last < RJ_RELOAD_GAP_MS) {
      rjEnd('gave-up', RJ_FAIL_LINE);
      return;
    }
    try {
      sessionStorage.setItem(RJ_RELOAD_KEY, String(Date.now()));
      sessionStorage.setItem(RJ_KEY, JSON.stringify({ group: r.group, t: Date.now() }));
    } catch (e) {
      rjEnd('gave-up', RJ_FAIL_LINE);
      return;
    }
    if (!r.plan) r.plan = why;
    rjEnd('reload');
    state.reloadPage();
  }
  // jellyfin-web's own SyncPlay calls, seen on the way out: a deliberate leave (its GroupLeft can
  // be lost with the socket), its Ready (it brought its player along), and a halt (its start
  // timed out: it stopped the player and stopped following the group).
  function rjWrapApi(a) {
    if (a.__wpRj) return;
    a.__wpRj = true;
    function wrap(name, see) {
      var f = a[name];
      if (typeof f !== 'function') return;
      a[name] = function () {
        try {
          see.apply(null, arguments);
        } catch (e) {}
        return f.apply(this, arguments);
      };
    }
    wrap('leaveSyncPlayGroup', function () {
      // the menu's "Leave group"
      rjEnd('left');
      state.spGroup = null;
      try {
        sessionStorage.removeItem(SP_KEY);
      } catch (e) {}
    });
    wrap('requestSyncPlayReady', function () {
      var r = state.rj;
      if (r && !r.own && r.step === 'settle') rjEnd('synced');
    });
    wrap('requestSyncPlaySetIgnoreWait', function (req) {
      spd().ignoreWait = !!(req && req.IgnoreWait); // not following the group: no drift fixes
      var r = state.rj;
      if (r && req && req.IgnoreWait === true && (r.step === 'settle' || r.step === 'joined'))
        rjEnd('halt', RJ_HALT_LINE);
    });
  }
  // A page that went away in a group (pagehide mark, or a rescue reload) rejoins it.
  function rjResume() {
    var mark = null;
    try {
      mark = JSON.parse(sessionStorage.getItem(RJ_KEY) || 'null');
      sessionStorage.removeItem(RJ_KEY);
    } catch (e) {}
    var age = mark && typeof mark.t === 'number' ? Date.now() - mark.t : -1;
    if (mark && mark.group && age >= 0 && age <= RJ_MARK_MS) rjStart(mark.group, 'reload');
  }
  function rjReport(r, outcome) {
    var body = JSON.stringify({
      type: 'syncplay',
      action: outcome,
      reason: r.why + (r.plan ? '/' + r.plan : ''),
      durationMs: Date.now() - r.since,
      user: state.user || ''
    });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(BASE + '/telemetry', body)) return;
    } catch (e) {}
    try {
      fetch(BASE + '/telemetry', { method: 'POST', body: body, keepalive: true });
    } catch (e) {}
  }
  // ---- back in step when the group never heard this page fall behind ----
  // A member whose player runs dry reports Buffering and the group waits for it. When that one POST
  // is lost (a network change mid-outage: rejoin.js 2b, 2026-11-01), Jellyfin keeps the group Playing
  // and the page plays on 40+ s behind with nothing to bring it back: it's still in the group (no
  // rejoin) and jellyfin-web's own sync correction is off by default. The page knows where the group
  // is from its last command (the position at When, server time; EmittedAt gives the clock) and
  // tells the server what it missed: Buffering, then a Ready at its real position -- what reached
  // the server in the runs that recovered (it then holds the others until this page catches up).
  // (a second 'resync' row within minutes of the first = the first didn't take)
  var SPD = { tickMs: 2000, windowMs: 10000, minS: 8, wobbleS: 3, graceMs: 20000, coolMs: 120000 };
  function spd() {
    return (
      state.spd ||
      (state.spd = {
        pos: 0,
        when: 0,
        playing: false,
        item: '',
        offs: [],
        state: '',
        stateAt: 0,
        samples: [],
        lastFix: 0,
        ignoreWait: false
      })
    );
  }
  // server clock minus ours (ms): a command's EmittedAt is at most its transit before its arrival,
  // so the largest of the recent ones is the closest
  function spdOffset(s) {
    return s.offs.length ? Math.max.apply(null, s.offs) : 0;
  }
  function spdOnMessage(msg) {
    var d = msg && msg.Data,
      s = spd(),
      now = Date.now();
    if (!d) return;
    if (msg.MessageType === 'SyncPlayCommand') {
      var emitted = Date.parse(d.EmittedAt);
      if (emitted === emitted) {
        s.offs.push(emitted - now);
        if (s.offs.length > 8) s.offs.shift();
      }
      var when = Date.parse(d.When);
      s.pos = (Number(d.PositionTicks) || 0) / 1e7;
      s.when = when === when ? when : 0;
      s.playing = d.Command === 'Unpause';
      s.item = d.PlaylistItemId || s.item;
      s.samples = [];
    } else if (msg.MessageType === 'SyncPlayGroupUpdate') {
      // a state change can come without a command for this page (2b: the group's new Unpause went to
      // the others only): the timeline is unknown until the next command
      if (d.Type === 'StateUpdate' && d.Data) {
        s.state = String(d.Data.State || '').toLowerCase();
        s.stateAt = now;
        s.samples = [];
        s.playing = false;
      } else if (
        d.Type === 'GroupJoined' ||
        d.Type === 'GroupLeft' ||
        d.Type === 'NotInGroup' ||
        d.Type === 'PlayQueue'
      ) {
        s.samples = [];
        s.stateAt = now;
        if (d.Type !== 'PlayQueue') {
          s.state = '';
          s.playing = false;
          s.ignoreWait = false;
        }
      }
    }
  }
  function spdReport(action, reason, ms) {
    var body = JSON.stringify({
      type: 'syncplay',
      action: action,
      reason: reason,
      durationMs: Math.round(ms),
      user: state.user || ''
    });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(BASE + '/telemetry', body)) return;
    } catch (e) {}
    try {
      fetch(BASE + '/telemetry', { method: 'POST', body: body, keepalive: true });
    } catch (e) {}
  }
  // How far this page is from the group now (s, + = behind), or null when that isn't a fair question:
  // not in a group (or on its way back in), the group not playing or still before its start, this
  // page paused, seeking or short of data, or not following the group.
  function spdDrift(s, v) {
    if (!state.spGroup || state.rj || s.ignoreWait || s.state !== 'playing' || !s.playing || !s.item) return null;
    if (!v || v.paused || v.seeking || v.ended || v.readyState < 3) return null;
    var srv = Date.now() + spdOffset(s);
    if (srv < s.when + 3000) return null;
    var d = groupPosAt(s, srv) - v.currentTime;
    return Math.abs(d) < 3600 ? d : null;
  }
  function spdTick() {
    var s = state.spd,
      v = movieVideo(),
      a = api(),
      now = Date.now();
    if (!s || !a) return;
    var d = spdDrift(s, v);
    if (d === null) {
      s.samples = [];
      return;
    }
    s.samples.push({ t: now, d: d });
    while (s.samples.length > 1 && now - s.samples[1].t >= SPD.windowMs) s.samples.shift();
    if (now - s.lastFix < SPD.coolMs) return;
    var due = driftDue(s.samples, now, now - s.stateAt, SPD);
    if (due === null || typeof a.requestSyncPlayBuffering !== 'function') return;
    s.lastFix = now;
    s.samples = [];
    var req = function () {
      return {
        When: new Date(Date.now() + spdOffset(s)).toISOString(),
        PositionTicks: Math.max(0, Math.round(v.currentTime * 1e7)),
        IsPlaying: !v.paused,
        PlaylistItemId: s.item
      };
    };
    try {
      a.requestSyncPlayBuffering(req());
    } catch (e) {}
    setTimeout(function () {
      try {
        a.requestSyncPlayReady(req());
      } catch (e) {}
    }, 1000);
    var secs = Math.round(Math.abs(due)),
      why = due > 0 ? 'behind' : 'ahead';
    spdReport('resync', why, Math.abs(due) * 1000);
    notice(
      'You were ' + secs + ' s ' + (due > 0 ? 'behind' : 'ahead of') + ' the group: getting back in step.',
      null,
      'timer'
    );
  }
  setInterval(spdTick, SPD.tickMs);

  // Only the browser's own pagehide (see call.js: jellyfin-web fires a bubbling one at every
  // in-app navigation). The page's sockets close right after it: not a drop to chase here,
  // but a page that was in a group leaves a mark for the reloaded one.
  window.addEventListener('pagehide', function (e) {
    if (e.target !== document || (typeof PageTransitionEvent === 'function' && !(e instanceof PageTransitionEvent)))
      return;
    state.unloading = true;
    var g = (state.rj && state.rj.group) || state.spGroup;
    if (g) {
      try {
        sessionStorage.setItem(RJ_KEY, JSON.stringify({ group: g, t: Date.now() }));
      } catch (x) {}
    }
  });
  window.addEventListener('pageshow', function (e) {
    if (e.target === document) state.unloading = false;
  });
  function pageGroup() {
    hookSyncPlay();
    if (!state.spApi || (!state.spLive && Date.now() - state.spAt > SP_PROVE_MS)) return undefined;
    return state.spGroup;
  }
  // What's playing, for the episode label on a sent message. From the local player
  // (window.__jfPM, the patched jellyfin-web's playbackManager): no network at all. Only
  // without it do we ask the server — and then at most once a minute: a PLAYING session in
  // /Sessions is ~670 KB (full media sources, chapters, queue; measured 2026-09-28), which the
  // old every-4-s poll pulled continuously (~275 kbps per viewer, all party long).
  var NOW_PLAYING_API_MS = 60000;
  function localNowPlaying() {
    var pm = window.__jfPM;
    if (!pm) return null;
    try {
      var it = pm.currentItem(pm.getCurrentPlayer());
      if (!it) return null;
      return { season: it.ParentIndexNumber, episode: it.IndexNumber, title: it.Name || '' };
    } catch (e) {
      return null;
    }
  }
  function refreshNowPlaying() {
    var np = localNowPlaying();
    if (np || window.__jfPM) {
      if (np) state.nowPlaying = np;
      return;
    }
    // without __jfPM (a party copy, a direct play, a reload): the page knows the item (local-copy.js
    // from jellyfin-web's PlaybackInfo request; the room page) -- no /Sessions at all
    var it = hostNowItem();
    if (it !== undefined) {
      if (it) state.nowPlaying = { season: it.ParentIndexNumber, episode: it.IndexNumber, title: it.Name || '' };
      return;
    }
    var now = Date.now();
    if (state.nowPlayingAt && now - state.nowPlayingAt < NOW_PLAYING_API_MS) return;
    state.nowPlayingAt = now;
    // keep-last: a transient null (API hiccup mid-buffer) shouldn't blank the label
    fetchNowPlaying().then(function (x) {
      if (x) state.nowPlaying = x;
    });
  }
  function fetchNowPlaying() {
    var a = api();
    if (!a || !a.getSessions || !a.deviceId) return Promise.resolve(null);
    var dev;
    try {
      dev = a.deviceId();
    } catch (e) {
      dev = null;
    }
    try {
      return a
        .getSessions({ DeviceId: dev })
        .then(function (sessions) {
          var list = Array.isArray(sessions) ? sessions : [];
          var s = null,
            i;
          for (i = 0; i < list.length; i++) {
            if (list[i] && list[i].DeviceId === dev && list[i].NowPlayingItem) {
              s = list[i];
              break;
            }
          }
          if (!s)
            for (i = 0; i < list.length; i++) {
              if (list[i] && list[i].NowPlayingItem) {
                s = list[i];
                break;
              }
            }
          if (!s || !s.NowPlayingItem) return null;
          var it = s.NowPlayingItem;
          return { season: it.ParentIndexNumber, episode: it.IndexNumber, title: it.Name || '' };
        })
        .catch(function () {
          return null;
        });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  // ---- UI ----
  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; // cap ~5 lines, then scroll
  }
  function currentVideoPos() {
    try {
      var v = movieVideo();
      if (v && isFinite(v.currentTime)) return Math.floor(v.currentTime);
    } catch (e) {}
    return null;
  }
  function currentMediaTitle() {
    try {
      var md = navigator.mediaSession && navigator.mediaSession.metadata;
      return md && md.title ? String(md.title) : '';
    } catch (e) {
      return '';
    }
  }

  // Local, unattributed system lines that log playback state changes for the room — never
  // sent over the WebSocket. Hooked once per <video> element (it can outlive group membership).
  //
  // Everything here exists to keep a burst of raw <video> events from becoming a wall of
  // notices. Three defences, in order of how much they matter:
  //   1. same-kind lines inside COALESCE_MS overwrite the notice still showing instead of stacking
  //      (scrubbing the timeline shows ONE "jumped to …" that keeps updating);
  //   2. a pause is held for PAUSE_HOLD_MS and cancelled outright if playback resumes inside
  //      it — SyncPlay corrections and buffering pause→seek→play, and none of that is an
  //      event a viewer wants narrated;
  //   3. seeks debounce for SEEK_SETTLE_MS so one drag is one announcement.
  function hookVideo() {
    if (!state.groupId || !state.panel) return;
    var v = movieVideo();
    if (!v || v.dataset.wpHooked) return;
    v.dataset.wpHooked = '1';
    var pb = {
      hookedAt: Date.now(),
      lastAnnounceKind: null,
      lastAnnounceAt: null,
      key: null,
      pauseTimer: null,
      seekTimer: null,
      toggleAt: 0,
      loading: false
    };
    function announce(kind, pos) {
      if (!state.groupId) return;
      var now = Date.now();
      var line = playbackEventLine(kind, pos, now, pb);
      if (!line) return;
      var plan = planPlaybackLine(kind, now, { kind: pb.lastAnnounceKind, at: pb.lastAnnounceAt }, COALESCE_MS);
      // a replace folds into the notice still showing (once it has gone, a new one pops up)
      pb.key = notice(line, plan.op === 'replace' ? pb.key : null);
      pb.lastAnnounceKind = kind;
      pb.lastAnnounceAt = now;
    }
    // Jellyfin reuses this <video> for the next episode: what was pending belongs to the old item
    // (it printed "paused at 0:00" at every episode change), and the new item's first play is its
    // start, not a resume ("resumed at 0:00").
    v.addEventListener('loadstart', function () {
      if (pb.pauseTimer) {
        clearTimeout(pb.pauseTimer);
        pb.pauseTimer = null;
      }
      if (pb.seekTimer) {
        clearTimeout(pb.seekTimer);
        pb.seekTimer = null;
      }
      pb.loading = true;
    });
    v.addEventListener('pause', function () {
      if (!state.groupId || !state.panel || pb.loading) return;
      pb.toggleAt = Date.now();
      if (pb.pauseTimer) clearTimeout(pb.pauseTimer);
      pb.pauseTimer = setTimeout(function () {
        pb.pauseTimer = null;
        announce('pause', v.currentTime); // read the position once it settles
      }, PAUSE_HOLD_MS);
    });
    v.addEventListener('play', function () {
      if (!state.groupId || !state.panel) return;
      if (pb.loading) {
        pb.loading = false;
        return;
      }
      pb.toggleAt = Date.now();
      // SyncPlay's unpause seeks everyone to the same spot, then plays: one event, the resume
      if (pb.seekTimer) {
        clearTimeout(pb.seekTimer);
        pb.seekTimer = null;
      }
      if (pb.pauseTimer) {
        // pause/play churn — say nothing at all
        clearTimeout(pb.pauseTimer);
        pb.pauseTimer = null;
        return;
      }
      announce('play', v.currentTime);
    });
    v.addEventListener('seeked', function () {
      if (!state.groupId || !state.panel || pb.loading) return;
      // ...and its pause seeks right after pausing. A seek next to a pause or a play is that
      // correction, not a jump anyone made. (playbackEventLine's 300 ms combo window never sees
      // it: the pause hold and the seek debounce sit between the two announcements.)
      if (pb.pauseTimer || Date.now() - pb.toggleAt < SYNC_SEEK_MS) return;
      if (pb.seekTimer) clearTimeout(pb.seekTimer);
      pb.seekTimer = setTimeout(function () {
        pb.seekTimer = null;
        announce('seeked', v.currentTime);
      }, SEEK_SETTLE_MS);
    });
  }
  // /nickname and /color no longer decide anything: they ask the server, and the answer
  // arrives as a `profile` frame (which also carries the server's legibility-corrected
  // color, so what you see is what everyone else sees).
  function applyNick(p, arg) {
    var n = cleanNick(arg);
    if (!sendControl({ type: 'nick', nick: n })) {
      addSystemLine(p, '— not connected; nickname not changed —');
    }
  }
  function applyColor(p, arg) {
    var raw = String(arg || '').trim();
    var hex = raw ? parseColor(raw) : '';
    if (raw && !hex) {
      addSystemLine(p, '— unknown color —');
      return;
    }
    if (!sendControl({ type: 'color', color: hex })) {
      addSystemLine(p, '— not connected; color not changed —');
    }
  }
  // The server is the only writer of nick/color. localStorage keeps a copy purely as the
  // hello-time seed, for a browser whose identity the server has not learned yet.
  function applyProfile(m, announce) {
    var prevNick = state.nick,
      prevColor = state.color;
    if (typeof m.nick === 'string') state.nick = m.nick;
    if (typeof m.color === 'string') state.color = m.color;
    try {
      if (state.nick) localStorage.setItem('wp_nick', state.nick);
      else localStorage.removeItem('wp_nick');
      if (state.color) localStorage.setItem('wp_color', state.color);
      else localStorage.removeItem('wp_color');
    } catch (e) {}
    state.nickAsked = null;
    var sp = state.setPanel;
    if (sp && sp.style.display !== 'none') {
      profileNote(sp, '');
      renderProfileControls(sp);
    }
    if (!announce || !state.panel) return;
    if (state.nick !== prevNick) {
      addSystemLine(state.panel, state.nick ? "— you're now " + state.nick + ' —' : '— nickname reset —');
    }
    if (state.color !== prevColor) {
      addSystemLine(state.panel, state.color ? '— color set —' : '— color reset —');
    }
  }
  // The panel now draws its own hairline rules on either side of a system line, so the
  // literal em-dashes the line builders wrap their text in would double up. Strip them at
  // render time and leave the (heavily tested) pure builders alone.
  function sysDisplayText(text) {
    return String(text == null ? '' : text)
      .replace(/^—\s*/, '')
      .replace(/\s*—$/, '');
  }
  // What happened in the party (who paused, renamed the room, synced subtitles, joined the call...):
  // a black pop-up at the bottom, like the copies' "Downloading ahead", not a line in the chat
  // (user 10-31). The chat keeps what answers the viewer (/help, nick, not connected, auth, reload).
  // A key folds a notice into the one still showing with that key (playback's coalescing; the
  // copies' single toast). window.__wpNotice is the stack, for local-copy.js too.
  var NOTICE_MS = 5000,
    NOTICE_MAX = 4,
    noticeSeq = 0;
  var notices = []; // the ones showing: {key, el, timer}
  function noticeBox() {
    var box = document.querySelector('.wp-notices');
    if (!box) {
      box = document.createElement('div');
      box.className = 'wp-notices';
      document.body.appendChild(box);
    }
    return box;
  }
  // icon: a Material icon's name, drawn before the text (chat-overlay.css [data-wp-icon]); none: no icon
  function notice(text, key, icon) {
    text = sysDisplayText(text);
    if (!text) return null;
    var n =
      key != null
        ? notices.filter(function (x) {
            return x.key === key;
          })[0]
        : null;
    noticeLog(!!n, key != null ? key : 'n' + (noticeSeq + 1), text, icon || '');
    if (!n) {
      n = { key: key != null ? key : 'n' + ++noticeSeq, el: document.createElement('div'), timer: null };
      n.el.className = 'wp-notice';
      noticeBox().appendChild(n.el);
      notices.push(n);
      while (notices.length > NOTICE_MAX) dropNotice(notices[0]);
    }
    n.el.textContent = text; // textContent — XSS-safe
    setIcon(n.el, icon || '');
    clearTimeout(n.timer);
    n.timer = setTimeout(function () {
      n.el.classList.add('wp-notice-out');
      n.timer = setTimeout(function () {
        dropNotice(n);
      }, 400);
    }, NOTICE_MS);
    return n.key;
  }
  // the harnesses' record (they run on compressed time: a pop-up may be gone before they look):
  // __WATCHPARTY_TEST__.notices = [{key, text, icon}], a fold updating its notice's entry
  function noticeLog(fold, key, text, icon) {
    var T = window.__WATCHPARTY_TEST__;
    if (!T) return;
    var log = (T.notices = T.notices || []);
    for (var i = log.length - 1; fold && i >= 0; i--)
      if (log[i].key === key) {
        log[i].text = text;
        log[i].icon = icon;
        return;
      }
    log.push({ key: key, text: text, icon: icon });
    if (log.length > 200) log.shift(); // (the hook object exists in production too)
  }
  // An element's icon, by name: a Material Icons ligature the stylesheet draws from the attribute
  // (before the element's text, or after it), so the text itself stays plain. '' takes it off.
  // Written only on a change: the renders that call this run about once a second.
  function setIcon(el, name, after) {
    var attr = after ? 'data-wp-icon-after' : 'data-wp-icon';
    if (!el || (el.getAttribute(attr) || '') === (name || '')) return;
    if (name) el.setAttribute(attr, name);
    else el.removeAttribute(attr);
  }
  function dropNotice(n) {
    clearTimeout(n.timer);
    notices = notices.filter(function (x) {
      return x !== n;
    });
    if (n.el.parentNode) n.el.parentNode.removeChild(n.el);
  }
  window.__wpNotice = { show: notice };
  function addSystemLine(p, text) {
    var box = p && p.querySelector('[data-wp="msgs"]');
    if (!box) return null;
    var atBottom = nearBottom(box);
    var row = document.createElement('div');
    row.className = 'wp-sys';
    var t = document.createElement('span');
    t.className = 'wp-sys-t'; // the flanking hairlines are ::before/::after on the row
    t.textContent = sysDisplayText(text); // textContent — XSS-safe
    row.appendChild(t);
    box.appendChild(row);
    state.msgRowCount++;
    state.lastMsgMeta = null; // a system line breaks an author's message block
    trimMsgRows(box);
    if (atBottom) box.scrollTop = box.scrollHeight;
    return row;
  }
  // The server's build (a hash of the files it serves): the first one seen is the code this tab
  // runs. jellyfin-web never reloads the page, so after a deploy the reconnect's joined says
  // another -- then a line in the chat offers the reload (after the history: joined clears it).
  function noteBuild(b) {
    if (typeof b !== 'string' || !b) return;
    if (!state.build) {
      state.build = b;
      return;
    }
    if (b !== state.build) staleReport(b);
    if (b === state.build || !state.panel || state.panel.querySelector('[data-wp="reload"]')) return; // (joined + config.json: one line)
    var row = addSystemLine(state.panel, 'Watch party was updated — reload this page for the new version.');
    if (!row) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wp-sys-reload';
    btn.textContent = 'Reload';
    btn.setAttribute('data-wp', 'reload');
    btn.addEventListener('click', function () {
      location.reload();
    });
    row.querySelector('.wp-sys-t').appendChild(btn);
  }
  // "New messages" rule marking where you left off. Placed above the first message that
  // arrives while the panel is closed, and cleared once you've engaged again (closed the
  // panel, sent something, or rejoined) so the next batch gets a fresh one.
  function addDivider(box) {
    var row = document.createElement('div');
    row.className = 'wp-divider';
    row.textContent = 'New messages'; // textContent — XSS-safe
    box.appendChild(row);
    state.dividerShown = true;
  }
  function clearDivider() {
    var box = state.panel && state.panel.querySelector('[data-wp="msgs"]');
    if (box) {
      var olds = box.querySelectorAll('.wp-divider');
      for (var i = 0; i < olds.length; i++) {
        if (olds[i].parentNode) olds[i].parentNode.removeChild(olds[i]);
      }
    }
    state.dividerShown = false;
  }
  // Keep the message box bounded: system lines count too (playback events add up over a long
  // session). rowsById entries for evicted chat rows are dropped alongside the DOM node.
  function trimMsgRows(box) {
    while (state.msgRowCount > MAX_MSG_ROWS) {
      var oldest = box.querySelector('.wp-msg, .wp-sys');
      if (!oldest) break;
      if (oldest.dataset && oldest.dataset.wpId) delete state.rowsById[oldest.dataset.wpId];
      if (oldest.parentNode) oldest.parentNode.removeChild(oldest);
      state.msgRowCount--;
    }
  }
  function sendCurrent(p) {
    var inp = p.querySelector('[data-wp="input"]');
    var text = inp.value.trim();
    if (!text) return;
    var cmd = parseCommand(text);
    if (cmd && cmd.cmd === 'nick') {
      // /nickname asks the server; a profile frame answers
      applyNick(p, cmd.arg);
      inp.value = '';
      autoGrow(inp);
      hideAc(p);
      return;
    }
    if (cmd && cmd.cmd === 'color') {
      // /color asks the server; a profile frame answers
      applyColor(p, cmd.arg);
      inp.value = '';
      autoGrow(inp);
      hideAc(p);
      return;
    }
    if (cmd && cmd.cmd === 'help') {
      // /help is local-only, never broadcast
      var helpRow = addSystemLine(
        p,
        '/nickname <name> (reset with no arg) · /color <name|#hex> (reset with no arg) · /help · '
      );
      if (helpRow) {
        // the viewers' guide (web/help.html); a new tab, so a party room's own tab stays in the room
        var helpA = document.createElement('a');
        helpA.href = BASE + '/help.html';
        helpA.target = '_blank';
        helpA.rel = 'noopener';
        helpA.textContent = 'How Watch Party works';
        helpA.style.color = 'inherit';
        helpRow.firstChild.appendChild(helpA);
      }
      inp.value = '';
      autoGrow(inp);
      hideAc(p);
      return;
    }
    if (state.ws && state.ws.readyState === 1) {
      var payload = {
        type: 'msg',
        text: text,
        pos: currentVideoPos(),
        item: formatEpisode(localNowPlaying() || state.nowPlaying) || currentMediaTitle()
      };
      if (state.replyTo) payload.replyTo = state.replyTo.id;
      state.ws.send(JSON.stringify(payload));
      cancelReply();
      inp.value = '';
      autoGrow(inp);
      hideAc(p);
      clearDivider(); // you're back in the conversation
      if (state.typingTimer) {
        clearTimeout(state.typingTimer);
        state.typingTimer = null;
      }
      sendTyping(false);
    } else {
      addSystemLine(p, '— not connected; message not sent —'); // keep the text so the user can retry
    }
  }
  function insertAtCursor(ta, text) {
    var start = ta.selectionStart != null ? ta.selectionStart : ta.value.length;
    var end = ta.selectionEnd != null ? ta.selectionEnd : ta.value.length;
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    var pos = start + text.length;
    ta.selectionStart = ta.selectionEnd = pos;
  }
  // ---- recently-used emotes (per browser) ----
  function loadRecent() {
    try {
      var v = JSON.parse(localStorage.getItem('wp_recent_emotes') || '[]');
      if (!Array.isArray(v)) return [];
      return v
        .filter(function (x) {
          return typeof x === 'string' && x;
        })
        .slice(0, RECENT_CAP);
    } catch (e) {
      return [];
    }
  }
  function noteRecent(name) {
    state.recentEmotes = pushRecent(state.recentEmotes, name, RECENT_CAP);
    try {
      localStorage.setItem('wp_recent_emotes', JSON.stringify(state.recentEmotes));
    } catch (e) {}
  }
  function insertEmote(ta, name) {
    noteRecent(name);
    insertAtCursor(ta, name + ' ');
    ta.focus();
    autoGrow(ta);
  }
  function mkEmoteHead(label) {
    var h = document.createElement('div');
    h.className = 'wp-emote-head';
    h.textContent = label;
    return h;
  }
  function mkEmoteSection(items, ta) {
    var grid = document.createElement('div');
    grid.className = 'wp-emote-grid';
    items.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wp-emote-pick';
      b.title = e.name;
      var img = document.createElement('img');
      img.className = 'wp-emote';
      img.src = e.url;
      img.alt = e.name;
      img.loading = 'lazy'; // a large 7TV set is hundreds of requests otherwise
      if (e.srcset) img.srcset = e.srcset;
      b.appendChild(img);
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        insertEmote(ta, e.name); // no re-render: the grid must not reshuffle under the cursor
      });
      grid.appendChild(b);
    });
    return grid;
  }
  // Emoticons are text, not images, so they get their own section builder — and they must
  // NOT go through insertEmote(), whose noteRecent() feeds a "Recent" row that only knows
  // how to look names up in the emote map.
  function mkEmoticonSection(items, ta) {
    var grid = document.createElement('div');
    grid.className = 'wp-emote-grid';
    items.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wp-emote-pick';
      b.title = e.name + ' · ' + e.label;
      var sp = document.createElement('span');
      sp.className = 'wp-emoji';
      sp.textContent = e.char; // textContent — XSS-safe
      b.appendChild(sp);
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        insertAtCursor(ta, e.name + ' ');
        ta.focus();
        autoGrow(ta);
      });
      grid.appendChild(b);
    });
    return grid;
  }
  // The "All emotes" grid (~1500 buttons) is built once per emote map and filtered in place:
  // rebuilt on every open and keystroke, it was the picker's whole cost. One delegated listener.
  // filterAll(cache, q) -> how many are shown.
  function allGrid(key, build) {
    var map = state.emoteMap,
      c = state.allGrids[key];
    if (c && c.map === map) return c;
    var grid = document.createElement('div'),
      items = [];
    grid.className = 'wp-emote-grid';
    filterEmotes(map, '').forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wp-emote-pick';
      b.title = e.name;
      b.setAttribute('data-name', e.name);
      var img = document.createElement('img');
      img.className = 'wp-emote';
      img.src = e.url;
      img.alt = e.name;
      img.loading = 'lazy'; // a large 7TV set is hundreds of requests otherwise
      if (e.srcset) img.srcset = e.srcset;
      b.appendChild(img);
      grid.appendChild(b);
      items.push({ lower: e.name.toLowerCase(), el: b, shown: true });
    });
    build(grid);
    return (state.allGrids[key] = { map: map, grid: grid, items: items });
  }
  function filterAll(c, q) {
    var lq = String(q || '').toLowerCase(),
      n = 0;
    for (var i = 0; i < c.items.length; i++) {
      var it = c.items[i],
        on = !lq || it.lower.indexOf(lq) !== -1;
      if (on !== it.shown) {
        it.shown = on;
        it.el.style.display = on ? '' : 'none';
      }
      if (on) n++;
    }
    return n;
  }
  function pickedName(e, root) {
    var b = e.target && e.target.closest ? e.target.closest('.wp-emote-pick') : null;
    return b && root.contains(b) ? { el: b, name: b.getAttribute('data-name') } : null;
  }
  // typing in a search box: one render once the typing pauses, not one per key
  function debounced(fn, ms) {
    var t = null;
    return function () {
      var a = arguments,
        self = this;
      clearTimeout(t);
      t = setTimeout(function () {
        fn.apply(self, a);
      }, ms);
    };
  }
  var SEARCH_DEBOUNCE_MS = 80;
  function renderEmoteGrid(panel, query) {
    var scroll = panel.querySelector('[data-wp="emotescroll"]');
    if (!scroll) return;
    scroll.innerHTML = '';
    var ta = panel.querySelector('[data-wp="input"]');
    var q = String(query == null ? '' : query);
    var cache = allGrid('picker', function (grid) {
      grid.addEventListener('click', function (ev) {
        var hit = pickedName(ev, grid);
        if (!hit) return;
        ev.stopPropagation();
        insertEmote((state.panel || panel).querySelector('[data-wp="input"]'), hit.name); // no re-render: the grid must not reshuffle under the cursor
      });
    });
    var nAll = filterAll(cache, q);
    var ticons = emoticonList(q, 0);
    var headed = false; // any section printed above "All emotes"
    if (!q) {
      // "Recent" only on the unfiltered view
      var recent = [];
      state.recentEmotes.forEach(function (n) {
        if (state.emoteMap && Object.prototype.hasOwnProperty.call(state.emoteMap, n)) {
          recent.push({ name: n, url: state.emoteMap[n].url, srcset: state.emoteMap[n].srcset });
        }
      });
      if (recent.length) {
        scroll.appendChild(mkEmoteHead('Recent'));
        scroll.appendChild(mkEmoteSection(recent, ta));
        headed = true;
      }
    }
    if (ticons.length) {
      scroll.appendChild(mkEmoteHead('Emoticons'));
      scroll.appendChild(mkEmoticonSection(ticons, ta));
      headed = true;
    }
    if (!nAll) {
      // Only when the whole panel would otherwise be blank — "No emotes loaded" printed
      // under a full emoticon grid reads as a contradiction.
      if (!ticons.length) {
        var empty = document.createElement('div');
        empty.className = 'wp-emote-empty';
        empty.textContent = q ? 'No emotes match “' + q + '”' : 'No emotes loaded';
        scroll.appendChild(empty);
      }
      return;
    }
    if (headed) scroll.appendChild(mkEmoteHead('All emotes'));
    scroll.appendChild(cache.grid);
  }
  function togglePicker(panel) {
    var picker = panel.querySelector('[data-wp="emotepicker"]');
    if (!picker) return;
    var show = picker.style.display === 'none';
    picker.style.display = show ? '' : 'none';
    if (show) {
      hideAc(panel);
      var search = panel.querySelector('[data-wp="emotesearch"]');
      if (search) search.value = '';
      renderEmoteGrid(panel, '');
      if (search) search.focus();
    }
  }
  function acEl(p) {
    return p.querySelector('[data-wp="ac"]');
  }
  function acOpen(p) {
    var el = acEl(p);
    return !!(el && el.style.display !== 'none' && state.acItems.length);
  }
  function hideAc(p) {
    var el = acEl(p);
    if (el) el.style.display = 'none';
    state.acItems = [];
    state.acIndex = -1;
  }
  function renderAc(p) {
    var el = acEl(p);
    if (!el) return;
    el.innerHTML = '';
    state.acItems.forEach(function (it, i) {
      var row = document.createElement('div');
      row.className = 'wp-ac-item' + (i === state.acIndex ? ' wp-ac-item--active' : '');
      if (it.char) {
        // emoticon: a glyph, not an image
        var sp = document.createElement('span');
        sp.className = 'wp-emoji';
        sp.textContent = it.char; // textContent — XSS-safe
        row.appendChild(sp);
      } else {
        var img = document.createElement('img');
        img.className = 'wp-emote';
        img.src = it.url;
        img.alt = it.name;
        if (it.srcset) img.srcset = it.srcset;
        row.appendChild(img);
      }
      var nm = document.createElement('span');
      nm.textContent = it.name;
      row.appendChild(nm);
      row.addEventListener('mousedown', function (e) {
        e.preventDefault();
        state.acIndex = i;
        acceptAc(p);
      });
      el.appendChild(row);
    });
    el.style.display = '';
  }
  function updateAc(p) {
    var ta = p.querySelector('[data-wp="input"]');
    var cw = currentWord(ta.value, ta.selectionStart);
    // Emoticons complete from ONE character (`:` offers `:)`, `:D`, …) — emoticonAcItems
    // only accepts a punctuation-led word, so this can't fire on ordinary prose.
    var items = emoticonAcItems(cw.word, 8);
    if (cw.word.length >= 2) {
      items = items.concat(emoteSuggestions(state.emoteMap, cw.word, 8 - items.length));
    }
    if (!items.length) {
      hideAc(p);
      return;
    }
    var pk = p.querySelector('[data-wp="emotepicker"]');
    if (pk) pk.style.display = 'none';
    state.acItems = items;
    state.acIndex = 0;
    renderAc(p);
  }
  function moveAc(p, d) {
    if (!state.acItems.length) return;
    state.acIndex = (state.acIndex + d + state.acItems.length) % state.acItems.length;
    renderAc(p);
  }
  function acceptAc(p) {
    var ta = p.querySelector('[data-wp="input"]');
    var it = state.acItems[state.acIndex];
    if (!it) {
      hideAc(p);
      return;
    }
    var cw = currentWord(ta.value, ta.selectionStart);
    var insert = it.name + ' ';
    ta.value = ta.value.slice(0, cw.start) + insert + ta.value.slice(cw.end);
    var pos = cw.start + insert.length;
    ta.selectionStart = ta.selectionEnd = pos;
    if (!it.char) noteRecent(it.name); // "Recent" resolves names against the emote map
    hideAc(p);
    ta.focus();
    autoGrow(ta);
  }
  function buildPanel() {
    if (state.panel) return state.panel;
    var p = document.createElement('div');
    p.className = 'wp-panel';
    p.innerHTML =
      '<div class="wp-head">' +
      '<span class="wp-title">Watch Party</span>' +
      '<span class="wp-status" data-wp="status"></span>' +
      '<button class="wp-close" data-wp="close" aria-label="Close chat" title="Close chat" data-wp-icon="close"></button></div>' +
      // Sidebar video: one section per camera. The call controls and settings live in the dock.
      '<div class="wp-call" data-wp="call"><div class="wp-call-grid" data-wp="callgrid"></div></div>' +
      '<div class="wp-msgs" data-wp="msgs" role="log" aria-live="polite"></div>' +
      '<button class="wp-newbar" data-wp="newbar" style="display:none"></button>' +
      '<form class="wp-form" data-wp="form">' +
      '<div class="wp-emote-picker" data-wp="emotepicker" style="display:none">' +
      '<input class="wp-emote-search" data-wp="emotesearch" autocomplete="off" aria-label="Search emotes" placeholder="Search emotes…"/>' +
      '<div class="wp-emote-scroll" data-wp="emotescroll"></div></div>' +
      '<div class="wp-ac" data-wp="ac" style="display:none"></div>' +
      '<div class="wp-replychip" data-wp="replychip" style="display:none"></div>' +
      '<div class="wp-typing" data-wp="typing"></div>' +
      '<div class="wp-input-row">' +
      '<textarea class="wp-input" data-wp="input" autocomplete="off" rows="1" ' +
      'placeholder="Message…" maxlength="2000" aria-label="Message"></textarea>' +
      '<button type="button" class="wp-emote-btn" data-wp="emotebtn" title="Emotes" aria-label="Emotes" data-wp-icon="mood"></button>' +
      '</div></form>';
    document.body.appendChild(p);
    p.querySelector('[data-wp="close"]').addEventListener('click', function () {
      O.toggle();
    });
    // The call area can move out of the panel (to the camera column); a rebuilt panel brings its
    // own, so an old one left in the column is dropped along with its tiles.
    if (state.callRoot && state.callRoot.parentNode) state.callRoot.remove();
    state.callRoot = p.querySelector('[data-wp="call"]');
    O.dropAllTiles();
    // Floating chat: drag by the header, resize from the corner grip (inert when docked).
    p.querySelector('.wp-head').addEventListener('pointerdown', function (e) {
      chatPointerDown(e, false);
    });
    var chatGrip = document.createElement('div');
    chatGrip.className = 'wp-chat-size';
    chatGrip.title = 'Drag to resize';
    p.appendChild(chatGrip);
    chatGrip.addEventListener('pointerdown', function (e) {
      chatPointerDown(e, true);
    });
    // Floating chat goes see-through when idle; hover, focus and new messages make it solid.
    p.addEventListener('mouseenter', function () {
      state.chatHover = true;
      wakeChat();
    });
    p.addEventListener('mouseleave', function () {
      state.chatHover = false;
      wakeChat();
    });
    p.addEventListener('focusin', function () {
      wakeChat();
    });
    p.addEventListener('focusout', function () {
      wakeChat();
    });
    var form = p.querySelector('[data-wp="form"]');
    var input = p.querySelector('[data-wp="input"]');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      sendCurrent(p);
    });
    input.addEventListener('input', function () {
      autoGrow(input);
      updateAc(p);
      if (input.value.trim()) {
        sendTyping(true);
        if (state.typingTimer) clearTimeout(state.typingTimer);
        state.typingTimer = setTimeout(function () {
          sendTyping(false);
        }, 3000);
      } else {
        if (state.typingTimer) {
          clearTimeout(state.typingTimer);
          state.typingTimer = null;
        }
        sendTyping(false);
      }
    });
    input.addEventListener('blur', function () {
      hideAc(p);
      if (state.typingTimer) {
        clearTimeout(state.typingTimer);
        state.typingTimer = null;
      }
      sendTyping(false);
    });
    input.addEventListener('keydown', function (e) {
      // Enter (and the arrows) while an IME is composing belong to the IME: that Enter accepts a
      // Japanese/Chinese/Korean conversion, and sending there sent the half-typed text
      if (e.isComposing || e.keyCode === 229) return;
      if (acOpen(p)) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveAc(p, 1);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveAc(p, -1);
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          acceptAc(p);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          hideAc(p);
          return;
        }
      }
      if (e.key === 'Escape' && state.replyTo) {
        e.preventDefault();
        cancelReply();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendCurrent(p);
      }
    });
    // Swallow key events inside the panel so Jellyfin's global player shortcuts
    // (m=mute, f=fullscreen, space=play/pause, arrows=seek) don't fire while typing.
    // Bubble-phase stopPropagation: the input still receives the key (target phase),
    // but it never reaches Jellyfin's document-level keydown handler.
    ['keydown', 'keyup', 'keypress'].forEach(function (evt) {
      p.addEventListener(evt, function (e) {
        e.stopPropagation();
      });
    });
    // Contain the mouse wheel inside the chat: it scrolls the chat's own scrollable lists
    // (messages, autocomplete, emote grid) but never reaches Jellyfin's player handlers and
    // never scrolls the page/video behind the panel.
    p.addEventListener(
      'wheel',
      function (e) {
        e.stopPropagation();
        var sc =
          e.target && e.target.closest && e.target.closest('[data-wp="msgs"],[data-wp="ac"],[data-wp="emotescroll"]');
        if (!sc) e.preventDefault();
      },
      { passive: false }
    );
    var msgsBox = p.querySelector('[data-wp="msgs"]');
    var newbar = p.querySelector('[data-wp="newbar"]');
    newbar.addEventListener('click', function () {
      jumpToLatest(p);
    });
    msgsBox.addEventListener('scroll', function () {
      if (nearBottom(msgsBox)) clearNewbar(p);
    });
    var emotebtn = p.querySelector('[data-wp="emotebtn"]');
    emotebtn.addEventListener('click', function (e) {
      e.stopPropagation();
      togglePicker(p);
    });
    var emotesearch = p.querySelector('[data-wp="emotesearch"]');
    emotesearch.addEventListener(
      'input',
      debounced(function () {
        renderEmoteGrid(p, emotesearch.value);
      }, SEARCH_DEBOUNCE_MS)
    );
    emotesearch.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return; // the IME's Enter (see the input's)
      if (e.key === 'Enter') {
        e.preventDefault();
        // Follows the grid's own order (Emoticons render above All emotes), so Enter always
        // inserts the item the user can see first.
        var ta2 = p.querySelector('[data-wp="input"]');
        var tic = emoticonList(emotesearch.value, 1)[0];
        var first = tic || filterEmotes(state.emoteMap, emotesearch.value)[0];
        if (first) {
          if (tic) {
            insertAtCursor(ta2, tic.name + ' ');
            ta2.focus();
            autoGrow(ta2);
          } else insertEmote(ta2, first.name);
          togglePicker(p);
        }
        return;
      }
      if (e.key === 'Escape') {
        togglePicker(p);
        var ta = p.querySelector('[data-wp="input"]');
        if (ta) ta.focus();
      }
    });
    p._wpDismissPicker = function (e) {
      var picker = p.querySelector('[data-wp="emotepicker"]');
      if (!picker || picker.style.display === 'none') return;
      if (picker.contains(e.target) || emotebtn.contains(e.target)) return;
      picker.style.display = 'none';
    };
    document.addEventListener('mousedown', p._wpDismissPicker);
    state.panel = p;
    if (state.instanceName) {
      var wpTitle = p.querySelector('.wp-title');
      if (wpTitle) wpTitle.textContent = state.instanceName;
    }
    return p;
  }

  // Deterministic per-user color: same username always maps to the same hue,
  // tuned for readability on the dark panel.
  function colorForUser(name) {
    var h = 0;
    name = String(name || '');
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
    return 'hsl(' + h + ', 70%, 66%)';
  }

  function clearNewbar(p) {
    state.newInPanel = 0;
    var bar = p && p.querySelector('[data-wp="newbar"]');
    if (bar) bar.style.display = 'none';
  }
  function showNewbar(p) {
    var bar = p && p.querySelector('[data-wp="newbar"]');
    if (!bar) return;
    bar.textContent = newMsgLabel(state.newInPanel);
    setIcon(bar, 'arrow_downward', true);
    bar.style.display = '';
  }
  function jumpToLatest(p) {
    var box = p && p.querySelector('[data-wp="msgs"]');
    if (!box) return;
    box.scrollTop = box.scrollHeight;
    clearNewbar(p);
  }

  // Returns false when the socket is down. Callers that owe the user a confirmation must
  // check it: reconnect backoff climbs to 15s, and a command that silently does nothing
  // for that long reads as a broken feature.
  function sendControl(obj) {
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }
  function sendTyping(active) {
    if (active) {
      var t = Date.now();
      if (state.typingActive && t - state.lastTypingSent < 2000) return; // throttle refreshes
      state.typingActive = true;
      state.lastTypingSent = t;
      sendControl({ type: 'typing', state: true });
    } else {
      if (!state.typingActive) return;
      state.typingActive = false;
      sendControl({ type: 'typing', state: false });
    }
  }
  function renderTyping(users) {
    var el = state.panel && state.panel.querySelector('[data-wp="typing"]');
    if (!el) return;
    var names = (Array.isArray(users) ? users : [])
      .filter(function (u) {
        return u && u.user !== state.user;
      })
      .map(function (u) {
        return u.name;
      });
    el.textContent = typingLabel(names);
  }
  function sendReact(id, emoji) {
    if (id != null && state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'react', id: String(id), emoji: emoji }));
    }
  }
  function renderReacts(row) {
    var box = row.querySelector('[data-wp="reacts"]');
    if (!box) return;
    box.innerHTML = '';
    var reactions = row._wpReactions || {};
    Object.keys(reactions).forEach(function (emoji) {
      var v = reactionView(reactions[emoji], state.user);
      if (v.count <= 0) return;
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'wp-chip' + (v.mine ? ' wp-chip--mine' : '');
      chip.textContent = emoji + ' ' + v.count;
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        sendReact(row.dataset.wpId, emoji);
      });
      box.appendChild(chip);
    });
  }
  // ---- replies ----
  function startReply(m, name) {
    state.replyTo = {
      id: String(m.id),
      user: m.user,
      nick: m.nick || '',
      color: m.color || '',
      text: m.text || '',
      name: name
    };
    renderReplyChip();
    var inp = state.panel && state.panel.querySelector('[data-wp="input"]');
    if (inp) inp.focus();
  }
  function cancelReply() {
    state.replyTo = null;
    renderReplyChip();
  }
  function renderReplyChip() {
    var el = state.panel && state.panel.querySelector('[data-wp="replychip"]');
    if (!el) return;
    el.innerHTML = ''; // static markup only; content is built as nodes
    var rt = state.replyTo;
    if (!rt) {
      el.style.display = 'none';
      return;
    }
    el.style.display = '';
    var lab = document.createElement('span');
    lab.className = 'wp-quote-user';
    lab.textContent = 'Replying to ' + rt.name; // textContent — XSS-safe
    lab.style.color = validColor(rt.color) || colorForUser(rt.user);
    var body = document.createElement('span');
    body.className = 'wp-quote-text';
    body.textContent = replyExcerpt(rt.text); // textContent — XSS-safe
    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'wp-reply-x';
    x.setAttribute('data-wp-icon', 'close');
    x.title = 'Cancel reply';
    x.setAttribute('aria-label', 'Cancel reply');
    x.addEventListener('click', function (e) {
      e.stopPropagation();
      cancelReply();
    });
    el.appendChild(lab);
    el.appendChild(body);
    el.appendChild(x);
  }
  function mkQuote(rt) {
    var q = document.createElement('div');
    q.className = 'wp-quote';
    q.setAttribute('role', 'button');
    q.tabIndex = 0;
    q.title = 'Jump to message';
    var name = document.createElement('span');
    name.className = 'wp-quote-user';
    name.textContent = displayName(rt.nick, rt.user); // textContent — XSS-safe
    name.style.color = validColor(rt.color) || colorForUser(rt.user);
    var body = document.createElement('span');
    body.className = 'wp-quote-text';
    // Emotes render inside a quote; mention names deliberately do NOT — a pill inside
    // someone else's quoted words is noise, and the row itself already carries the ping.
    appendEmoteRun(body, String(rt.text == null ? '' : rt.text), state.emoteMap, []);
    q.appendChild(name);
    q.appendChild(body);
    function go(e) {
      e.stopPropagation();
      jumpToMessage(rt.id);
    }
    q.addEventListener('click', go);
    q.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        go(e);
      }
    });
    return q;
  }
  function jumpToMessage(id) {
    var row = state.rowsById[String(id)];
    if (!row) return; // parent trimmed from the DOM (or never in this session) — no-op
    row.scrollIntoView({ block: 'center' });
    // Own the timer: a re-click within the previous flash's window must cancel that timer,
    // or it fires later and cuts the new flash short instead of letting it run its course.
    if (row._wpFlashTimer) {
      clearTimeout(row._wpFlashTimer);
      row._wpFlashTimer = null;
    }
    row.classList.remove('wp-flash');
    void row.offsetWidth; // reflow: restarts the animation when the row is re-clicked
    row.classList.add('wp-flash');
    row._wpFlashTimer = setTimeout(function () {
      row.classList.remove('wp-flash');
      row._wpFlashTimer = null;
    }, 1200);
  }

  function openPicker(row) {
    var existing = row.querySelector('[data-wp="picker"]');
    if (existing) {
      existing.parentNode.removeChild(existing);
      return;
    } // toggle
    var picker = document.createElement('div');
    picker.className = 'wp-react-picker';
    picker.setAttribute('data-wp', 'picker');
    state.reactionSet.forEach(function (emoji) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = emoji;
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        sendReact(row.dataset.wpId, emoji);
        if (picker.parentNode) picker.parentNode.removeChild(picker);
      });
      picker.appendChild(b);
    });
    row.appendChild(picker);
  }

  function mkEmoteImg(e) {
    var img = document.createElement('img');
    img.className = 'wp-emote';
    img.src = e.url;
    img.alt = ':' + e.name + ':';
    img.title = e.name;
    if (e.srcset) img.srcset = e.srcset;
    return img;
  }
  // Renders one text token: a link, a mention of me, or plain text. Everything here is built
  // with createElement + textContent and an href that splitLink has already restricted to
  // http(s) — no innerHTML on message content, ever.
  function appendTextValue(parent, value, names) {
    var link = splitLink(value);
    if (link) {
      if (link.pre) parent.appendChild(document.createTextNode(link.pre));
      var a = document.createElement('a');
      a.className = 'wp-link';
      a.href = link.url;
      a.textContent = link.url; // textContent — XSS-safe
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      parent.appendChild(a);
      if (link.post) parent.appendChild(document.createTextNode(link.post));
      return;
    }
    if (names && names.length && mentionToken(value, names)) {
      var sp = document.createElement('span');
      sp.className = 'wp-mention';
      sp.textContent = value; // textContent — XSS-safe
      parent.appendChild(sp);
      return;
    }
    parent.appendChild(document.createTextNode(value));
  }
  function mkEmojiEl(g) {
    var sp = document.createElement('span');
    sp.className = 'wp-emoji';
    sp.textContent = g.char; // textContent — XSS-safe
    sp.title = g.name; // hover shows the emoticon that produced it
    sp.setAttribute('role', 'img');
    sp.setAttribute('aria-label', g.label);
    return sp;
  }
  function appendTokens(parent, tokens, names) {
    groupEmoteStacks(tokens).forEach(function (g) {
      if (g.type === 'text') {
        appendTextValue(parent, g.value, names);
        return;
      }
      if (g.type === 'emoji') {
        parent.appendChild(mkEmojiEl(g));
        return;
      }
      if (!g.overlays.length) {
        parent.appendChild(mkEmoteImg(g.base));
        return;
      }
      var wrap = document.createElement('span');
      wrap.className = 'wp-emote-stack';
      wrap.appendChild(mkEmoteImg(g.base));
      g.overlays.forEach(function (ov) {
        var oi = mkEmoteImg(ov);
        oi.className = 'wp-emote wp-emote-zw';
        wrap.appendChild(oi);
      });
      parent.appendChild(wrap);
    });
  }
  function appendEmoteRun(parent, text, map, names) {
    appendTokens(parent, tokenizeEmotes(text, map), names);
  }
  // The `joined` frame (and its history) usually lands before /emotes.json does, so those
  // rows were tokenized against an empty map and show emote names as plain words. Each time
  // the map arrives or changes, re-tokenize the rows already on screen: only their text and
  // quote, so reactions, an open picker and the row's place in a group are left alone.
  function redrawMsgEmotes() {
    if (!state.panel) return;
    var box = state.panel.querySelector('[data-wp="msgs"]');
    if (!box) return;
    var atBottom = nearBottom(box);
    var names = myNames();
    var rows = box.querySelectorAll('.wp-msg');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i],
        m = row._wpMsg;
      if (!m) continue;
      var txt = row.querySelector('.wp-text');
      if (txt) {
        var tokens = tokenizeEmotes(m.text, state.emoteMap);
        txt.textContent = '';
        appendTokens(txt, tokens, names);
        row.classList.toggle('wp-msg--jumbo', isEmoteOnly(tokens));
      }
      var qb = m.replyTo && row.querySelector('.wp-quote-text');
      if (qb) {
        qb.textContent = '';
        appendEmoteRun(qb, String(m.replyTo.text == null ? '' : m.replyTo.text), state.emoteMap, []);
      }
    }
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
  // The names that count as "me" for mention highlighting: Jellyfin account + local nickname.
  function myNames() {
    var out = [];
    if (state.user) out.push(String(state.user));
    if (state.nick && String(state.nick) !== String(state.user)) out.push(String(state.nick));
    return out;
  }
  // Debug/test hook: lets the render harnesses drive the panel without a server or a
  // WebSocket. Function declarations hoist, so the assignments below are safe here.
  window.__WATCHPARTY_TEST__ = window.__WATCHPARTY_TEST__ || {};
  window.__WATCHPARTY_TEST__.appendEmoteRun = appendEmoteRun;
  window.__WATCHPARTY_TEST__.addMessage = addMessage;
  window.__WATCHPARTY_TEST__.checkTiles = function () {
    return O.checkTiles();
  }; // (overlay-call.js)
  window.__WATCHPARTY_TEST__.addSystemLine = function (t) {
    return addSystemLine(state.panel, t);
  };
  window.__WATCHPARTY_TEST__.state = state;
  window.__WATCHPARTY_TEST__.setPureCall = function (on) {
    O.setPureCall(on);
  };

  function addMessage(m, replay) {
    if (!state.panel) return;
    var box = state.panel.querySelector('[data-wp="msgs"]');
    var atBottom = nearBottom(box);
    var dn = displayName(m.nick, m.user);
    var meta = { user: m.user, name: dn, ts: Number(m.ts) || 0, reply: !!m.replyTo };
    var grouped = shouldGroupMessage(state.lastMsgMeta, meta, GROUP_GAP_SEC);
    var names = myNames();
    var mine = !!(m.user && state.user && m.user === state.user);
    var repliedToMe = !!(m.replyTo && state.user && m.replyTo.user === state.user);
    var mention = !mine && (repliedToMe || mentionsMe(m.text, names));
    var tokens = tokenizeEmotes(m.text, state.emoteMap);
    // First unread while the panel is closed gets a "New messages" rule above it. Never
    // during history replay — that would put the marker at the top of the whole backlog.
    if (!replay && !state.open && !state.dividerShown) {
      addDivider(box);
      grouped = false; // the first unread names its author, even mid-burst
    }
    var row = document.createElement('div');
    row.className =
      'wp-msg' +
      (grouped ? ' wp-msg--cont' : '') +
      (mention ? ' wp-msg--mention' : '') +
      (isEmoteOnly(tokens) ? ' wp-msg--jumbo' : '');
    if (m.replyTo) row.appendChild(mkQuote(m.replyTo)); // first child: its own line, above
    var who = document.createElement('span');
    who.className = 'wp-user';
    who.textContent = dn; // textContent — XSS-safe
    who.style.color = validColor(m.color) || colorForUser(m.user); // chosen color, else hue keyed on identity
    var txt = document.createElement('span');
    txt.className = 'wp-text';
    appendTokens(txt, tokens, names);
    var wall = m.ts ? new Date(m.ts * 1000).toLocaleTimeString() : '';
    var time = document.createElement('span');
    time.className = 'wp-time';
    time.textContent = wall; // local wall-clock time
    var tip = m.item || wall; // hover: SxxExx · title -> local time
    if (tip) time.title = tip;
    if (time.textContent) row.appendChild(time);
    if (!grouped) {
      // follow-ups in a block drop the name
      var sep = document.createElement('span');
      sep.className = 'wp-sep';
      sep.textContent = ': ';
      row.appendChild(who);
      row.appendChild(sep);
    }
    row.appendChild(txt);
    row._wpMsg = m; // redrawMsgEmotes re-tokenizes from this
    box.appendChild(row);
    state.msgRowCount++;
    state.lastMsgMeta = meta;
    if (m.id != null) {
      row.dataset.wpId = String(m.id);
      state.rowsById[String(m.id)] = row;
    }
    trimMsgRows(box);
    row._wpReactions = m.reactions || {};
    var reacts = document.createElement('div');
    reacts.className = 'wp-reacts';
    reacts.setAttribute('data-wp', 'reacts');
    row.appendChild(reacts);
    var add = document.createElement('button');
    add.type = 'button';
    add.className = 'wp-react-add';
    add.setAttribute('data-wp-icon', 'add_reaction');
    add.title = 'React';
    add.setAttribute('aria-label', 'Add reaction');
    add.addEventListener('click', function (e) {
      e.stopPropagation();
      openPicker(row);
    });
    row.appendChild(add);
    var rep = document.createElement('button');
    rep.type = 'button';
    rep.className = 'wp-reply-add';
    rep.setAttribute('data-wp-icon', 'reply');
    rep.title = 'Reply';
    rep.setAttribute('aria-label', 'Reply');
    rep.addEventListener('click', function (e) {
      e.stopPropagation();
      startReply(m, dn);
    });
    row.appendChild(rep);
    renderReacts(row);
    if (atBottom) {
      box.scrollTop = box.scrollHeight;
    } else if (state.open) {
      state.newInPanel++;
      showNewbar(state.panel);
    }
    if (!chatVisible()) {
      state.unread++;
      renderBadge();
      if (!replay) wakeDock();
    } else wakeChat(true);
    O.maybeToast(m, replay);
  }

  // live=false dims the status dot, so "reconnecting…" doesn't sit behind a green light.
  function setStatus(s, live) {
    var el = state.panel && state.panel.querySelector('[data-wp="status"]');
    if (el) {
      el.textContent = s;
      el.title = '';
      el.classList.toggle('wp-status--off', !live);
    }
  }

  function setPresence(users) {
    state.present = Array.isArray(users) ? users : [];
    setStatus(state.present.length + ' here', true);
    var el = state.panel && state.panel.querySelector('[data-wp="status"]');
    if (el) el.title = state.present.length ? state.present.join('\n') : '';
  }

  function renderBadge() {
    var on = state.unread > 0 && !chatVisible();
    if (!state.btn) return;
    state.btn.classList.toggle('wp-btn--open', !!chatVisible());
    state.btn.setAttribute('aria-pressed', chatVisible() ? 'true' : 'false');
    var b = state.btn.querySelector('.wp-badge');
    state.btn.classList.toggle('wp-btn--alert', on);
    if (on) {
      b.textContent = state.unread > 99 ? '99+' : state.unread;
      b.style.display = '';
    } else {
      b.style.display = 'none';
    }
    announce();
  }
  // The overlay's actions and what they show, for the page it runs in (window.__wpOverlay; the party
  // room's info view offers them as buttons): view() {chat: open, unread, inCall, members: the names of
  // who's in the call (one each), canCall}. 'wp-overlay' on window says the view changed (from renderBadge, which every
  // layout change, message and call snapshot passes through).
  function overlayView() {
    var snap = state.callSnap,
      cv = callButtonView(snap),
      names = [];
    ((snap && snap.members) || []).forEach(function (m) {
      var n = m && (m.nick || m.user);
      if (n && names.indexOf(n) === -1) names.push(n);
    });
    return {
      chat: !!chatVisible(),
      unread: state.unread || 0,
      inCall: !!(snap && snap.inCall),
      members: names,
      canCall: cv.state !== 'hidden' && !cv.disabled
    };
  }
  var announced = '';
  function announce() {
    var s = JSON.stringify(overlayView());
    if (s === announced) return;
    announced = s;
    try {
      window.dispatchEvent(new Event('wp-overlay'));
    } catch (e) {}
  }
  window.__wpOverlay = {
    view: overlayView,
    chat: function () {
      O.toggle();
    },
    call: function (cam) {
      return O.joinCall ? O.joinCall(!!cam) : Promise.resolve(false);
    }, // (in the click: the mic prompt)
    stickers: function () {
      if (O.toggleTray) O.toggleTray(true);
    }
  };

  // ---- layout (see effectiveLayout): where the chat and the cameras go ----
  function prefGet(k, def) {
    try {
      var v = localStorage.getItem(k);
      return v === null ? def : v;
    } catch (e) {
      return def;
    }
  }
  function prefSet(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }
  function layoutPrefs() {
    var cm = prefGet('wp_chat_mode', null),
      vm = prefGet('wp_video_mode', null);
    // carried over from the v16 settings: the floating-chat switch and the Theater layout
    if (cm === null) cm = prefGet('wp_chatfloat', '0') !== '0' ? 'float' : 'sidebar';
    if (vm === null) vm = prefGet('wp_layout', 'sidebar') === 'theater' ? 'float' : 'sidebar';
    var mx = Number(prefGet('wp_cam_max', '4'));
    return {
      chatMode: cm,
      videoMode: vm,
      chat: prefGet('wp_chat', '1') !== '0',
      self: prefGet('wp_selfview', '1') !== '0',
      view: prefGet('wp_video_view', 'everyone') === 'speaker' ? 'speaker' : 'everyone',
      camMax: CAM_MAX.indexOf(mx) !== -1 ? mx : 4,
      pick: camPicks(),
      // pure call is the CALL's mode, not a per-viewer setting (user, 10-10)
      pure: !!(state.callSnap && state.callSnap.roomPure && state.callSnap.roomPure.on)
    };
  }
  // How many cameras the rotation shows (0 = all) and per-person Pin / Hide, by user name.
  var CAM_MAX = [1, 2, 3, 4, 6, 0];
  function camPicks() {
    try {
      var o = JSON.parse(prefGet('wp_cam_pick', '{}'));
      return o && typeof o === 'object' ? o : {};
    } catch (e) {
      return {};
    }
  }
  function setCamPick(user, v) {
    var o = camPicks();
    if (v === 'pin' || v === 'hide') o[user] = v;
    else delete o[user];
    prefSet('wp_cam_pick', JSON.stringify(o));
    if (v === 'hide' && state.camSpot === user) state.camSpot = null;
    O.relayout();
  }
  function currentLayout() {
    return effectiveLayout(layoutPrefs(), !!(state.callSnap && state.callSnap.inCall));
  }
  // Messages count as seen only when the chat is on screen (see-through counts).
  function chatVisible() {
    return state.open && currentLayout().chat;
  }
  function sidePref() {
    return prefGet('wp_side', 'right') === 'left' ? 'left' : 'right';
  }

  function chatAlpha() {
    var a = Number(prefGet('wp_chat_alpha', '0.42'));
    return isFinite(a) ? Math.min(0.95, Math.max(0.1, a)) : 0.42;
  }
  function applyChatAlpha() {
    document.body.style.setProperty('--wp-chat-alpha', String(chatAlpha()));
  }

  // Runs on every call.js snapshot (~1/s while anyone talks): nothing here may restart timers
  // or re-place boxes unless something actually changed.
  function applyLayout() {
    var p = state.panel,
      b = document.body;
    if (!p) return;
    var eff = currentLayout(),
      inCall = !!(state.callSnap && state.callSnap.inCall);
    // The column: the chat panel when the chat is docked and open (cameras on top of it with
    // Sidebar video); otherwise, in a call with Sidebar video, a column for the cameras alone.
    var panelDocked = eff.chat && !eff.chatFloat && state.open;
    // the party room's info view can give the call half the page (overlay-call.js slotEl): no column then
    var slot = !!(O.slotEl && O.slotEl());
    var camColumn = inCall && eff.videoMode === 'sidebar' && !panelDocked && !eff.pure && !slot;
    // Switching sides moves the HIDDEN panel from off-screen right to off-screen left (or back);
    // with its slide transition it would sweep across the screen. No animation for that jump.
    var left = sidePref() === 'left';
    if (b.classList.contains('wp-side-left') !== left) {
      b.classList.add('wp-side-switch');
      b.classList.toggle('wp-side-left', left);
      void b.offsetWidth; // apply the jump before transitions come back
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          b.classList.remove('wp-side-switch');
        });
      });
    }
    b.classList.toggle('wp-chat-off', !eff.chat);
    b.classList.toggle('wp-chatfloat', eff.chatFloat);
    b.classList.toggle('wp-video-float', inCall && eff.videoMode === 'float' && !eff.pure);
    // pure call: the stage covers the area over the movie (shown/hidden by this class, never
    // removed: a picture-in-picture tile inside it must not be detached)
    b.classList.toggle('wp-pure', eff.pure);
    if (eff.pure) O.ensureStage();
    b.classList.toggle('wp-callslot', slot); // (room.css splits the info view on it)
    var C = window.__wpCall;
    if (C && C.setPure && state.pureSent !== eff.pure) {
      state.pureSent = eff.pure;
      C.setPure(eff.pure);
    }
    var call = state.callRoot;
    if (call) {
      var home = camColumn ? O.ensureCamCol() : p;
      if (call.parentNode !== home) {
        if (home === p) p.insertBefore(call, p.querySelector('[data-wp="msgs"]'));
        else home.appendChild(call);
        O.callReattach(call); // a moved <video> pauses: re-attach + play
      }
    }
    if (state.camcol) state.camcol.classList.toggle('wp-in-call', camColumn);
    b.classList.toggle('wp-open', panelDocked || camColumn);
    b.classList.toggle('wp-chat-docked', panelDocked);
    b.classList.toggle('wp-chat-float', eff.chatFloat && state.open);
    // Everything floating is placed relative to the area over the movie: re-place it all when
    // that area (or the floating chat's presence) changes, not on every snapshot.
    var sig = [
      sidePref(),
      window.innerWidth,
      window.innerHeight,
      columnWidth(),
      b.classList.contains('wp-chat-float'),
      eff.pure,
      slot
    ].join();
    if (sig !== state.viewSig) {
      state.viewSig = sig;
      placeAll();
    }
    applyChatAlpha();
    armChatIdle();
    renderSettings();
    renderBadge();
  }
  function placeAll() {
    if (document.body.classList.contains('wp-chat-float')) placeChat();
    else unplaceChat();
    for (var k in state.boxes) if (state.boxes.hasOwnProperty(k)) state.boxes[k].place();
    O.placeStage();
    placeDock();
    placeSettings();
  }

  // Floating chat: goes half see-through 8 s after the last activity unless hovered or typing
  // in it (wp-chat-idle), and solid again on activity.
  // armChatIdle is the passive path (layout re-applied on every call snapshot): it starts the
  // countdown if none is running but never restarts one — otherwise talking keeps it awake.
  function armChatIdle() {
    var b = document.body;
    if (!b.classList.contains('wp-chat-float')) {
      if (state.chatIdleTimer) {
        clearTimeout(state.chatIdleTimer);
        state.chatIdleTimer = null;
      }
      b.classList.remove('wp-chat-idle');
      return;
    }
    if (state.chatIdleTimer || b.classList.contains('wp-chat-idle')) return;
    wakeChat();
  }
  // Activity (hover, focus, a new message, opening it): restart the countdown.
  function wakeChat(fresh) {
    var b = document.body;
    if (state.chatIdleTimer) {
      clearTimeout(state.chatIdleTimer);
      state.chatIdleTimer = null;
    }
    if (!b.classList.contains('wp-chat-float')) {
      b.classList.remove('wp-chat-idle');
      return;
    }
    var p = state.panel,
      busy = state.chatHover || (p && p.contains(document.activeElement));
    if (fresh || busy) b.classList.remove('wp-chat-idle');
    if (busy) return;
    state.chatIdleTimer = setTimeout(function () {
      state.chatIdleTimer = null;
      var pp = state.panel;
      if (state.chatHover || (pp && pp.contains(document.activeElement))) return;
      document.body.classList.add('wp-chat-idle');
    }, 8000);
  }

  // ---- shared pieces for everything that floats over the movie ----
  // Jellyfin's player shortcuts (Space, arrows, f, m) and wheel-seek must never see input
  // aimed at our boxes. `scrollSel` = descendants allowed to scroll with the wheel.
  function contain(el, scrollSel) {
    ['keydown', 'keyup', 'keypress'].forEach(function (evt) {
      el.addEventListener(evt, function (e) {
        e.stopPropagation();
      });
    });
    el.addEventListener(
      'wheel',
      function (e) {
        e.stopPropagation();
        if (!(scrollSel && e.target.closest && e.target.closest(scrollSel))) e.preventDefault();
      },
      { passive: false }
    );
  }
  // The wheel over a range input inside `el` matching `sel` moves it 5% a step (Shift: 1%), as if
  // dragged: an 'input' event, so the slider's own handler applies it.
  function wheelRange(el, sel) {
    el.addEventListener(
      'wheel',
      function (e) {
        var r = e.target && e.target.closest && e.target.closest(sel);
        if (!r || r.type !== 'range' || r.disabled) return;
        e.preventDefault();
        e.stopPropagation();
        var w = wheelSteps(r._wpWheel, e.deltaY || e.deltaX, e.deltaMode);
        r._wpWheel = w.acc;
        if (!w.steps) return;
        var lo = +r.min || 0,
          hi = r.max === '' ? 100 : +r.max,
          v = Math.max(lo, Math.min(hi, +r.value + w.steps * (e.shiftKey ? 1 : 5)));
        if (String(v) === r.value) return;
        r.value = String(v);
        r.dispatchEvent(new Event('input', { bubbles: true }));
      },
      { passive: false }
    );
  }
  O.wheelRange = wheelRange;
  var NO_DRAG = 'button, select, input, label, a, textarea, .wp-call-q';
  // Pointer drag: move, or resize from a corner grip (o.resize: width, plus height when
  // o.height is given). Clamped to o.view() (default: the area over the movie); done(rect) runs
  // once the pointer is released after a real move (4 px), so a plain click stays a click.
  function dragBox(e, el, o, done) {
    e.stopPropagation();
    var r = el.getBoundingClientRect(),
      x0 = e.clientX,
      y0 = e.clientY,
      moved = false,
      M = FLOAT_MARGIN;
    function move(ev) {
      var dx = ev.clientX - x0,
        dy = ev.clientY - y0;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!moved) {
        moved = true;
        el.classList.add('wp-box--drag');
      }
      var v = (o.view || floatView)(),
        lo = v.x0 + M,
        hi = v.x0 + v.w - M;
      if (o.resize) {
        var w = o.width(o.left ? r.width - dx : r.width + dx, v.w);
        el.style.width = w + 'px';
        if (o.left) el.style.left = Math.max(lo, r.right - w) + 'px';
        if (o.height) el.style.height = o.height(r.height + dy, v.h - r.top - M) + 'px';
      } else {
        el.style.left = Math.min(hi - r.width, Math.max(lo, r.left + dx)) + 'px';
        el.style.top = Math.min(v.h - el.offsetHeight - M, Math.max(M, r.top + dy)) + 'px';
      }
    }
    function up() {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.classList.remove('wp-box--drag');
      if (moved) done(el.getBoundingClientRect());
    }
    try {
      el.setPointerCapture(e.pointerId);
    } catch (x) {}
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    e.preventDefault();
  }
  // The column at the screen edge (docked chat panel, or the camera column), if any.
  function columnWidth() {
    if (!document.body.classList.contains('wp-open')) return 0;
    var c = state.camcol,
      el = c && c.classList.contains('wp-in-call') ? c : state.panel;
    return el ? el.getBoundingClientRect().width : 0;
  }
  // The area over the movie: the window minus the column, on whichever side it is.
  function floatView() {
    var c = columnWidth();
    return {
      x0: document.body.classList.contains('wp-side-left') ? c : 0,
      w: Math.max(0, window.innerWidth - c),
      h: window.innerHeight
    };
  }
  function wholeView() {
    return { x0: 0, w: window.innerWidth, h: window.innerHeight };
  }
  // Stored "fx,fy" (+ optional sizes) → numbers, or null when never set.
  function savedPos(key) {
    var v = prefGet(key, null);
    if (v === null) return null;
    var a = String(v).split(',');
    return a.length >= 2 && a[0] !== '' ? a : null;
  }
  function savePos(key, el, extra) {
    var q = el.getBoundingClientRect(),
      v = floatView();
    var fr = floatFrac(q.left, q.top, q.width, q.height, v.w, v.h, v.x0);
    prefSet(key, fr.fx.toFixed(4) + ',' + fr.fy.toFixed(4) + (extra ? ',' + extra : ''));
  }

  // ---- floating chat (the panel itself, dragged by its header) ----
  function chatPointerDown(e, resize) {
    var p = state.panel;
    if (!p || e.button !== 0 || !document.body.classList.contains('wp-chat-float')) return;
    if (!resize && e.target.closest && e.target.closest('button, a, input, select, textarea')) return;
    dragBox(
      e,
      p,
      { resize: resize, left: p.classList.contains('wp-chat--grip-left'), width: chatWidth, height: chatHeight },
      function (q) {
        savePos('wp_chat_pos', p);
        if (resize) prefSet('wp_chat_size', Math.round(q.width) + ',' + Math.round(q.height));
        placeChat();
      }
    );
  }
  // Default: bottom-right of the movie, above Jellyfin's control bar.
  function placeChat() {
    var p = state.panel;
    if (!p || p.classList.contains('wp-box--drag')) return;
    var v = floatView(),
      M = FLOAT_MARGIN;
    var sz = String(prefGet('wp_chat_size', '')).split(',');
    var w = chatWidth(sz[0] || 340, v.w),
      h = chatHeight(sz[1] || Math.min(v.h * 0.52, 520), v.h - 2 * M);
    p.style.width = w + 'px';
    p.style.height = h + 'px';
    var pos = savedPos('wp_chat_pos'),
      at;
    if (pos) at = floatPlace(pos[0], pos[1], w, h, v.w, v.h, v.x0);
    // default: bottom corner on the chat button's side, leaving the button's lane (64 px) free
    else if (sidePref() === 'left') at = { left: v.x0 + 72, top: Math.max(M, v.h - h - 104) };
    else at = { left: Math.max(v.x0 + M, v.x0 + v.w - w - 72), top: Math.max(M, v.h - h - 104) };
    p.style.left = at.left + 'px';
    p.style.top = at.top + 'px';
    p.classList.toggle('wp-chat--grip-left', at.left + w / 2 > v.x0 + v.w / 2);
  }
  function unplaceChat() {
    var p = state.panel;
    if (!p) return;
    p.style.left = p.style.top = p.style.width = p.style.height = '';
    p.classList.remove('wp-chat--grip-left');
  }

  // ---- chat button: always on screen, draggable; where it sits picks the sidebar's side ----
  // ---- the pill: chat button + settings + call controls in one draggable dock ----
  // The chat button is the pill's first button (unread badge on it); the pill is dragged by
  // its grip or background, and the half of the screen it's left on picks the sidebar's side.
  function ensureButton() {
    if (state.btn && document.body.contains(state.btn)) return;
    var d = ensureDock();
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'wp-btn';
    b.title = 'Watch Party chat';
    b.setAttribute('aria-label', 'Watch Party chat');
    b.innerHTML =
      '<span class="material-icons" aria-hidden="true">chat</span><span class="wp-btn-label">Chat</span>' +
      '<span class="wp-badge" style="display:none"></span>';
    b.addEventListener('click', O.chatButtonClick);
    d.insertBefore(b, d.querySelector('[data-wp="sepcall"]'));
    state.btn = b;
    placeDock();
    renderBadge();
  }
  function removeButton() {
    state.btn = null; // it lives in the dock, removed below
    O.stopMicTest();
    ['dock', 'setPanel'].forEach(function (k) {
      if (state[k] && state[k].parentNode) state[k].parentNode.removeChild(state[k]);
      state[k] = null;
    });
    O.stopMicMeter();
  }

  // ---- control dock: settings + the call controls, always on screen and draggable ----
  // Everything you'd reach for is here whatever is showing (chat hidden, cameras only, no call):
  // ⚙ settings; Call / Join + 📹 when you're not in the call; mic, camera, hide video, chat and
  // Leave when you are; voice-only people as name chips.
  function ensureDock() {
    if (state.dock && document.body.contains(state.dock)) return state.dock;
    var d = document.createElement('div');
    d.className = 'wp-dock';
    d.setAttribute('role', 'toolbar');
    d.setAttribute('aria-label', 'Watch Party controls');
    d.innerHTML =
      // Chat | Call | Settings (the chat button goes in first, see ensureButton)
      '<span class="wp-dk-grip" aria-hidden="true" title="Drag to move" data-wp-icon="drag_indicator"></span>' +
      '<span class="wp-dk-sep" data-wp="sepcall" aria-hidden="true"></span>' +
      '<span class="wp-dk-seg" data-wp="callseg">' +
      '<button type="button" class="wp-callbtn" data-wp="callbtn" data-wp-icon="call" data-state="hidden" aria-haspopup="menu" aria-expanded="false" hidden></button>' +
      '<span class="wp-dk-incall" data-wp="dkcall" hidden>' +
      '<button type="button" class="wp-cb" data-wp="callmic" data-wp-icon="mic" title="Mute" aria-label="Mute"></button>' +
      '<button type="button" class="wp-cb" data-wp="callcam" data-wp-icon="videocam_off" title="Camera" aria-label="Camera"></button>' +
      '<button type="button" class="wp-cb" data-wp="callpure" title="Pure call: the call fills the screen" aria-label="Pure call" aria-pressed="false" data-wp-icon="crop_free"></button>' +
      '<button type="button" class="wp-cb" data-wp="callpop" title="Video in a new tab" aria-label="Video in a new tab" aria-pressed="false" data-wp-icon="open_in_new"></button>' +
      '<button type="button" class="wp-cb wp-call-leave" data-wp="callleave">Leave</button></span></span>' +
      '<span class="wp-dk-sep" aria-hidden="true"></span>' +
      '<button type="button" class="wp-cb wp-dk-stk" data-wp="stickbtn" title="Stickers: drag an emote onto the movie" aria-label="Stickers" aria-expanded="false" data-wp-icon="emoji_emotions"></button>' +
      '<button type="button" class="wp-cb wp-dk-set" data-wp="settings" title="Settings" aria-label="Settings" aria-expanded="false" data-wp-icon="settings"></button>' +
      '<span class="wp-call-chips" data-wp="callchips"></span>' +
      '<button type="button" class="wp-call-audio" data-wp="callaudio" data-wp-icon="volume_up" style="display:none">Enable call audio</button>' +
      '<span class="wp-call-note" data-wp="callnote"></span>' +
      // Call -> voice or video
      '<div class="wp-callmenu" data-wp="callmenu" role="menu" hidden>' +
      '<button type="button" role="menuitem" data-wp="callbtnvoice" data-wp-icon="mic">Voice only</button>' +
      '<button type="button" role="menuitem" data-wp="callbtncam" data-wp-icon="videocam">Video</button></div>';
    contain(d);
    d.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || (e.target.closest && e.target.closest(NO_DRAG))) return;
      dragBox(e, d, { view: wholeView }, function (q) {
        // the sidebar docks on the half of the screen the pill was left on
        var side = q.left + q.width / 2 < window.innerWidth / 2 ? 'left' : 'right';
        var changed = side !== sidePref();
        if (changed) prefSet('wp_side', side);
        savePos('wp_dock_pos', d);
        prefSet('wp_set_pos', ''); // settings: beside the dock again
        if (changed) O.relayout();
        placeDock();
        placeSettings();
      });
    });
    document.body.appendChild(d);
    state.dock = d;
    ensureSettings();
    O.refreshDevices(); // ready before Settings first opens (enumerateDevices can be slow)
    O.wireDock();
    wireDockHide(d);
    O.renderDock(state.callSnap);
    placeDock();
    return d;
  }
  // Kept in the area over the movie. Default: the screen edge on the sidebar's side, middle —
  // where the chat button always was (a v18 chat-button spot is carried over).
  function placeDock() {
    var d = state.dock;
    if (!d || d.classList.contains('wp-box--drag')) return;
    var v = floatView(),
      pos = savedPos('wp_dock_pos') || savedPos('wp_btn_pos') || [sidePref() === 'left' ? 0 : 1, 0.5];
    // Measure at the left edge: a fixed box shrinks to the room right of it, so measured where it
    // sat near the right edge, the dock wrapped into rows and was placed that way.
    d.style.left = '0px';
    var at = floatPlace(pos[0], pos[1], d.offsetWidth, d.offsetHeight, v.w, v.h, v.x0);
    d.style.left = at.left + 'px';
    d.style.top = at.top + 'px';
    state.dockW = d.offsetWidth;
  }
  // The dock keeps out of the movie: gone dockIdleMs() after the mouse stops, back when it moves or
  // a message arrives. One size whenever it shows (no small pill that grows on hover: at the right
  // and bottom edges the growth had to go left/up and pulled the pill out from under the mouse).
  // The delay (or never) is the viewer's pick in Settings > Hide these controls.
  // Held up while it's in use (hovered, settings / Call menu open, keyboard focus in it, dragging,
  // or the browser wants a click to enable call audio).
  // Settings > Hide these controls: '3' / '10' = hide after that many seconds, '0' = never
  function dockIdleMs() {
    var v = prefGet('wp_dock_hide', '3');
    return v === '0' ? 0 : v === '10' ? 10000 : 3000;
  }
  // ...and stays while the page has no movie to keep out of (the party room's info view: __wpHost.infoUp())
  function dockHideMs() {
    var h = room(),
      calm = false;
    try {
      calm = !!(h && h.infoUp && h.infoUp());
    } catch (e) {}
    return calm ? 0 : dockIdleMs();
  }
  function dockBusy() {
    var d = state.dock,
      s = state.setPanel,
      m = d && d.querySelector('[data-wp="callmenu"]');
    // keyboard focus only: a clicked button keeps focus too, and must not pin the dock open
    var f = d && d.contains(document.activeElement) && document.activeElement;
    try {
      f = f && f.matches(':focus-visible');
    } catch (e) {}
    var t = state.tray;
    if (state.stkDrag || (t && t.style.display !== 'none')) return true;
    return !!(
      d &&
      (d.classList.contains('wp-box--drag') ||
        f ||
        (s && s.style.display !== 'none') ||
        (m && !m.hidden) ||
        (state.callSnap && state.callSnap.audioBlocked))
    );
  }
  function renderDockLook() {
    var d = state.dock;
    if (!d) return;
    var shown = !dockHideMs() || dockBusy() || state.dockHover || state.dockAwake;
    if (shown && !state.dockAwake) wakeDock(); // busy: count down again once it's done
    // Reappearing under a still-moving mouse: the click aimed at the Jellyfin page beneath it
    // must not land on Leave, so for a moment only the chat button takes a click.
    if (shown && d.classList.contains('wp-dock--gone')) state.dockShownAt = Date.now();
    d.classList.toggle('wp-dock--gone', !shown);
    if (d.offsetWidth !== state.dockW) {
      placeDock();
      placeSettings();
    }
  }
  function wakeDock() {
    var now = Date.now();
    if (state.dockAwake && now - (state.dockWokeAt || 0) < 250) return; // mousemove fires a lot
    state.dockWokeAt = now;
    if (state.dockIdleTimer) clearTimeout(state.dockIdleTimer);
    state.dockIdleTimer = null;
    if (dockHideMs())
      state.dockIdleTimer = setTimeout(function () {
        state.dockIdleTimer = null;
        state.dockAwake = false;
        renderDockLook();
      }, dockHideMs());
    if (!state.dockAwake) {
      state.dockAwake = true;
      renderDockLook();
    }
  }
  function wireDockHide(d) {
    d.addEventListener('mouseenter', function () {
      state.dockHover = true;
      renderDockLook();
    });
    d.addEventListener('mouseleave', function () {
      state.dockHover = false;
      wakeDock();
      renderDockLook();
    });
    d.addEventListener('focusout', function () {
      setTimeout(renderDockLook, 0);
    });
    d.addEventListener(
      'click',
      function (e) {
        // just reappeared (renderDockLook): anything but the chat button waits until it can be seen
        // (mouse clicks only: detail 0 = keyboard or script, which aim at a control they can see)
        if (
          e.detail > 0 &&
          Date.now() - (state.dockShownAt || 0) < DOCK_SHOW_GUARD_MS &&
          !(e.target.closest && e.target.closest('.wp-btn'))
        ) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true
    );
    if (!state.dockWakeWired) {
      // once per page: the dock may be rebuilt
      state.dockWakeWired = true;
      ['mousemove', 'pointerdown', 'touchstart', 'wheel'].forEach(function (t) {
        document.addEventListener(
          t,
          function () {
            wakeDock();
          },
          { capture: true, passive: true }
        );
      });
    }
    state.dockAwake = false;
    wakeDock();
  }

  // ---- movie volume: Jellyfin's player (the party room has its own, in its tune panel) ----
  // 0..MOVIE_VOL_MAX of jellyfin-web's own volume, this browser's (wp_movie_vol): a gain and a soft
  // clipper in an AudioContext, so jellyfin-web's slider and live audio's mute shadow work as before.
  // An element is routed only once it's not 100% and the context runs (a click after a reload); then
  // it stays routed (createMediaElementSource is once per element, and jellyfin-web reuses its
  // <video> across items: el.__wpMv keeps its nodes). Live audio (local-copy.js: another sound track
  // over a copy) plays from its own <audio>, outside this.
  var MOVIE_VOL_MAX = 1.5,
    mvol = { ctx: null, waiting: false };
  function movieVol() {
    var v = +prefGet('wp_movie_vol', '1');
    return isFinite(v) ? Math.max(0, Math.min(MOVIE_VOL_MAX, v)) : 1;
  }
  function applyMovieVol() {
    var el = room() ? null : movieVideo(),
      v = movieVol(),
      b = el && el.__wpMv;
    if (!el || (!b && v === 1)) return;
    if (!mvol.ctx && window.AudioContext) {
      try {
        mvol.ctx = new AudioContext();
        mvol.ctx.onstatechange = applyMovieVol;
      } catch (e) {
        return;
      }
    }
    var ctx = mvol.ctx;
    if (!ctx) return;
    if (ctx.state !== 'running') {
      ctx.resume().then(null, function () {});
      if (!mvol.waiting) {
        mvol.waiting = true;
        document.addEventListener(
          'pointerdown',
          function () {
            mvol.waiting = false;
            ctx.resume().then(applyMovieVol, function () {});
          },
          { once: true, capture: true }
        );
      }
      if (!b) return;
    }
    if (!b) {
      try {
        var src = ctx.createMediaElementSource(el),
          gain = ctx.createGain(),
          lim = ctx.createWaveShaper();
        lim.curve = clipCurve(MOVIE_VOL_MAX);
        src.connect(gain);
        gain.connect(lim);
        lim.connect(ctx.destination);
        b = el.__wpMv = { gain: gain };
      } catch (e) {
        return;
      }
    }
    b.gain.gain.value = v / MOVIE_VOL_MAX; // (the curve scales it back up)
  }
  function setMovieVol(v) {
    v = Math.max(0, Math.min(MOVIE_VOL_MAX, +v || 0));
    if (v === 1) {
      try {
        localStorage.removeItem('wp_movie_vol');
      } catch (e) {}
    } else prefSet('wp_movie_vol', String(v));
    applyMovieVol(); // (from the slider's input: a gesture, so the context runs)
  }

  // ---- Settings > You: the same nickname / color as /nickname and /color ----
  // The swatches are COLOR_NAMES' colors, once each (gray and grey are one).
  function colorSwatches() {
    var out = [],
      seen = {};
    for (var k in COLOR_NAMES) {
      if (!Object.prototype.hasOwnProperty.call(COLOR_NAMES, k) || seen[COLOR_NAMES[k]]) continue;
      seen[COLOR_NAMES[k]] = true;
      out.push({ name: k, hex: COLOR_NAMES[k] });
    }
    return out;
  }
  function profileNote(s, text) {
    var n = s.querySelector('[data-wp="setmenote"]');
    n.textContent = text || '';
    n.style.display = text ? '' : 'none';
  }
  // Like /color: the server answers with a `profile` frame (dark colors lifted), which redraws this.
  function pickColor(s, hex) {
    if (hex === (state.color || '')) return;
    if (!sendControl({ type: 'color', color: hex })) profileNote(s, 'Not connected: your color was not changed.');
  }
  function wireProfileControls(s) {
    var box = s.querySelector('[data-wp="setcolors"]');
    colorSwatches().forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wp-swatch';
      b.style.background = c.hex;
      b.setAttribute('data-hex', c.hex);
      b.title = c.name;
      b.setAttribute('aria-label', c.name);
      b.addEventListener('click', function () {
        pickColor(s, c.hex);
      });
      box.appendChild(b);
    });
    // any other color: the browser's own picker, under a rainbow swatch (its value once picked)
    var own = document.createElement('label');
    own.className = 'wp-swatch wp-swatch-own';
    own.title = 'Any color';
    own.innerHTML = '<input type="color" data-wp="setcolorown" aria-label="Any color">';
    box.appendChild(own);
    own.querySelector('input').addEventListener('change', function (e) {
      var hex = parseColor(e.target.value);
      if (hex) pickColor(s, hex);
    });
    s.querySelector('[data-wp="setcolor0"]').addEventListener('click', function () {
      pickColor(s, '');
    });
    // saved on Enter or on leaving the field; asked once until the server answers
    var nick = s.querySelector('[data-wp="setnick"]');
    function commitNick() {
      var n = cleanNick(nick.value);
      nick.value = n;
      if (n === (state.nick || '') || n === state.nickAsked) return;
      if (sendControl({ type: 'nick', nick: n })) {
        state.nickAsked = n;
        return;
      }
      profileNote(s, 'Not connected: your name was not changed.');
      nick.value = state.nick || '';
    }
    nick.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return; // the IME's own Enter / Escape
      if (e.key === 'Enter') {
        e.preventDefault();
        commitNick();
        nick.blur();
      } else if (e.key === 'Escape') nick.value = state.nick || ''; // (the panel then closes)
    });
    nick.addEventListener('change', commitNick);
  }
  function renderProfileControls(s) {
    var nick = s.querySelector('[data-wp="setnick"]');
    nick.placeholder = state.user ? String(state.user) : 'Your Jellyfin name';
    if (document.activeElement !== nick) nick.value = state.nick || '';
    var cur = validColor(state.color).toLowerCase(),
      inPalette = false;
    var bs = s.querySelectorAll('.wp-swatch[data-hex]');
    for (var i = 0; i < bs.length; i++) {
      var on = bs[i].getAttribute('data-hex') === cur;
      if (on) inPalette = true;
      bs[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var own = s.querySelector('.wp-swatch-own'),
      ownIn = own.querySelector('input'),
      mine = !!cur && !inPalette;
    own.classList.toggle('wp-swatch--on', mine);
    own.style.background = mine ? cur : '';
    if (document.activeElement !== ownIn) ownIn.value = cur || '#5b9cff';
    var me = s.querySelector('[data-wp="setme"]');
    me.textContent = displayName(state.nick, state.user) || 'you'; // textContent — XSS-safe
    me.style.color = cur || colorForUser(state.user);
    s.querySelector('[data-wp="setcolor0"]').disabled = !cur;
  }

  // ---- settings panel (⚙ in the dock): every setting in one place, under three tabs ----
  // General: you (name, color), how the chat sits, what shows over the video, these controls. Call: how
  // its video sits and, in a call, its people and quality. Devices: microphone, camera, speaker. The
  // panel keeps one size whichever is shown (chat-overlay.css), so the tabs never move under the mouse.
  var SET_TABS = ['general', 'call', 'devices'];
  function setTab(tab, focus) {
    var s = state.setPanel;
    state.setTab = SET_TABS.indexOf(tab) < 0 ? 'general' : tab;
    if (!s) return;
    var tabs = s.querySelectorAll('[data-tab]'),
      panes = s.querySelectorAll('[data-pane]'),
      i;
    for (i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-tab') === state.setTab;
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
      tabs[i].tabIndex = on ? 0 : -1;
      if (on && focus) tabs[i].focus();
    }
    for (i = 0; i < panes.length; i++) panes[i].hidden = panes[i].getAttribute('data-pane') !== state.setTab;
  }
  function ensureSettings() {
    if (state.setPanel && document.body.contains(state.setPanel)) return state.setPanel;
    var s = document.createElement('div');
    s.className = 'wp-setpanel';
    s.setAttribute('data-wp', 'laymenu');
    s.style.display = 'none';
    s.innerHTML =
      // three tabs (setTab): what is yours and how the chat sits; the call; its microphone, camera and speaker
      '<div class="wp-set-tabs" role="tablist" aria-label="Settings" data-wp="settabs">' +
      '<button type="button" role="tab" data-tab="general" id="wp-set-tab-general" aria-controls="wp-set-pane-general">General</button>' +
      '<button type="button" role="tab" data-tab="call" id="wp-set-tab-call" aria-controls="wp-set-pane-call">Call</button>' +
      '<button type="button" role="tab" data-tab="devices" id="wp-set-tab-devices" aria-controls="wp-set-pane-devices">Devices</button></div>' +
      // ---- General ----
      '<div class="wp-set-pane" role="tabpanel" data-pane="general" id="wp-set-pane-general" aria-labelledby="wp-set-tab-general">' +
      '<div class="wp-set-sec">You</div>' +
      '<div class="wp-set-row"><span class="wp-set-lbl">Name</span>' +
      '<input type="text" class="wp-set-sel" data-wp="setnick" maxlength="64" spellcheck="false" autocomplete="off" aria-label="Your name in the chat"></div>' +
      '<div class="wp-set-swatches" role="group" aria-label="Your color" data-wp="setcolors"></div>' +
      '<div class="wp-set-row"><span class="wp-set-note wp-set-me">Everyone sees <b data-wp="setme"></b></span>' +
      '<button type="button" class="wp-cb wp-set-btn" data-wp="setcolor0" title="Back to the color picked from your account name">Default color</button></div>' +
      '<div class="wp-set-note wp-set-warn" data-wp="setmenote" style="display:none"></div>' +
      '<div class="wp-set-sec">Chat</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Chat layout" data-wp="setchat">' +
      '<button type="button" role="radio" data-mode="sidebar">Sidebar</button>' +
      '<button type="button" role="radio" data-mode="float">Floating</button></div>' +
      '<label class="wp-lay-alpha" data-wp="layalpharow"><span>Background</span>' +
      '<input type="range" min="10" max="95" step="5" data-wp="layalpha" aria-label="Floating chat background opacity when idle">' +
      '<output data-wp="layalphaval"></output></label>' +
      '<div class="wp-set-sec">Over the video</div>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="setfxstk"> Stickers from others</label>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="setfxtoast"> Message pop-ups</label>' +
      '<div class="wp-set-sec">Hide these controls</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Hide these controls" data-wp="setdockhide">' +
      '<button type="button" role="radio" data-mode="0" title="Always show the full controls">Never</button>' +
      '<button type="button" role="radio" data-mode="3" title="Hide 3 s after the mouse stops">After 3 s</button>' +
      '<button type="button" role="radio" data-mode="10" title="Hide 10 s after the mouse stops">After 10 s</button></div>' +
      '<div data-wp="setmvolsec"><div class="wp-set-sec">Movie volume</div>' +
      '<label class="wp-lay-alpha"><span>Volume</span>' +
      '<input type="range" min="0" max="150" step="1" data-wp="setmvol" aria-label="Movie volume, on top of Jellyfin\'s own">' +
      '<output data-wp="setmvolval"></output></label>' +
      '<div class="wp-set-note">On top of Jellyfin\'s own volume, in this browser only. Past 100% the sound is boosted.</div></div>' +
      '<div data-wp="setcopysec" style="display:none"><div class="wp-set-sec">Party copies</div>' +
      '<div class="wp-set-row"><span class="wp-set-note" data-wp="setcopynote"></span>' +
      '<button type="button" class="wp-cb wp-set-btn" data-wp="setcopies">Manage…</button></div></div>' +
      '</div>' +
      // ---- Call: how its video sits, and (in a call) its people and its quality ----
      '<div class="wp-set-pane" role="tabpanel" data-pane="call" id="wp-set-pane-call" aria-labelledby="wp-set-tab-call" hidden>' +
      '<div class="wp-set-sec">Video</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Video layout" data-wp="setvideo">' +
      '<button type="button" role="radio" data-mode="sidebar">Sidebar</button>' +
      '<button type="button" role="radio" data-mode="float">Floating</button></div>' +
      '<div class="wp-set-note">The sidebar sits on the side the chat button is on: drag the button across to switch.</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Video view" data-wp="setview">' +
      '<button type="button" role="radio" data-mode="speaker" title="Whoever is talking large, the others in a strip">Speaker</button>' +
      '<button type="button" role="radio" data-mode="everyone" title="A picture per person">Everyone</button></div>' +
      '<div class="wp-set-row"><span class="wp-set-lbl">Cameras shown</span>' +
      '<select class="wp-set-sel" data-wp="setcammax" aria-label="Cameras shown"></select></div>' +
      '<div class="wp-set-note">With more people than that, whoever talks comes in. Pin or hide someone under People, or on their picture.</div>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="layself"> Show my camera</label>' +
      '<div data-wp="setpuresec"><label class="wp-q-hp"><input type="checkbox" data-wp="setpure"> Pure call — the call fills everyone\'s screen, up to 1080p</label>' +
      '<div class="wp-set-note">For everyone in the call (also the dock\'s Pure call button). Turning it on pauses whatever is playing.</div></div>' +
      '<div data-wp="peoplesec"><div class="wp-set-sec">People</div><div class="wp-people" data-wp="people"></div></div>' +
      '<div class="wp-call-q" data-wp="callqpanel">' +
      '<div class="wp-set-sec">Call quality</div>' +
      '<div class="wp-q-row"><span>Send video</span><select data-wp="cap-up-v"></select><select data-wp="cap-up-a"></select></div>' +
      '<div class="wp-q-row"><span>Receive video</span><select data-wp="cap-down-v"></select><select data-wp="cap-down-a"></select></div>' +
      '<div class="wp-q-row wp-q-prio"><span>When tight</span><select data-wp="prio" aria-label="When the connection is tight">' +
      '<option value="movie">Movie first (cameras step down)</option><option value="cams">Cameras first (the movie may drop quality or pause to buffer)</option></select></div>' +
      '<div class="wp-set-note">While the movie is paused or an episode is starting, cameras are never stepped down for it.</div></div>' +
      '<div class="wp-set-sec">Call photos</div>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="setphotos"> Allow call photos</label>' +
      '<div class="wp-set-note" data-wp="photonote"></div>' +
      '<div class="wp-set-note">Like FaceTime photos: the other person\'s browser takes the photo with their camera at its best quality. ' +
      'Works only when everyone in the call has this on, and you always see when someone takes yours.</div>' +
      '</div>' +
      // ---- Devices: what the call hears and sees you with, and plays through ----
      '<div class="wp-set-pane" role="tabpanel" data-pane="devices" id="wp-set-pane-devices" aria-labelledby="wp-set-tab-devices" hidden>' +
      '<div class="wp-set-sec">Microphone</div>' +
      '<select class="wp-set-sel" data-wp="devmic" aria-label="Microphone"></select>' +
      '<div class="wp-set-row"><div class="wp-q-meter" title="Your microphone level"><i data-wp="callmeter"></i></div>' +
      '<button type="button" class="wp-cb wp-set-btn" data-wp="mictest">Test mic</button></div>' +
      '<div class="wp-set-note wp-set-warn" data-wp="micnote"></div>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="procns"> Noise suppression</label>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="procec"> Echo cancellation (turn off with headphones)</label>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="procagc"> Automatic volume</label>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="setvoiceiso"> Voice isolation (filters background noise, quiet between words)</label>' +
      '<div class="wp-set-note" data-wp="voiceisonote"></div>' +
      '<div class="wp-set-sec">Camera</div>' +
      '<select class="wp-set-sel" data-wp="devcam" aria-label="Camera"></select>' +
      '<div class="wp-set-note wp-set-warn" data-wp="camnote"></div>' +
      '<div data-wp="spksec"><div class="wp-set-sec">Speaker</div>' +
      '<div class="wp-set-row"><select class="wp-set-sel" data-wp="devspk" aria-label="Speaker"></select>' +
      '<button type="button" class="wp-cb wp-set-btn" data-wp="spktest">Test</button></div>' +
      '<div class="wp-set-note wp-set-warn" data-wp="spknote"></div>' +
      '<div class="wp-set-note">Moves call voices only — the movie plays through your system\'s output.</div></div>' +
      '<div class="wp-set-note" data-wp="devnote"></div>' +
      '</div>' +
      // under every tab: the viewers' guide (web/help.html; on Jellyfin's own page this and /help are the
      // ways to it), this server's /admin for a Jellyfin administrator, and in a party room, signing out
      '<div class="wp-set-foot">' +
      '<a data-wp="sethelp" target="_blank" rel="noopener" title="The guide to Watch Party: rooms, downloads, chat and calls (a new tab)">How it works</a>' +
      '<span data-wp="setadminsec" style="display:none">' +
      '<a data-wp="setadmin" target="_blank" rel="noopener" ' +
      'title="This watch party server\'s own settings, for Jellyfin administrators (a new tab)">Server settings</a></span>' +
      '<button type="button" class="wp-set-out" data-wp="setsignout" style="display:none" ' +
      'title="Forget this browser\'s Jellyfin sign-in">Sign out</button>' +
      '</div>';
    s.querySelector('[data-wp="sethelp"]').href = BASE + '/help.html';
    s.querySelector('[data-wp="setadmin"]').href = BASE + '/admin';
    // the tabs: a click, or the arrow keys along them
    var tabs = s.querySelector('[data-wp="settabs"]');
    tabs.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-tab]');
      if (b) setTab(b.getAttribute('data-tab'));
    });
    tabs.addEventListener('keydown', function (e) {
      var step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      setTab(SET_TABS[(SET_TABS.indexOf(state.setTab) + step + SET_TABS.length) % SET_TABS.length], true);
    });
    s.querySelector('[data-wp="setsignout"]').addEventListener('click', function () {
      var r = room();
      if (r && r.signOut) r.signOut();
    });
    contain(s, '.wp-setpanel');
    s.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') toggleSettings(false);
    });
    // dragged from anywhere but its controls and a tab's scrollbar; it stays where it's left (wp_set_pos)
    // until the dock is moved, which brings it back beside the dock
    s.addEventListener('pointerdown', function (e) {
      if (
        e.button !== 0 ||
        (e.target.closest && e.target.closest(NO_DRAG)) ||
        (e.target.classList && e.target.classList.contains('wp-set-pane') && e.offsetX >= e.target.clientWidth)
      )
        return;
      dragBox(e, s, { view: wholeView }, function (q) {
        // (the whole window, as placeSettings)
        var fr = floatFrac(q.left, q.top, q.width, q.height, window.innerWidth, window.innerHeight, 0);
        prefSet('wp_set_pos', fr.fx.toFixed(4) + ',' + fr.fy.toFixed(4));
      });
    });
    wireProfileControls(s);
    document.body.appendChild(s);
    state.setPanel = s;
    // a click anywhere else closes it (the dock's ⚙ toggles it itself); registered once
    if (!state.setOutside)
      document.addEventListener('mousedown', function (e) {
        var sp = state.setPanel,
          dk = state.dock;
        if (!sp || sp.style.display === 'none') return;
        if (sp.contains(e.target) || (dk && dk.contains(e.target))) return;
        toggleSettings(false);
      });
    state.setOutside = true;
    return s;
  }
  // Where the viewer dragged it, else next to the dock, never over it (its ⚙ must stay clickable
  // to close): above or below it when there's room, else beside it (on the side facing the
  // middle), clamped to the window.
  function placeSettings() {
    var s = state.setPanel,
      d = state.dock;
    if (!s || !d || s.style.display === 'none' || s.classList.contains('wp-box--drag')) return;
    var pos = savedPos('wp_set_pos');
    if (pos) {
      var at = floatPlace(pos[0], pos[1], s.offsetWidth, s.offsetHeight, window.innerWidth, window.innerHeight, 0);
      s.style.left = at.left + 'px';
      s.style.top = at.top + 'px';
      return;
    }
    var r = d.getBoundingClientRect(),
      M = FLOAT_MARGIN,
      G = 8,
      vw = window.innerWidth,
      vh = window.innerHeight;
    var w = s.offsetWidth,
      h = s.offsetHeight,
      left,
      top;
    var above = r.top - G - M >= h,
      below = vh - r.bottom - G - M >= h;
    if (above || below) {
      left = Math.min(vw - w - M, Math.max(M, r.right - w));
      top = above && (r.top > vh / 2 || !below) ? r.top - h - G : r.bottom + G;
    } else {
      left = r.left + r.width / 2 > vw / 2 ? r.left - w - G : r.right + G;
      left = Math.min(vw - w - M, Math.max(M, left));
      top = Math.min(vh - h - M, Math.max(M, r.bottom - h));
    }
    // Never over the floating chat: the Background slider's effect must stay visible (the chat's
    // default spot is right under the dock). Beside the chat instead, on whichever side fits.
    var p = state.panel;
    if (p && document.body.classList.contains('wp-chat-float')) {
      var c = p.getBoundingClientRect();
      if (left < c.right && left + w > c.left && top < c.bottom && top + h > c.top) {
        var toLeft = c.left - G - w,
          toRight = c.right + G;
        if (toLeft >= M && (r.left + r.width / 2 > vw / 2 || toRight + w > vw - M)) left = toLeft;
        else if (toRight + w <= vw - M) left = toRight;
      }
    }
    s.style.left = left + 'px';
    s.style.top = top + 'px';
  }
  // Settings > Server: the way to this server's /admin, shown to a Jellyfin administrator only (that
  // page asks for an administrator's sign-in itself: this only spares everyone else a link that
  // leads nowhere). Looked up each time the panel opens (who is signed in to Jellyfin's page can
  // change without a reload). On Jellyfin's page: Jellyfin's own word for its signed-in user. In a
  // party room: the watchparty server's, as on its homepage (room-home.js isAdmin asks /rooms.json).
  function adminNow() {
    // -> true / false, or a promise of it
    var no = function () {
      return false;
    };
    try {
      var r = room();
      if (r)
        return r.admin
          ? r.admin().then(function (yes) {
              return yes === true;
            }, no)
          : false;
      var a = host().apiClient(),
        u = a && a._currentUser;
      if (u && u.Policy) return isAdminUser(u);
      if (a && a.getCurrentUser) return a.getCurrentUser().then(isAdminUser, no);
    } catch (e) {}
    return false;
  }
  function checkAdmin() {
    var now = adminNow();
    if (typeof now === 'boolean') {
      state.admin = now;
      return;
    }
    now.then(function (yes) {
      if (yes === state.admin) return;
      state.admin = yes;
      renderSettings(); // (the panel is a row taller or shorter: placed again, clear of the dock)
      placeSettings();
    });
  }
  function toggleSettings(force) {
    var s = state.setPanel;
    if (!s) return;
    var open = typeof force === 'boolean' ? force : s.style.display === 'none';
    if (open) {
      O.toggleCallMenu(false);
      if (state.tray) O.toggleTray(false);
    }
    s.style.display = open ? '' : 'none';
    if (open) {
      // the tab it was left on; the first time it opens in a call, the call's (its people, its quality)
      var inCallNow = !!(state.callSnap && state.callSnap.inCall);
      if (inCallNow && !state.setTabInCall) state.setTab = 'call';
      state.setTabInCall = inCallNow;
      setTab(state.setTab);
      O.refreshDevices();
      checkAdmin();
      renderSettings();
      placeSettings();
    } else {
      O.stopMicTest();
      O.stopMicMeter();
      renderSettings();
    }
    renderDockLook();
  }
  // Mirrors the prefs into the panel whenever the layout is applied (in or out of a call).
  function renderSettings() {
    var s = state.setPanel,
      btn = state.dock && state.dock.querySelector('[data-wp="settings"]');
    if (!s || !btn) return;
    var open = s.style.display !== 'none';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.classList.toggle('wp-cb--on', open);
    if (!open) return;
    renderProfileControls(s);
    s.querySelector('[data-wp="setadminsec"]').style.display = state.admin ? '' : 'none';
    s.querySelector('[data-wp="setsignout"]').style.display = room() && room().signOut ? '' : 'none';
    var prefs = layoutPrefs(),
      inCall = !!(state.callSnap && state.callSnap.inCall);
    var seg = function (name, cur) {
      var bs = s.querySelectorAll('[data-wp="' + name + '"] [data-mode]');
      for (var i = 0; i < bs.length; i++)
        bs[i].setAttribute('aria-checked', bs[i].getAttribute('data-mode') === cur ? 'true' : 'false');
    };
    seg('setdockhide', String(dockIdleMs() / 1000));
    s.querySelector('[data-wp="setfxstk"]').checked = O.fxPref('wp_fx_stickers');
    s.querySelector('[data-wp="setfxtoast"]').checked = O.fxPref('wp_fx_toasts');
    // movie volume: Jellyfin's player only (a party room's is in its own tune panel)
    s.querySelector('[data-wp="setmvolsec"]').style.display = room() ? 'none' : '';
    var mv = s.querySelector('[data-wp="setmvol"]'),
      mvPct = String(Math.round(movieVol() * 100));
    if (mv.value !== mvPct && document.activeElement !== mv) mv.value = mvPct;
    s.querySelector('[data-wp="setmvolval"]').textContent = mv.value + '%';
    // party copies (local-copy.js): only when the server allows them
    var lc = window.__wpLocalCopy,
      lcOn = !!(lc && lc.enabled());
    s.querySelector('[data-wp="setcopysec"]').style.display = lcOn ? '' : 'none';
    if (lcOn) s.querySelector('[data-wp="setcopynote"]').textContent = lc.summary();
    seg('setchat', prefs.chatMode);
    seg('setvideo', prefs.videoMode);
    seg('setview', prefs.view);
    var cm = s.querySelector('[data-wp="setcammax"]');
    if (!cm.options.length)
      CAM_MAX.forEach(function (n) {
        var o = document.createElement('option');
        o.value = String(n);
        o.textContent = n ? String(n) : 'All';
        cm.appendChild(o);
      });
    if (document.activeElement !== cm) cm.value = String(prefs.camMax);
    s.querySelector('[data-wp="layalpharow"]').style.display = prefs.chatMode === 'float' ? '' : 'none';
    var al = s.querySelector('[data-wp="layalpha"]'),
      pct = String(Math.round(chatAlpha() * 100));
    if (al.value !== pct && document.activeElement !== al) al.value = pct;
    s.querySelector('[data-wp="layalphaval"]').textContent = al.value + '%';
    s.querySelector('[data-wp="layself"]').checked = prefs.self;
    s.querySelector('[data-wp="setpure"]').checked = prefs.pure;
    s.querySelector('[data-wp="setpuresec"]').style.display = inCall ? '' : 'none';
    var ph = state.callSnap && state.callSnap.photos,
      phMine = ph ? !!ph.mine : prefGet('wp_call_photos', '0') === '1';
    s.querySelector('[data-wp="setphotos"]').checked = phMine;
    var phNote = photoStatus(ph, inCall, phMine),
      phEl = s.querySelector('[data-wp="photonote"]');
    phEl.textContent = phNote;
    phEl.style.display = phNote ? '' : 'none';
    // voice isolation: the setting, and in a call what actually happened
    var vi = state.callSnap && state.callSnap.local && state.callSnap.local.voiceIso;
    s.querySelector('[data-wp="setvoiceiso"]').checked = vi ? !!vi.want : prefGet('wp_voiceiso', '0') === '1';
    var viNote =
      !inCall || !vi || !vi.want
        ? ''
        : vi.state === 'on'
          ? 'On.'
          : vi.state === 'starting'
            ? 'Starting…'
            : vi.state === 'failed'
              ? "Couldn't start (" + (vi.err || 'error') + ') — using your normal microphone.'
              : '';
    s.querySelector('[data-wp="voiceisonote"]').textContent = viNote;
    s.querySelector('[data-wp="voiceisonote"]').style.display = viNote ? '' : 'none';
    // call quality needs a call: shown (with the live mic meter) only while in one
    var q = s.querySelector('[data-wp="callqpanel"]');
    q.style.display = inCall ? '' : 'none';
    if (inCall) O.renderCallQuality();
    O.renderDevices(s, inCall);
    O.renderPeople(s, inCall);
    // the level meter: your live call mic, or the pre-join test stream
    var snapL = state.callSnap && state.callSnap.local;
    var live =
      inCall && snapL && snapL.stream
        ? snapL.stream.getAudioTracks()[0]
        : state.micTest
          ? state.micTest.getAudioTracks()[0]
          : null;
    if (live && (!O.meter || O.meter.track !== live)) O.startMicMeter(live);
    else if (!live && O.meter) O.stopMicMeter();
    // rows come and go (slider, call quality): re-place so it never grows over the dock
    if (s.offsetHeight !== state.setH) {
      state.setH = s.offsetHeight;
      placeSettings();
    }
  }

  // ---- WS lifecycle ----
  // The page's Jellyfin access token. The server asks Jellyfin whose it is, and THAT account is
  // who this socket is, whatever `user` says (review 2026-10-10: any name could be typed there).
  function accessToken() {
    if (room()) {
      try {
        return String(room().token() || '');
      } catch (e) {
        return '';
      }
    }
    try {
      var a = api(),
        t = a && typeof a.accessToken === 'function' ? a.accessToken() : null;
      if (t) return String(t);
    } catch (e) {}
    try {
      var creds = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
      var srv = (creds.Servers || [])[0] || {};
      return srv.AccessToken ? String(srv.AccessToken) : '';
    } catch (e2) {
      return '';
    }
  }
  // The server's refusal of a hello: it couldn't confirm who this is.
  var AUTH_TEXT = {
    'not-invited': 'This room is invite-only.',
    'room-deleted': 'This room was deleted.',
    auth: "Couldn't confirm your Jellyfin sign-in. Reload the page (sign in again if it keeps happening).",
    'auth-unavailable': "Can't reach Jellyfin to confirm your sign-in. Retrying…"
  };
  function connStatus(fallback) {
    return state.authFail === 'auth' ? 'not signed in' : state.authFail ? 'waiting for Jellyfin…' : fallback;
  }
  // What each chat-socket frame does (connect's onmessage); call frames go to call.js (toCall).
  function onAuthError(m) {
    // said once per episode, not per retry; the socket closes and retries with backoff
    if (state.authFail !== m.reason && state.panel) addSystemLine(state.panel, '— ' + AUTH_TEXT[m.reason] + ' —');
    state.authFail = m.reason;
    state.backoff = Math.max(state.backoff, 8000);
  }
  function onJoined(m) {
    state.authFail = null;
    renderTyping([]);
    setPresence(m.present || []);
    applyProfile(m, false);
    state.reactionSet = Array.isArray(m.reactionSet) ? m.reactionSet : [];
    state.rowsById = {};
    state.msgRowCount = 0;
    state.lastMsgMeta = null;
    state.dividerShown = false;
    // A fresh Room's next_id() restarts at 1 (see reply_wire's docstring server-side),
    // so a chip held across a reconnect points at an id that now belongs to some other
    // message, or none at all. The chip lives in the form, not in [data-wp="msgs"], so
    // it survives this reset on its own and must be cleared alongside it.
    cancelReply();
    var box = state.panel.querySelector('[data-wp="msgs"]');
    box.innerHTML = '';
    // forEach passes the index as the 2nd argument — wrap it, or every history message
    // but the first would be treated as a live arrival.
    (m.history || []).forEach(function (hm) {
      addMessage(hm, true);
    });
    state.unread = 0;
    renderBadge();
    clearNewbar(state.panel);
    if (typeof m.emoteRev === 'number' && m.emoteRev !== state.emoteRev) loadEmotes();
    O.toCall({ type: 'joined', room: m.room, call: m.call });
    O.clearStickers();
    (m.stickers || []).forEach(function (x) {
      x.replayed = true;
      O.addSticker(x);
    });
    state.subOffsets = subOffsetMap(m.suboffsets);
    noteBuild(m.build);
  }
  function onReact(m) {
    var rrow = state.rowsById[String(m.id)];
    if (rrow) {
      rrow._wpReactions = rrow._wpReactions || {};
      if (m.users && m.users.length) rrow._wpReactions[m.emoji] = m.users;
      else delete rrow._wpReactions[m.emoji];
      renderReacts(rrow);
    }
  }
  var FRAMES = {
    joined: onJoined,
    msg: function (m) {
      addMessage(m);
    },
    react: onReact,
    present: function (m) {
      setPresence(m.users || []);
    },
    typing: function (m) {
      renderTyping(m.users || []);
    },
    emotes: function (m) {
      if (m.rev !== state.emoteRev) loadEmotes();
    },
    profile: function (m) {
      applyProfile(m, true);
    },
    sticker: function (m) {
      O.addSticker(m);
    },
    unsticker: function (m) {
      O.removeSticker(m.id, true);
    },
    'sticker-no': function (m) {
      O.onStickerNo(m);
    },
    suboffset: function (m) {
      onSubOffset(m);
    },
    'room-deleted': function () {
      state.authFail = 'room-deleted';
    }
  };

  function connect() {
    if (state.ws || !state.groupId) return;
    setStatus(connStatus('connecting…'));
    // (a party room page hands over a channel on its own socket: one socket per tab)
    var ws = host().socket ? host().socket() : new WebSocket(WS_URL);
    state.ws = ws;
    ws.onopen = function () {
      if (!state.authFail) state.backoff = 1000;
      ws.send(
        JSON.stringify({
          type: 'hello',
          groupId: state.groupId,
          user: state.user || 'guest',
          nick: state.nick || '',
          color: state.color || '',
          token: accessToken()
        })
      );
    };
    ws.onmessage = function (e) {
      var m;
      try {
        m = JSON.parse(e.data);
      } catch (x) {
        return;
      }
      if (m.type === 'error' && AUTH_TEXT[m.reason]) {
        onAuthError(m);
        return;
      }
      var t = String(m.type); // (own keys only: a 'constructor' frame is nothing)
      var h = own(O.CALL_FRAMES, t) ? O.toCall : own(FRAMES, t) ? FRAMES[t] : null;
      if (h) h(m);
    };
    ws.onclose = function () {
      state.ws = null;
      setStatus(connStatus('reconnecting…'));
      state.typingActive = false;
      if (state.typingTimer) {
        clearTimeout(state.typingTimer);
        state.typingTimer = null;
      }
      renderTyping([]);
      // (invite-only, or deleted: retrying won't change it -- and a retry would re-make a deleted room)
      if (state.groupId && state.authFail !== 'not-invited' && state.authFail !== 'room-deleted')
        setTimeout(connect, (state.backoff = Math.min(state.backoff * 2, 15000)));
    };
    ws.onerror = function () {
      try {
        ws.close();
      } catch (x) {}
    };
  }

  function disconnect() {
    O.clearStickers();
    state.typingActive = false;
    if (state.typingTimer) {
      clearTimeout(state.typingTimer);
      state.typingTimer = null;
    }
    renderTyping([]); // onclose is unhooked below: "X is typing" would ride into the next room
    state.groupId = null;
    if (state.ws) {
      try {
        state.ws.onopen = state.ws.onmessage = state.ws.onerror = state.ws.onclose = null;
        state.ws.close();
      } catch (x) {}
      state.ws = null;
    }
  }

  // ---- subtitle offset: a fine tuner, and one offset per item for the whole room ----
  // jellyfin-web's slider spans ±300 s since 95c1e9b: a few hundred pixels, ~2 s a pixel. Under it
  // goes a fine slider, ±SUB_FINE_S around wherever the offset stands when it's grabbed, and 0.1 s
  // nudges. Everything goes through the slider's own updateOffset (jellyfin-web: value, player, label).
  // The room keeps one offset per item (server: Room.suboffsets). jellyfin-web resets the player's at
  // every item start and subtitle track change, and its setSubtitleOffset only shifts cues by the
  // difference from the offset the player already holds -- so the room's is just applied again
  // every tick, except while this viewer is tuning.
  var SUB_FINE_S = 5,
    SUB_NUDGE_S = 0.1,
    SUB_SEND_MS = 250,
    SUB_QUIET_MS = 2000,
    SUB_NOTE_MS = 1500;
  var sub = { held: false, localAt: 0, anchor: 0, sendT: null, noteT: {} };
  function subSlider() {
    var s = document.querySelector('.subtitleSyncSlider');
    return s && typeof s.updateOffset === 'function' ? s : null;
  }
  function nowItemKey() {
    var it = null;
    try {
      var pm = window.__jfPM;
      if (pm) it = pm.currentItem(pm.getCurrentPlayer());
    } catch (e) {}
    if (!it) it = hostNowItem();
    return subItemKey(it && it.Id);
  }
  function addSubFine(s) {
    var box = s.closest && s.closest('.subtitleSyncContainer');
    if (!box || box.querySelector('.wp-subfine')) return;
    box.classList.add('wp-subfine-on');
    var row = document.createElement('div');
    row.className = 'wp-subfine';
    row.innerHTML =
      '<button type="button" class="wp-subfine-b" data-d="-1" title="0.1 s less">−0.1</button>' +
      '<input type="range" class="wp-subfine-r" min="' +
      -SUB_FINE_S +
      '" max="' +
      SUB_FINE_S +
      '" step="' +
      SUB_STEP +
      '" value="0"' +
      ' aria-label="Fine subtitle offset, ±' +
      SUB_FINE_S +
      ' s" title="Fine: ±' +
      SUB_FINE_S +
      ' s">' +
      '<button type="button" class="wp-subfine-b" data-d="1" title="0.1 s more">+0.1</button>';
    box.appendChild(row);
    var fine = row.querySelector('.wp-subfine-r');
    var grab = function () {
      sub.anchor = (subRound(s.value) || 0) - (+fine.value || 0);
    }; // whatever set it last
    fine.addEventListener('pointerdown', grab);
    fine.addEventListener('keydown', grab);
    fine.addEventListener('input', function () {
      var v = subRound(sub.anchor + (+fine.value || 0));
      if (v === null) return;
      s.updateOffset(v);
      subLocal(v);
    });
    row.addEventListener('click', function (e) {
      var b = e.target && e.target.closest && e.target.closest('.wp-subfine-b');
      if (!b) return;
      var d = +b.getAttribute('data-d') * SUB_NUDGE_S,
        v = subRound((subRound(s.value) || 0) + d);
      if (v === null) return;
      s.updateOffset(v);
      fine.value = String(Math.max(-SUB_FINE_S, Math.min(SUB_FINE_S, (+fine.value || 0) + d)));
      subLocal(v);
    });
    // keys typed here are the tuner's, not the player's shortcuts (jellyfin-web's text field does the same)
    row.addEventListener('keydown', function (e) {
      e.stopPropagation();
    });
  }
  // jellyfin-web's own slider and text field: read the value once its handler has run (capture runs first)
  function subJfChanged(e) {
    var t = e.target;
    if (!t || !t.closest || !t.closest('.subtitleSyncContainer') || t.closest('.wp-subfine')) return;
    if (e.type === 'keydown' && !(e.key === 'Enter' && t.classList.contains('subtitleSyncTextField'))) return;
    if (e.type === 'change' && !t.classList.contains('subtitleSyncSlider')) return;
    setTimeout(function () {
      var s = subSlider(),
        v = s && subRound(s.value);
      if (v === null || !s) return;
      var fine = document.querySelector('.wp-subfine-r');
      if (fine) fine.value = '0'; // the fine slider starts again from here
      subLocal(v);
    }, 0);
  }
  // This viewer set v: the room's value for this item now, sent once the tuning settles a little.
  function subLocal(v) {
    var item = nowItemKey();
    sub.localAt = Date.now();
    if (!item) return;
    state.subOffsets[item] = v;
    clearTimeout(sub.sendT);
    sub.sendT = setTimeout(function () {
      sendControl({ type: 'suboffset', item: item, s: v });
    }, SUB_SEND_MS);
  }
  function subTuning() {
    var a = document.activeElement;
    return (
      sub.held ||
      Date.now() - sub.localAt < SUB_QUIET_MS ||
      !!(a && a.classList && a.classList.contains('subtitleSyncTextField'))
    );
  }
  function subApply() {
    var s = subSlider(),
      item = s && nowItemKey();
    if (!item || !(item in state.subOffsets) || subTuning()) return;
    s.updateOffset(state.subOffsets[item]); // a no-op in the player when it already holds it
  }
  function onSubOffset(m) {
    var item = subItemKey(m.item),
      v = subRound(m.s);
    if (!item || v === null) return;
    state.subOffsets[item] = v; // (our own comes back too: the server's order wins)
    subApply();
    if (!m.user || m.user === state.user) return;
    var who = m.nick || m.user;
    clearTimeout(sub.noteT[m.user]); // one line once they stop dragging, not one per step
    sub.noteT[m.user] = setTimeout(function () {
      if (state.subOffsets[item] === v)
        notice(who + ' set the subtitle offset to ' + subOffsetText(v), null, 'subtitles');
    }, SUB_NOTE_MS);
  }

  // ---- main poll loop ----
  function tick() {
    if (room()) {
      roomTick();
      return;
    }
    hookSyncPlay(); // even in a hidden tab: a hook that comes late can't vouch for this page
    checkHostTheme();
    widenSubtitleOffset();
    subApply();
    // A hidden tab (another tab in front) checks for a party every 4th tick (16 s) instead of
    // every 4 s — unless it's in a call. Chat itself arrives over the socket either way.
    if (document.hidden && !(state.callSnap && state.callSnap.inCall)) {
      state.hiddenTicks = (state.hiddenTicks || 0) + 1;
      if (state.hiddenTicks % 4 !== 1) return;
    } else state.hiddenTicks = 0;
    ensureDashLive(); // no-op off the dashboard route or once loaded
    currentUser()
      .then(function (name) {
        state.user = name;
        var inCall = !!(state.callSnap && state.callSnap.inCall),
          page = pageGroup();
        // This page is in no group and not in a call: the answer is "none" whatever SyncPlay/List
        // says, so don't ask (every 4 s, on every page of every open tab).
        var listed = page === null && !inCall && !state.rj ? Promise.resolve([]) : fetchGroups();
        return listed.then(function (groups) {
          if (groups === null) return; // the poll failed: change nothing
          var gid = pageGroupId(groups, name, page, inCall);
          // on its way back into the group (rjStart): keep the party while the group is there
          var back = !gid && state.rj && findGroup(groups, state.rj.group);
          if (back) gid = back.GroupId;
          if (gid) state.noGroupSince = 0;
          else if (state.groupId) {
            var nowMs = Date.now();
            if (!state.noGroupSince) state.noGroupSince = nowMs;
            if (noGroupPlan(state.noGroupSince, nowMs, inCall) === 'wait') return;
            state.noGroupSince = 0;
          }
          if (gid) {
            buildPanel();
            ensureButton();
            O.callBridge(); // subscribes the call UI once call.js has loaded
            refreshNowPlaying();
            if (gid !== state.groupId) {
              if (state.groupId) O.callLeave('group switch');
              disconnect();
              state.groupId = gid;
              connect();
            }
            hookVideo(); // after groupId is set: it bails without one, and on the first tick
            // that left the video unhooked until the next poll 4s later
          } else {
            removeButton();
            if (state.open) O.toggle();
            if (state.groupId) O.callLeave('no group');
            disconnect();
          }
        });
      })
      .catch(function () {});
  }

  // ---- Watch together: a party room for this item (spec 2026-10-30 §6) ----
  // A button on jellyfin-web's details page, beside Play, when this server has party rooms set up
  // (config.json jellyfinPublicUrl). It opens watchparty's room page in this tab, with the item.
  var wtItems = dict();
  function renderWatchTogether() {
    if (room()) return;
    var id = detailsIdFrom(location.hash);
    var row = id && state.roomsOn && document.querySelector('.itemDetailPage:not(.hide) .mainDetailButtons');
    var b = document.querySelector('.wp-wt-btn');
    if (!row) {
      if (b) b.remove();
      return;
    }
    if (!(id in wtItems)) {
      wtItems[id] = null; // asked once; a failed lookup shows no button
      var a = api();
      try {
        a.getItem(a.getCurrentUserId(), id).then(
          function (it) {
            wtItems[id] = it;
            renderWatchTogether();
          },
          function () {}
        );
      } catch (e) {}
    }
    if (!watchTogetherFor(wtItems[id])) {
      if (b) b.remove();
      return;
    }
    if (b && b.parentNode !== row) {
      b.remove();
      b = null;
    }
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      b.className = 'button-flat detailButton emby-button wp-wt-btn';
      b.title = 'Watch this together in a party room';
      b.setAttribute('aria-label', 'Watch together');
      b.innerHTML =
        '<div class="detailButton-content"><span class="material-icons detailButton-icon" aria-hidden="true">groups</span>' +
        '<span class="wp-wt-lbl">Watch together</span></div>';
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        location.href = BASE + '/room?item=' + encodeURIComponent(b.getAttribute('data-id'));
      });
      var play = row.querySelector('.btnPlay');
      row.insertBefore(b, play && play.nextSibling ? play.nextSibling : null);
    }
    if (b.getAttribute('data-id') !== id) b.setAttribute('data-id', id); // (every 800 ms: unchanged, no write before the measuring)
    // icon only, like its neighbours, where the label won't fit
    var key = row.clientWidth + '|' + row.children.length;
    if (b.getAttribute('data-fit') !== key) {
      b.setAttribute('data-fit', key);
      b.classList.remove('wp-wt-compact');
      var right = row.getBoundingClientRect().right;
      for (var i = 0; i < row.children.length; i++) {
        var r = row.children[i].getBoundingClientRect();
        if (r.width > 0 && r.right > right + 1) {
          b.classList.add('wp-wt-compact');
          break;
        }
      }
    }
  }

  // Room mode: the room page's group is the party, always. (hookVideo stays off: room.js narrates.)
  function roomTick() {
    var r = room();
    currentUser()
      .then(function (name) {
        state.user = name;
        buildPanel();
        ensureButton();
        O.callBridge();
        refreshNowPlaying();
        if (state.groupId !== r.group()) {
          if (state.groupId) O.callLeave('group switch');
          disconnect();
          state.groupId = r.group();
          connect();
        }
      })
      .catch(function () {});
  }

  // A party room's map can be its own (Edit room's 7TV sets): ?room=<id>; the server falls back to its
  // default for a room without any. Read at call time (__wpHost).
  function emotesUrl() {
    var h = room(),
      g = '';
    try {
      g = h && h.group ? String(h.group()) : '';
    } catch (e) {}
    var m = /^room:([a-z0-9]{6,32})$/.exec(g);
    return BASE + '/emotes.json' + (m ? '?room=' + m[1] : '');
  }
  // The server resolves 7TV sets now; the client just consumes the merged map. Config and
  // emotes are independent fetches so a slow/failed one can't hold up the other.
  function loadEmotes() {
    if (typeof fetch !== 'function') return;
    fetch(BASE + '/config.json')
      .then(function (r) {
        return r.json();
      })
      .then(function (cfg) {
        if (cfg) noteBuild(cfg.build);
        if (cfg) pageReport(cfg);
        if (cfg) {
          state.roomsOn = !!cfg.jellyfinPublicUrl;
          renderWatchTogether();
        }
        if (cfg && cfg.instanceName) {
          state.instanceName = cfg.instanceName;
          var t = state.panel && state.panel.querySelector('.wp-title');
          if (t) t.textContent = cfg.instanceName;
        }
      })
      .catch(function () {});
    // Serialize emote fetches: overlapping requests (e.g. a reconnect's `joined` rev check
    // racing an `emotes` WS frame at nearly the same moment) can resolve out of order and
    // apply the OLDER response last, regressing state.emoteMap/emoteRev and misreporting a
    // real addition as "removed". A call that lands while one is already in flight just flags
    // emotePending and returns — no second concurrent fetch — and the settle handler below
    // re-runs loadEmotes() once (after clearing the in-flight flag) so the coalesced update
    // isn't lost.
    if (state.emoteFetching) {
      state.emotePending = true;
      return;
    }
    state.emoteFetching = true;
    // room.html starts this same fetch as the page loads (window.__wpEmotesPrefetch), well before
    // this script runs: the first load takes it over. Once only: anything later wants a newer map.
    var url = emotesUrl(),
      pre = window.__wpEmotesPrefetch;
    window.__wpEmotesPrefetch = null;
    // (resolved first: at the server's root room.html's base is '' and this one is absolute)
    var same = false;
    try {
      same = !!(pre && pre.p) && new URL(pre.url, location.href).href === new URL(url, location.href).href;
    } catch (e) {}
    var req = same
      ? pre.p.catch(function () {
          return fetch(url);
        })
      : fetch(url);
    req
      .then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        return r.json();
      })
      .then(function (d) {
        var next = (d && d.emotes) || {};
        state.emoteRev = (d && d.rev) || 0;
        // Silent on first load — otherwise every viewer is told "1500 emotes added". This also
        // covers the empty -> full transition after a cold start or a 7TV outage: as long as
        // state.emoteMap was empty, that's indistinguishable from a genuine first load, so it
        // stays silent too (the || {} guards state.emoteMap before its first assignment below).
        if (state.emoteMapLoaded && Object.keys(state.emoteMap || {}).length) {
          var lines = emoteChangeLines(state.emoteMap, next, 6);
          if (lines.length) notice(lines.map(sysDisplayText).join(' · ')); // one pop-up per change
        }
        state.emoteMap = next;
        state.emoteMapLoaded = true;
        redrawMsgEmotes();
        if (O.refreshStickerFaces) O.refreshStickerFaces();
      })
      .catch(function () {})
      .then(function () {
        // keep whatever map we already have on failure; clear the guard BEFORE the re-entrant
        // call below, or it immediately bounces off its own just-set flag and the update is lost
        state.emoteFetching = false;
        if (state.emotePending) {
          state.emotePending = false;
          loadEmotes();
        }
      });
  }

  function ensureStyles() {
    if (document.querySelector('link[data-wp-style]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.setAttribute('data-wp-style', '1');
    l.href = BASE + '/chat-overlay.css';
    (document.head || document.documentElement).appendChild(l);
  }

  // A hidden sample of Jellyfin's own markup, styled by whatever theme is active. Each entry is
  // an element + the property a theme typically paints with its accent; themes disagree on
  // which ones they touch (Finimalism leaves .button-submit alone, ElegantFin dims .button-link,
  // JellySkin paints gradients), so pickAccent takes the value most of them agree on.
  var THEME_SAMPLE_HTML =
    '<div class="backgroundContainer"></div>' + // the page colour, whatever page is showing
    '<div class="selectionCommandsPanel"></div>' +
    '<button class="button-link" type="button">x</button>' +
    '<button class="raised button-submit emby-button" type="button">x</button>' +
    '<a class="navMenuOption navMenuOption-selected">x</a>' +
    '<div class="itemProgressBar"><div class="itemProgressBarForeground"></div></div>' +
    '<div class="mdl-slider-container"><div class="mdl-slider-background-lower"></div></div>' +
    '<label class="emby-checkbox-label"><input type="checkbox" class="emby-checkbox" checked tabindex="-1">' +
    '<span>x</span><span class="checkboxOutline"></span></label>';
  var THEME_SAMPLE_PROPS = [
    ['.selectionCommandsPanel', 'backgroundColor'],
    ['.selectionCommandsPanel', 'backgroundImage'],
    ['.button-link', 'color'],
    ['.button-submit', 'backgroundColor'],
    ['.button-submit', 'backgroundImage'],
    ['.navMenuOption-selected', 'backgroundColor'],
    ['.navMenuOption-selected', 'backgroundImage'],
    ['.navMenuOption-selected', 'color'],
    ['.itemProgressBarForeground', 'backgroundColor'],
    ['.itemProgressBarForeground', 'backgroundImage'],
    ['.mdl-slider-background-lower', 'backgroundColor'],
    ['.checkboxOutline', 'backgroundColor'],
    ['.checkboxOutline', 'borderTopColor']
  ];
  var DEFAULT_BASE = [16, 16, 20]; // chat-overlay.css --wp-base-rgb
  function sampleHostTheme() {
    if (!document.body) return null;
    var host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:absolute;left:-10000px;top:0;width:300px;visibility:hidden;pointer-events:none';
    host.innerHTML = THEME_SAMPLE_HTML; // static markup, no data
    document.body.appendChild(host);
    var accents = [],
      bases = [];
    try {
      // The theme's page colour from a plain copy of the page background (the live one is see-through
      // on pages with a backdrop image), then the live document as a fallback.
      [host.querySelector('.backgroundContainer'), document.body, document.documentElement].forEach(function (el) {
        bases.push(parseRgb(getComputedStyle(el).backgroundColor));
      });
      THEME_SAMPLE_PROPS.forEach(function (p) {
        var el = host.querySelector(p[0]);
        if (!el) return;
        var v = getComputedStyle(el)[p[1]];
        accents.push(p[1] === 'backgroundImage' ? firstRgb(v) : parseRgb(v));
      });
    } finally {
      host.parentNode.removeChild(host);
    }
    var cur = parseRgb('rgb(' + document.documentElement.style.getPropertyValue('--wp-base-rgb') + ')');
    return themeVars(accents, bases.filter(Boolean), DEFAULT_BASE, cur);
  }
  var themeKey = '';
  function applyHostTheme() {
    var vars;
    try {
      vars = sampleHostTheme();
    } catch (e) {
      return;
    }
    if (!vars) return;
    var key = JSON.stringify(vars);
    if (key === themeKey) return;
    themeKey = key;
    var st = document.documentElement.style;
    Object.keys(vars).forEach(function (k) {
      if (vars[k] === undefined) return;
      if (vars[k] === null) st.removeProperty(k);
      else st.setProperty(k, vars[k]);
    });
  }
  // Themes arrive late and change live: the built-in theme <link> is swapped at login and on a
  // theme change, the branding <style> is rendered inside <body>, and its @import loads from a
  // CDN with no DOM change at all. So: sample now, a few times while the page settles, and again
  // whenever the page's stylesheet list changes (checked each tick — cheap, no probe markup).
  var themeSheetsSig = null,
    themeResample = [];
  function styleSheetsSig() {
    var out = [];
    try {
      for (var i = 0; i < document.styleSheets.length; i++) {
        var sh = document.styleSheets[i],
          n = sh.ownerNode;
        out.push(
          (sh.href || '') + ':' + (sh.disabled ? 1 : 0) + ':' + (n && !sh.href ? (n.textContent || '').length : '')
        );
      }
    } catch (e) {}
    return out.join('|');
  }
  function checkHostTheme() {
    var sig = styleSheetsSig();
    if (sig === themeSheetsSig) return;
    var first = themeSheetsSig === null;
    themeSheetsSig = sig;
    themeResample.forEach(clearTimeout);
    // a new stylesheet is often still loading when it appears, so look again once it has
    themeResample = (first ? [0, 1000, 3000, 10000] : [300, 2000, 6000]).map(function (ms) {
      return setTimeout(applyHostTheme, ms);
    });
  }

  // Sibling modules served next to this file, each injected at most once per page (the
  // window flag survives an overlay re-injection) and each owning its own lifecycle.
  function loadScriptOnce(flag, file) {
    if (window[flag]) return;
    window[flag] = true;
    var s = document.createElement('script');
    s.src = BASE + '/' + file;
    s.async = true;
    corsScript(s);
    (document.head || document.documentElement).appendChild(s);
  }
  // A script from this server on a page of another origin (jellyfin-web) loads as CORS (the server
  // sends Access-Control-Allow-Origin: * on every file), so an error in it says where it was.
  function corsScript(s) {
    try {
      if (/^https?:/.test(BASE) && BASE.indexOf(location.origin) !== 0) s.crossOrigin = 'anonymous';
    } catch (e) {}
  }

  // ---- a page started, and errors in this server's scripts (telemetry; 2026-11-11: bob's room
  // in a second browser profile had no copies, and nothing said it was another browser) ----
  function telPost(row) {
    var body = JSON.stringify(row);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(BASE + '/telemetry', body)) return;
    } catch (e) {}
    try {
      fetch(BASE + '/telemetry', { method: 'POST', body: body, keepalive: true }).catch(function () {});
    } catch (e) {}
  }
  function lsGet(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  function hostDevice() {
    try {
      var a = host().apiClient();
      return a && a.deviceId ? String(a.deviceId() || '').slice(0, 256) : null;
    } catch (e) {
      return null;
    }
  }
  var pageSent = false,
    staleSent = false;
  function pageRow(u, cfg) {
    var so = null;
    try {
      if (room() && room().streamOnly) so = !!room().streamOnly();
    } catch (e) {}
    return {
      type: 'page',
      ts: new Date().toISOString(),
      user: u || '',
      kind: room() ? 'room' : 'jellyfin',
      deviceId: hostDevice(),
      build: state.build || (cfg && cfg.build) || '',
      store: lsGet('wp_lc_store') === 'folder' ? 'folder' : 'browser',
      copiesOn: cfg && cfg.partyCopies != null ? !!cfg.partyCopies : undefined,
      streamOnly: so == null ? undefined : so,
      hidden: !!document.hidden
    };
  }
  // this tab runs an older build than the server's now (open across a deploy): a page row, once, that
  // says so (the server's log marks it STALE)
  function staleReport(now) {
    if (staleSent) return;
    staleSent = true;
    currentUser()
      .then(null, function () {
        return null;
      })
      .then(function (u) {
        telPost(Object.assign(pageRow(u), { reason: 'stale' }));
      });
  }
  function pageReport(cfg, n) {
    if (pageSent) return;
    currentUser().then(
      function (u) {
        if (pageSent) return;
        if (!u && (n || 0) < 20) {
          setTimeout(function () {
            pageReport(cfg, (n || 0) + 1);
          }, 3000);
          return;
        }
        pageSent = true;
        telPost(Object.assign(pageRow(u, cfg), { reason: 'start' }));
      },
      function () {}
    );
  }
  // one row per error (its first time), again at its 10th and 100th; at most ERR_MAX rows a page
  var ERR_MAX = 12,
    errs = { sent: 0, seen: {} };
  function onPageError(msg, file, line, col, stack) {
    var src = errSource(file, BASE, msg);
    if (src === null) return; // not ours
    var key = msg + '|' + src + '|' + line,
      n = (errs.seen[key] = (errs.seen[key] || 0) + 1);
    if ((n !== 1 && n !== 10 && n !== 100) || errs.sent >= ERR_MAX) return;
    errs.sent++;
    currentUser()
      .then(null, function () {
        return null;
      })
      .then(function (u) {
        telPost({
          type: 'jserror',
          ts: new Date().toISOString(),
          user: u || '',
          page: room() ? 'room' : 'jellyfin',
          file: src || '(hidden)',
          line: line || 0,
          col: col || 0,
          count: n,
          msg: cleanErrText(msg, 200),
          stack: errStack(stack, BASE)
        });
      });
  }
  function watchErrors() {
    window.addEventListener('error', function (e) {
      if (!e || (e.target !== window && e.target && e.target.tagName)) return; // (a failed <img>/<script> load: not a script error)
      onPageError(e.message || 'error', e.filename, e.lineno, e.colno, e.error && e.error.stack);
    });
    window.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason,
        stack = r && r.stack ? String(r.stack) : '';
      // whose: the first stack frame naming a file
      var m = /(https?:\/\/[^\s)]+?):(\d+):(\d+)/.exec(stack);
      if (!m) return; // (a rejection with no stack: can't tell whose)
      onPageError('unhandled rejection: ' + ((r && (r.message || r.name)) || String(r)), m[1], +m[2], +m[3], stack);
    });
  }

  // Stall telemetry rides the same injection: it hooks ANY <video> (not just SyncPlay),
  // so it lives in its own script with its own lifecycle — see stall-telemetry.js.
  function ensureTelemetry() {
    loadScriptOnce('__wpTelLoaded', 'stall-telemetry.js');
  }

  // ABR-lite rides the same injection too: it needs the playbackManager handle that the
  // jellyfin-web chunk patch exposes (window.__jfPM) and stays inert without it — see abr-lite.js.
  function ensureAbr() {
    loadScriptOnce('__wpAbrLoaded', 'abr-lite.js');
  }

  // Voice/video call: loaded on every page, inert until someone clicks Join — see call.js.
  function ensureCall() {
    loadScriptOnce('__wpCallLoaded', 'call.js');
  }

  // Party copies: loaded on every page (its PlaybackInfo hook must be in place before the first
  // play), inert unless config.json says partyCopies — see local-copy.js.
  function ensureLocalCopy() {
    loadScriptOnce('__wpLcLoaded', 'local-copy.js');
  }

  // Admin dashboard decoration (per-viewer buffer / ingest / wire / latency, from the
  // telemetry the players post). Fetched only once the SPA is on the dashboard route —
  // every other page, every non-admin viewer, never loads it. Own lifecycle in
  // dash-live.js (it mounts, polls and unmounts itself as the route changes).
  function isDashboardRoute(hash) {
    var h = hash == null ? String(location.hash || '') : String(hash);
    return /^#\/dashboard\/?($|[?#])/.test(h);
  }
  function ensureDashLive() {
    if (isDashboardRoute()) loadScriptOnce('__wpDashLoaded', 'dash-live.js');
  }

  // The injected loader script may run before OR after DOMContentLoaded depending on
  // injection method (plugin in-flight vs. on-disk loader). The `started` guard ensures
  // we set up exactly one poll loop regardless of how many times start() is reached.
  // what the parts use of the core
  O.FLOAT_MARGIN = FLOAT_MARGIN;
  O.NATIVE_CUE_LIFT = NATIVE_CUE_LIFT;
  O.NO_DRAG = NO_DRAG;
  O.SEARCH_DEBOUNCE_MS = SEARCH_DEBOUNCE_MS;
  O.STICKER_BASE = STICKER_BASE;
  O.STICKER_BUDGET = STICKER_BUDGET;
  O.STICKER_S_STEP = STICKER_S_STEP;
  O.addSystemLine = addSystemLine;
  O.notice = notice;
  O.setIcon = setIcon;
  O.allGrid = allGrid;
  O.api = api;
  O.appendTokens = appendTokens;
  O.applyChatAlpha = applyChatAlpha;
  O.applyLayout = applyLayout;
  O.callButtonView = callButtonView;
  O.callRoster = callRoster;
  O.rosterStep = rosterStep;
  O.camPicks = camPicks;
  O.clearDivider = clearDivider;
  O.clearNewbar = clearNewbar;
  O.colorForUser = colorForUser;
  O.contain = contain;
  O.contentRect = contentRect;
  O.currentLayout = currentLayout;
  O.debounced = debounced;
  O.dict = dict;
  O.displayName = displayName;
  O.dragBox = dragBox;
  O.emoticonList = emoticonList;
  O.filterAll = filterAll;
  O.floatFrac = floatFrac;
  O.floatPlace = floatPlace;
  O.floatView = floatView;
  O.floatWidth = floatWidth;
  O.gridLayout = gridLayout;
  O.layoutPrefs = layoutPrefs;
  O.mentionsMe = mentionsMe;
  O.mkEmoteHead = mkEmoteHead;
  O.mkEmoteImg = mkEmoteImg;
  O.moviePlaying = moviePlaying;
  O.movieVideo = movieVideo;
  O.myNames = myNames;
  O.nativeCueShowing = nativeCueShowing;
  O.noteRecent = noteRecent;
  O.own = own;
  O.photoFileName = photoFileName;
  O.pickedName = pickedName;
  O.placeDock = placeDock;
  O.placeSettings = placeSettings;
  O.prefGet = prefGet;
  O.prefSet = prefSet;
  O.renderBadge = renderBadge;
  O.renderDockLook = renderDockLook;
  O.renderSettings = renderSettings;
  O.room = room;
  O.rotateCams = rotateCams;
  O.savePos = savePos;
  O.savedPos = savedPos;
  O.setCamPick = setCamPick;
  O.setMovieVol = setMovieVol;
  O.snapScale = snapScale;
  O.speakerCols = speakerCols;
  O.stageRects = stageRects;
  O.state = state;
  O.stickerBox = stickerBox;
  O.stickerCost = stickerCost;
  O.stickerFrac = stickerFrac;
  O.tileTrouble = tileTrouble;
  O.toastDurationMs = toastDurationMs;
  O.toastShouldShow = toastShouldShow;
  O.toggleSettings = toggleSettings;
  O.tokenizeEmotes = tokenizeEmotes;
  O.validColor = validColor;
  O.wakeChat = wakeChat;
  O.wakeDock = wakeDock;
  // the parts, in order (async = false); a part that won't load is asked for again
  var PARTS = ['call', 'stk'],
    partsIn = {},
    partsDone = null;
  O.ready = function (part) {
    partsIn[part] = true;
    if (
      partsDone &&
      PARTS.every(function (p) {
        return partsIn[p];
      })
    ) {
      var f = partsDone;
      partsDone = null;
      f();
    }
  };
  function loadParts(done, tries) {
    partsDone = done;
    ['overlay-call.js', 'overlay-stickers.js'].forEach(function (f, i) {
      if (partsIn[PARTS[i]]) return;
      var s = document.createElement('script');
      s.src = BASE + '/' + f;
      s.async = false;
      corsScript(s);
      s.onerror = function () {
        if (s.parentNode) s.parentNode.removeChild(s);
        if ((tries || 0) < 5)
          setTimeout(
            function () {
              loadParts(done, (tries || 0) + 1);
            },
            2000 * ((tries || 0) + 1)
          );
      };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  var started = false;
  function start() {
    if (started) return;
    started = true;
    watchErrors();
    // jellyfin-web's ApiClient opens its socket soon after it exists: hook it before that
    if (!room())
      (function hookSoon(n) {
        hookSyncPlay();
        if (!state.spApi && n > 0)
          setTimeout(function () {
            hookSoon(n - 1);
          }, 50);
      })(200);
    loadParts(startRest);
  }
  // the rest of start, once the parts (overlay-call.js, overlay-stickers.js) are in
  function startRest() {
    try {
      state.nick = localStorage.getItem('wp_nick') || '';
    } catch (e) {
      state.nick = '';
    }
    try {
      state.color = localStorage.getItem('wp_color') || '';
    } catch (e) {
      state.color = '';
    }
    state.recentEmotes = loadRecent();
    ensureStyles();
    if (!room()) {
      // jellyfin-web only: its theme, its player's telemetry and bitrate, party copies (stage 2 in a room)
      checkHostTheme();
      ensureTelemetry();
      ensureAbr();
      ensureLocalCopy();
    }
    ensureCall();
    window.addEventListener('wp-call-ready', function () {
      O.callBridge();
    });
    loadEmotes();
    setInterval(tick, POLL_MS);
    setInterval(O.checkTiles, POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) tick();
    }); // back in front: check now
    window.addEventListener('hashchange', ensureDashLive); // dashboard nav: don't wait a tick
    if (!room()) {
      window.addEventListener('hashchange', renderWatchTogether);
      setInterval(renderWatchTogether, 800); // jellyfin-web renders the details page late
    }
    // the offset typed before a tick widened the slider: capture runs ahead of jellyfin-web's own Enter
    ['pointerdown', 'keydown'].forEach(function (k) {
      document.addEventListener(
        k,
        function (e) {
          if (e.target && e.target.closest && e.target.closest('.subtitleSyncContainer')) widenSubtitleOffset();
        },
        true
      );
    });
    document.addEventListener(
      'pointerdown',
      function (e) {
        if (e.target && e.target.closest && e.target.closest('.subtitleSyncContainer')) sub.held = true;
      },
      true
    );
    ['pointerup', 'pointercancel'].forEach(function (k) {
      document.addEventListener(
        k,
        function () {
          sub.held = false;
        },
        true
      );
    });
    document.addEventListener('change', subJfChanged, true);
    if (!room()) document.addEventListener('playing', applyMovieVol, true); // (media events don't bubble: capture)
    document.addEventListener('keydown', subJfChanged, true);
    // Everything floating keeps its corner through window resizes and fullscreen (which resizes
    // too): a changed view re-places it all.
    var onView = function () {
      state.viewSig = null;
      applyLayout();
      O.reportDisplaySize();
      O.placeFx();
      O.placeTray();
    };
    window.addEventListener('resize', onView);
    document.addEventListener('fullscreenchange', onView);
    window.addEventListener('wp-callslot', function () {
      O.relayout();
    }); // the room's place for the call came or went
    window.addEventListener('wp-infoview', function () {
      renderDockLook();
      O.placeFx();
    }); // its info view came or went
    tick();
  }
  window.addEventListener('DOMContentLoaded', start);
  if (document.readyState !== 'loading') start();
})();
