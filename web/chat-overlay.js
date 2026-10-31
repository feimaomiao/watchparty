/* Jellyfin Watch Party Chat overlay. Injected into the web client. */
(function () {
  'use strict';

  var POLL_MS = 4000;

  // Maps keyed by what other people choose (call ids, user names) are prototype-free, and are
  // iterated with own(): a key like "hasOwnProperty" must not shadow the method every loop calls
  // (review 2026-10-10; call.js snapshots come this way).
  function dict() { return Object.create(null); }
  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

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
  var NO_GROUP_CALL_GRACE_MS = 60000, NO_GROUP_GRACE_MS = 7000;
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
      var g = groups[i], p = (g && g.Participants) || [];
      if (g && String(g.GroupId).replace(/-/g, '').toLowerCase() === want && Array.isArray(p) && p.indexOf(username) !== -1) return g.GroupId;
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
  // The Ready jellyfin-web would have sent: paused, at the movie's position. Reporting it paused
  // makes the server check that position: within its tolerance the group resumes; otherwise it
  // sends a Seek, which jellyfin-web carries out and answers with a Ready of its own.
  function rejoinReady(q, posSec, now) {
    return { When: new Date(now).toISOString(), PositionTicks: Math.max(0, Math.round((Number(posSec) || 0) * 1e7)),
             IsPlaying: false, PlaylistItemId: q.Playlist[q.PlayingItemIndex].PlaylistItemId };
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
  function newMsgLabel(n) { return n + ' new message' + (n === 1 ? '' : 's') + ' ↓'; }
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
    [':)', '🙂', 'smile'],      [':-)', '🙂', 'smile'],     ['=)', '🙂', 'smile'],
    [':(', '🙁', 'frown'],      [':-(', '🙁', 'frown'],
    [':D', '😄', 'grin'],       [':-D', '😄', 'grin'],      ['=D', '😄', 'grin'],
    ['xD', '😆', 'laugh'],      ['XD', '😆', 'laugh'],
    [';)', '😉', 'wink'],       [';-)', '😉', 'wink'],
    [':P', '😛', 'tongue'],     [':-P', '😛', 'tongue'],    [':p', '😛', 'tongue'],
    [';P', '😜', 'wink tongue'],
    [':O', '😮', 'surprise'],   [':o', '😮', 'surprise'],
    [':/', '😕', 'unsure'],     [':|', '😐', 'neutral'],
    [":'(", '😢', 'cry'],       ['D:', '😧', 'anguish'],    ['>:(', '😠', 'angry'],
    ['B)', '😎', 'cool'],       ['o_O', '😳', 'confused'],  ['O_o', '😳', 'confused'],
    ['<3', '❤️', 'heart'],      ['</3', '💔', 'broken heart']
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
      var w = parts[i], tok;
      if (w && map && Object.prototype.hasOwnProperty.call(map, w)) {
        out.push({ type: 'emote', name: w, url: map[w].url, srcset: map[w].srcset, zw: !!map[w].zw });
      } else if ((tok = emoticonToken(w))) {
        out.push(tok);                          // emote map wins; this is the fallback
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
      if (!q || name.toLowerCase().indexOf(q) !== -1) out.push({ name: name, url: map[name].url, srcset: map[name].srcset });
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
    var o = oldMap || {}, n = newMap || {};
    var lim = (typeof cap === 'number' && cap > 0) ? cap : 6;
    function missingFrom(a, b) {          // names present in b, absent from a
      var out = [];
      Object.keys(b).forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(a, k)) out.push(k);
      });
      return out.sort();
    }
    function line(verb, names) {
      if (!names.length) return null;
      var extra = names.length - lim;
      return '— emotes ' + verb + ': ' + names.slice(0, lim).join(', ')
             + (extra > 0 ? ' (+' + extra + ' more)' : '') + ' —';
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
    var pre = [], sub = [];
    Object.keys(map).forEach(function (name) {
      var i = name.toLowerCase().indexOf(q);
      if (i === 0) pre.push(name);
      else if (i > 0) sub.push(name);
    });
    return pre.concat(sub).slice(0, lim).map(function (n) { return { name: n, url: map[n].url, srcset: map[n].srcset }; });
  }

  function formatPlaybackPos(seconds) {
    if (seconds == null) return null;
    var n = Number(seconds);
    if (!isFinite(n) || n < 0) return null;
    n = Math.floor(n);
    var s = n % 60, m = Math.floor(n / 60) % 60, h = Math.floor(n / 3600);
    function pad(x) { return (x < 10 ? '0' : '') + x; }
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }

  // Decides whether a local playback-sync system line should be printed, and what it says.
  // lastState: { hookedAt, lastAnnounceKind, lastAnnounceAt } — mutated by the caller, read-only here.
  function playbackEventLine(kind, pos, nowMs, lastState) {
    var ls = lastState || {};
    if (ls.hookedAt != null && nowMs - ls.hookedAt < 1500) return null;      // autoplay/setup churn
    if (kind === 'seeked' && ls.lastAnnounceAt != null &&
        (ls.lastAnnounceKind === 'pause' || ls.lastAnnounceKind === 'play') &&
        nowMs - ls.lastAnnounceAt < 300) {
      return null;                                                          // pause/play + sync-seek combo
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
    red: '#ff4d4d', orange: '#ff9f40', yellow: '#ffd93d', green: '#4caf50',
    teal: '#1abc9c', cyan: '#33d6e0', blue: '#5b9cff', purple: '#b07cff',
    magenta: '#ff5cc8', pink: '#ff8fc7', brown: '#c08457', white: '#ffffff',
    gray: '#b0b4ba', grey: '#b0b4ba', lime: '#9ccc65', gold: '#ffca28'
  };
  function parseColor(input) {
    var s = String(input == null ? '' : input).trim().toLowerCase();
    if (!s) return null;
    if (Object.prototype.hasOwnProperty.call(COLOR_NAMES, s)) return COLOR_NAMES[s];
    var hex = s.charAt(0) === '#' ? s.slice(1) : s;
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return '#' + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) +
             hex.charAt(2) + hex.charAt(2);
    }
    if (/^[0-9a-f]{6}$/.test(hex)) return '#' + hex;
    return null;
  }
  function validColor(s) {
    return /^#[0-9a-f]{6}$/i.test(String(s == null ? '' : s)) ? String(s) : '';
  }
  function formatEpisode(np) {
    if (!np) return '';
    function pad2(n) { n = Math.floor(Number(n)); return (n < 10 ? '0' : '') + n; }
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
    var list = (Array.isArray(names) ? names : []).filter(function (n) { return n; });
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
    var w = (typeof windowMs === 'number' && windowMs > 0) ? windowMs : 12000;
    if (last && last.kind && last.kind === kind &&
        typeof last.at === 'number' && nowMs - last.at < w) {
      return { op: 'replace' };
    }
    return { op: 'append' };
  }

  // ASCII word characters, plus any letter that has case (é, ß, ж, ω): "Jos" must not match
  // "José", and "José!" must still tint. Scripts without case (CJK) match as substrings, as before.
  function isWordChar(ch) { return ch !== '' && (/[0-9A-Za-z_]/.test(ch) || ch.toLowerCase() !== ch.toUpperCase()); }
  // Does this message address me? Substring scan with word-boundary checks rather than a
  // built regex, so a username containing regex metacharacters can't blow up or over-match.
  function mentionsMe(text, names) {
    var s = String(text == null ? '' : text).toLowerCase();
    var list = Array.isArray(names) ? names : [];
    for (var i = 0; i < list.length; i++) {
      var n = String(list[i] == null ? '' : list[i]).trim().toLowerCase();
      if (!n) continue;
      var from = 0, idx;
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
    while (core && !isWordChar(core.charAt(core.length - 1))) core = core.slice(0, -1);   // "Alice:" "José!"
    core = core.toLowerCase();
    if (!core) return false;
    var list = Array.isArray(names) ? names : [];
    for (var i = 0; i < list.length; i++) {
      if (core === String(list[i] == null ? '' : list[i]).trim().toLowerCase()) return true;
    }
    return false;
  }

  var REPLY_EXCERPT_MAX = 120;   // code points, ellipsis included — mirrors the server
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
      .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    var cp = s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
    if (cp.length <= REPLY_EXCERPT_MAX) return s;
    return cp.slice(0, REPLY_EXCERPT_MAX - 1).join('').replace(/ $/, '') + '…';
  }
  // The first n code points of s, as the server counts them. A plain .slice(0, n) counts UTF-16
  // units and can cut an emoji in half: the lone surrogate left over wedged profiles.json
  // server-side (a 63-character /nick plus an emoji; review 2026-10-10).
  function cutCodePoints(s, n) {
    var cp = String(s == null ? '' : s).match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
    return cp.slice(0, n).join('');
  }

  // Consecutive messages from one author inside the gap render as a single block (the
  // follow-ups drop the name). A changed display name breaks the run, so a mid-burst
  // /nickname is still visible.
  function shouldGroupMessage(prev, cur, gapSec) {
    if (!prev || !cur) return false;
    if (cur.reply) return false;                 // a reply must show its author above the quote
    if (!prev.user || prev.user !== cur.user) return false;
    if (prev.name !== cur.name) return false;
    var g = (typeof gapSec === 'number' && gapSec > 0) ? gapSec : 300;
    var a = Number(prev.ts), b = Number(cur.ts);
    if (!isFinite(a) || !isFinite(b) || b < a) return false;   // out-of-order → don't group
    return (b - a) <= g;
  }

  // Split a token into leading text, an http(s) URL, and trailing punctuation; null when
  // there is no link. Only ever http/https — the caller assigns the result to an <a>.href,
  // so a javascript:/data: token must never survive this function.
  function splitLink(word) {
    var w = String(word == null ? '' : word);
    var m = /https?:\/\/[^\s]+/i.exec(w);
    if (!m) return null;
    var pre = w.slice(0, m.index), url = m[0], post = '';
    var trail = /[.,!?;:'"“”‘’]+$/.exec(url);
    if (trail) { post = trail[0]; url = url.slice(0, url.length - trail[0].length); }
    while (url.charAt(url.length - 1) === ')' &&
           url.split(')').length > url.split('(').length) {   // unbalanced ")" → punctuation
      post = ')' + post;
      url = url.slice(0, -1);
    }
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return null;
    return { pre: pre, url: url, post: post };
  }

  // Most-recent-first, de-duplicated, capped. Persisted per-browser for the picker.
  function pushRecent(list, name, cap) {
    var n = String(name == null ? '' : name);
    var c = (typeof cap === 'number' && cap > 0) ? cap : 16;
    var out = (Array.isArray(list) ? list : []).filter(function (x) {
      return typeof x === 'string' && x && x !== n;
    });
    if (n) out.unshift(n);
    return out.slice(0, c);
  }

  // A message that is nothing but emotes renders them large. Capped: a wall of emotes
  // stays small so it can't take over the panel. Emoticons count — a bare `<3` gets the
  // same jumbo treatment a bare emote does.
  function isEmoteOnly(tokens, cap) {
    var list = Array.isArray(tokens) ? tokens : [];
    var lim = (typeof cap === 'number' && cap > 0) ? cap : 6;
    var emotes = 0;
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (t && (t.type === 'emote' || t.type === 'emoji')) { emotes++; continue; }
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
  var ROT_TALK_MS = 1500, ROT_MIN_ON_MS = 10000, ROT_LARGE_MS = 3000;
  function rotateCams(cams, prefs, prev, now) {
    cams = cams || []; prefs = prefs || {}; prev = prev || {};
    var max = prefs.max > 0 ? prefs.max : Infinity, pick = prefs.pick || {};
    var pTalk = prev.talk || {}, pLast = prev.last || {}, pOn = prev.on || {};
    var talk = {}, last = {}, on = {}, started = {}, ids = [], pinned = [], rest = [], i, id;
    for (i = 0; i < cams.length; i++) {
      var c = cams[i], who = c.user || c.id;
      id = c.id; ids.push(id);
      last[id] = pLast[id] || 0;
      if (c.speaking) {
        talk[id] = pTalk[id] !== undefined ? pTalk[id] : now;
        if (now - talk[id] >= ROT_TALK_MS) last[id] = now;
      }
      if (pick[who] === 'hide') continue;
      (pick[who] === 'pin' ? pinned : rest).push(id);
    }
    var recent = function (a, b) { return (last[b] - last[a]) || (ids.indexOf(a) - ids.indexOf(b)); };
    var slots = Math.max(0, max - pinned.length);
    var inc = rest.filter(function (x) { return pOn[x] !== undefined; });
    if (inc.length > slots) inc = inc.slice().sort(recent).slice(0, slots);      // max was lowered
    var out = rest.filter(function (x) { return inc.indexOf(x) === -1; }).sort(recent);
    while (inc.length < slots && out.length) inc.push(out.shift());               // free slots
    // a newer speaker takes the slot of the stalest incumbent that has had its minimum time
    for (i = 0; i < out.length; i++) {
      var ch = out[i], weak = null;
      if (!last[ch]) break;                                   // sorted: nobody after this spoke
      for (var j = 0; j < inc.length; j++) {
        var x = inc[j];
        if (last[x] >= last[ch] || started[x] || now - (pOn[x] !== undefined ? pOn[x] : now) < ROT_MIN_ON_MS) continue;
        if (weak === null || recent(x, weak) > 0) weak = x;
      }
      if (weak === null) continue;
      inc[inc.indexOf(weak)] = ch; out[i] = weak;
      started[ch] = true;                                     // its clock starts now
    }
    var shownSet = {};
    pinned.concat(inc).forEach(function (x) { shownSet[x] = true; on[x] = !started[x] && pOn[x] !== undefined ? pOn[x] : now; });
    var shown = ids.filter(function (x) { return shownSet[x]; });
    var extra = ids.filter(function (x) { return !shownSet[x]; });
    var large = null, largeSince = prev.largeSince || now;
    if (prefs.speaker && shown.length) {
      var spot = null;
      for (i = 0; i < cams.length; i++) if (prefs.spot && (cams[i].user || cams[i].id) === prefs.spot && shownSet[cams[i].id]) spot = cams[i].id;
      var cur = prev.large && shownSet[prev.large] ? prev.large : null;
      var best = shown.slice().sort(recent)[0];
      if (spot) large = spot;
      else if (!cur) large = best;
      else if (best !== cur && last[best] > last[cur] && (!last[cur] || now - largeSince >= ROT_LARGE_MS)) large = best;
      else large = cur;
      if (large !== prev.large) largeSince = now;
    }
    return { shown: shown, extra: extra, large: large,
             st: { talk: talk, last: last, on: on, large: large, largeSince: largeSince } };
  }
  // Speaker view grid: the large picture across the top, the strip in up to 3 columns under it.
  function speakerCols(n) { return Math.max(1, Math.min(3, n - 1)); }

  // ---- pure call (spec 2026-10-10): the call takes the main screen ----
  // Where each camera goes on the stage, as rects inside it (W x H). Everyone: the grid whose
  // 16:9 pictures come out biggest, centred, a short last row centred too. Speaker: the first
  // camera as large as fits above a one-row strip of the others.
  var STAGE_PAD = 12, STAGE_GAP = 8;
  function fitGrid(n, W, H, gap) {
    var best = null;
    for (var cols = 1; cols <= n; cols++) {
      var rows = Math.ceil(n / cols);
      var w = Math.min((W - gap * (cols - 1)) / cols, ((H - gap * (rows - 1)) / rows) * 16 / 9);
      if (w > 0 && (!best || w > best.w + 0.5)) best = { cols: cols, rows: rows, w: w, h: w * 9 / 16 };
    }
    return best;
  }
  function stageRects(n, W, H, speaker) {
    var out = [], P = STAGE_PAD, G = STAGE_GAP, iw = W - 2 * P, ih = H - 2 * P, i;
    if (!(n > 0) || iw <= 0 || ih <= 0) return out;
    var R = Math.round;
    var grid = function (count, x0, y0, aw, ah) {
      var g = fitGrid(count, aw, ah, G);
      if (!g) return;
      var tw = g.cols * g.w + (g.cols - 1) * G, th = g.rows * g.h + (g.rows - 1) * G;
      var left = x0 + (aw - tw) / 2, top = y0 + (ah - th) / 2;
      for (var k = 0; k < count; k++) {
        var r = Math.floor(k / g.cols), c = k % g.cols;
        var inRow = r === g.rows - 1 ? count - r * g.cols : g.cols;
        var rowLeft = left + (tw - (inRow * g.w + (inRow - 1) * G)) / 2;
        out.push({ left: R(rowLeft + c * (g.w + G)), top: R(top + r * (g.h + G)), width: R(g.w), height: R(g.h) });
      }
    };
    if (!speaker || n === 1) { grid(n, P, P, iw, ih); return out; }
    var stripH = Math.max(72, Math.min(200, R(ih * 0.2)));
    grid(1, P, P, iw, ih - stripH - G);
    var sw = Math.min(stripH * 16 / 9, (iw - G * (n - 2)) / (n - 1)), sh = sw * 9 / 16;
    var x = P + (iw - ((n - 1) * sw + (n - 2) * G)) / 2, y = P + ih - stripH + (stripH - sh) / 2;
    for (i = 1; i < n; i++) out.push({ left: R(x + (i - 1) * (sw + G)), top: R(y), width: R(sw), height: R(sh) });
    return out;
  }
  // The movie is playing right now (pure call pauses it when switched on).
  function moviePlaying(v) { return !!v && !v.paused && !v.ended; }

  // ---- call photos (spec 2026-10-10 §3) ----
  // "watchparty-Bob-20261010-221502.jpg" (local time; the name keeps letters, digits, - and _)
  function photoFileName(name, d) {
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    var who = String(name || 'call').replace(/[^0-9A-Za-z_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'call';
    return 'watchparty-' + who + '-' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' +
      p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()) + '.jpg';
  }
  // The settings line under "Allow call photos": what the room needs, by name (everyone sees it).
  // photos = call.js snapshot.photos {mine, allOn, off: other people with it off} (or null).
  function photoStatus(photos, inCall, mine) {
    if (!inCall || !photos) return mine ? 'On. Photos work once everyone in the call has this on.' : '';
    if (photos.allOn) return 'On for everyone — hover a camera and press 📸.';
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
    var chat = !inCall || !(prefs && prefs.chat === false);   // chat can only be off in a call
    // pure call: the cameras take the main screen (the stage) instead of the video layout, which
    // is kept for when it's switched off
    return { chat: chat, chatMode: cm, videoMode: vm, chatFloat: chat && cm === 'float', pure: !!(inCall && prefs && prefs.pure) };
  }
  // Positions are stored as fractions of the free space (0 = left/top edge, 1 = right/bottom
  // edge) of the area over the movie (x0 = where it starts, past a left column), so a box
  // keeps its corner through window resizes, fullscreen and the column moving sides.
  var FLOAT_MARGIN = 8;
  var DOCK_SHOW_GUARD_MS = 600;   // clicks the dock ignores right after reappearing (renderDockLook)
  function floatPlace(fx, fy, w, h, vw, vh, x0) {
    var M = FLOAT_MARGIN, cl = function (v) { return Math.min(1, Math.max(0, +v || 0)); };
    return { left: Math.round((x0 || 0) + M + cl(fx) * Math.max(0, vw - w - 2 * M)),
             top: Math.round(M + cl(fy) * Math.max(0, vh - h - 2 * M)) };
  }
  function floatFrac(left, top, w, h, vw, vh, x0) {
    var M = FLOAT_MARGIN, fw = vw - w - 2 * M, fh = vh - h - 2 * M;
    var cl = function (v) { return Math.min(1, Math.max(0, v)); };
    return { fx: fw > 0 ? cl((left - (x0 || 0) - M) / fw) : 0, fy: fh > 0 ? cl((top - M) / fh) : 0 };
  }
  function chatWidth(w, vw) {    // 260 px up to half the window (640 px cap)
    var max = Math.max(260, Math.min(640, Math.round(vw * 0.5)));
    return Math.min(max, Math.max(260, Math.round(+w || 340)));
  }
  function chatHeight(h, room) { // 200 px up to the room available
    return Math.max(200, Math.min(Math.max(200, Math.round(room)), Math.round(+h || 420)));
  }
  function floatWidth(w, vw) {   // 200 px up to 60% of the window (960 px cap)
    var max = Math.max(200, Math.min(960, Math.round(vw * 0.6)));
    return Math.min(max, Math.max(200, Math.round(+w || 320)));
  }
  // The header Join button from a call.js snapshot. A live call only COLORS the button (the
  // call appears silently: no chat line, no sound).
  function callButtonView(snap) {
    if (!snap) return { state: 'hidden', text: '', title: '', disabled: true };
    var n = (snap.members || []).length, lim = snap.limit;
    var count = lim ? n + '/' + lim : String(n);
    // In the call the count lives in the tooltip: the header is ~330 px and the "N here" pill
    // already shows presence, so a short label keeps the title readable.
    if (snap.inCall) return { state: 'in', text: 'In call', title: 'In the call (' + n + ') — show or hide the video', disabled: false };
    if (snap.full || (lim && n >= lim)) return { state: 'full', text: 'Full · ' + count, title: 'Call full (limit ' + lim + ')', disabled: true };
    if (n > 0) return { state: 'live', text: 'Join · ' + count, title: n + ' in the call — join', disabled: false };
    return { state: 'idle', text: 'Call', title: 'Start a voice call (camera optional)', disabled: false };
  }

  // --- Host theme adoption ---------------------------------------------------------------
  // Jellyfin themes (the built-ins, Finimalism, ElegantFin, JellySkin, …) agree on no variable
  // names or formats — the built-ins define none at all — so the overlay reads what the theme
  // actually RENDERS on Jellyfin's own accent-bearing elements (see sampleHostTheme) and derives
  // its two base colours from that. Nothing here knows any particular theme.
  // "rgb(0, 164, 220)" / "rgba(…, a)" / "rgb(0 164 220 / a)" → [r,g,b] when (near) opaque, else
  // null. Anything else a browser may report (transparent, color(), oklch()) → null.
  function parseRgb(s) {
    var m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(String(s == null ? '' : s).trim());
    if (!m) return null;
    var a = m[4] == null ? 1 : (m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    if (!(a >= 0.9)) return null;
    return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
  }
  // First opaque colour stop of a computed background-image ("linear-gradient(130deg, rgb(…) …)").
  function firstRgb(s) {
    var m = /rgba?\([^()]*\)/.exec(String(s == null ? '' : s));
    return m ? parseRgb(m[0]) : null;
  }
  function relLum(c) {
    function ch(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  }
  function contrast(a, b) {
    var x = relLum(a), y = relLum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function chroma(c) { return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]); }
  // The accent is the colourful value the sampled elements agree on most (ties → the more
  // colourful). Greys, whites and near-blacks (text colour, panels) never qualify.
  function pickAccent(colors) {
    var tally = {}, best = null;
    (colors || []).forEach(function (c) {
      if (!c || chroma(c) < 60) return;
      var l = relLum(c);
      if (l < 0.03 || l > 0.85) return;
      var k = c.join(',');
      tally[k] = (tally[k] || 0) + 1;
      if (!best || tally[k] > tally[best.join(',')] ||
          (tally[k] === tally[best.join(',')] && chroma(c) > chroma(best))) best = c;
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
      out = c.map(function (v) { return Math.round(v + (255 - v) * t); });
    }
    return out;
  }
  // The theme colours as the overlay's CSS custom properties; null = the stylesheet default,
  // undefined = leave as is. currentBase: the base in effect now (to keep when undefined).
  function themeVars(accentCandidates, baseCandidates, defaultBase, currentBase) {
    var base = pickBase(baseCandidates), accent = pickAccent(accentCandidates);
    var b = base || (base === undefined && currentBase) || defaultBase;
    var vars = { '--wp-base-rgb': base ? base.join(', ') : base, '--wp-accent-rgb': null, '--wp-on-accent': null };
    if (accent) {
      accent = liftAccent(accent, b);
      vars['--wp-accent-rgb'] = accent.join(', ');
      // ink on accent fills (Join button, selected segment): the base or white, whichever reads
      vars['--wp-on-accent'] = contrast(b, accent) >= contrast([255, 255, 255], accent)
        ? 'rgb(' + b.join(', ') + ')' : '#fff';
    }
    return vars;
  }

  // ---- stickers + message pop-ups over the movie (pure parts) ----
  // Mirrors the server's numbers (watchparty_server.py STICKER_*): the server decides, these
  // only drive the drag preview.
  var STICKER_BUDGET = 5, STICKER_S_MIN = 0.5, STICKER_S_MAX = 2, STICKER_S_STEP = 0.25;
  var STICKER_BASE = 0.10;       // a 1x sticker is this fraction of the picture's height
  function snapScale(s) {
    var v = Number(s);
    if (!isFinite(v)) return 1;
    v = Math.round(v / STICKER_S_STEP) * STICKER_S_STEP;
    return Math.min(STICKER_S_MAX, Math.max(STICKER_S_MIN, v));
  }
  function stickerCost(s) { return s * s; }
  // The picture inside a <video> box (object-fit: contain letterboxes it), so a sticker sits
  // on the same spot of the PICTURE on every screen shape. vw/vh 0 (not loaded) = the box.
  function contentRect(r, vw, vh) {
    if (!(vw > 0 && vh > 0 && r.width > 0 && r.height > 0)) return { left: r.left, top: r.top, width: r.width, height: r.height };
    var k = Math.min(r.width / vw, r.height / vh), w = vw * k, h = vh * k;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
  }
  // Sticker centre (x, y in 0..1 of the picture) and scale -> its square box, kept inside.
  function stickerBox(rect, x, y, s) {
    var size = Math.max(8, rect.height * STICKER_BASE * s);
    var left = rect.left + x * rect.width - size / 2, top = rect.top + y * rect.height - size / 2;
    left = Math.min(rect.left + rect.width - size, Math.max(rect.left, left));
    top = Math.min(rect.top + rect.height - size, Math.max(rect.top, top));
    return { left: left, top: top, size: size };
  }
  // A drop point (viewport px) -> {x, y} in 0..1 of the picture, or null when outside it.
  function stickerFrac(rect, cx, cy) {
    if (!rect || !(rect.width > 0 && rect.height > 0)) return null;
    var x = (cx - rect.left) / rect.width, y = (cy - rect.top) / rect.height;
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
  var SUB_OFFSET_MAX = 300, SUB_STEP = '0.05';
  function widenSubtitleOffset() {
    var s = document.querySelector('.subtitleSyncSlider');
    if (s && +s.max !== SUB_OFFSET_MAX) { s.min = String(-SUB_OFFSET_MAX); s.max = String(SUB_OFFSET_MAX); }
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
    return Math.round(n * 100) / 100 || 0;                 // (never -0)
  }
  // A Jellyfin item id as the server keys a room's offsets: 32 lowercase hex ('' when it isn't one).
  function subItemKey(id) {
    var s = String(id || '').toLowerCase().replace(/-/g, '');
    return /^[0-9a-f]{32}$/.test(s) ? s : '';
  }
  function subOffsetText(s) { return (s > 0 ? '+' : s < 0 ? '−' : '') + Math.abs(s) + ' s'; }
  // The joined frame's {item: offset} map, kept to what this page would accept from a live frame.
  function subOffsetMap(o) {
    var out = {};
    if (!o || typeof o !== 'object') return out;
    Object.keys(o).forEach(function (k) { var id = subItemKey(k), s = subRound(o[k]); if (id && s !== null) out[id] = s; });
    return out;
  }
  function toastDurationMs(text) { return Math.min(9000, 4000 + 40 * String(text || '').length); }
  function toastShouldShow(m, me, replay) {
    return !replay && !!m && !!m.user && m.user !== me && !!String(m.text || '').trim();
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { parseRgb: parseRgb, firstRgb: firstRgb, pickAccent: pickAccent, pickBase: pickBase,
                       subRound: subRound, subItemKey: subItemKey, subOffsetText: subOffsetText, subOffsetMap: subOffsetMap,
                       liftAccent: liftAccent, themeVars: themeVars, contrast: contrast,
                       detailsIdFrom: detailsIdFrom, watchTogetherFor: watchTogetherFor,
                       pickGroupId: pickGroupId, noGroupPlan: noGroupPlan, pageGroupId: pageGroupId, syncPlayUpdate: syncPlayUpdate,
                       rejoinQueuePlan: rejoinQueuePlan, rejoinReady: rejoinReady, tileTrouble: tileTrouble, movieVideo: movieVideo, gridLayout: gridLayout, rotateCams: rotateCams, speakerCols: speakerCols, callButtonView: callButtonView,
                       stageRects: stageRects, moviePlaying: moviePlaying, photoFileName: photoFileName, photoStatus: photoStatus,
                       effectiveLayout: effectiveLayout, floatPlace: floatPlace, floatFrac: floatFrac, floatWidth: floatWidth,
                       chatWidth: chatWidth, chatHeight: chatHeight,
                       newMsgLabel: newMsgLabel, reactionView: reactionView,
                       tokenizeEmotes: tokenizeEmotes, filterEmotes: filterEmotes,
                       deriveWsUrl: deriveWsUrl, emoteChangeLines: emoteChangeLines,
                       groupEmoteStacks: groupEmoteStacks,
                       currentWord: currentWord, emoteSuggestions: emoteSuggestions,
                       emoticonToken: emoticonToken, emoticonList: emoticonList,
                       emoticonAcItems: emoticonAcItems,
                       formatPlaybackPos: formatPlaybackPos, playbackEventLine: playbackEventLine,
                       planPlaybackLine: planPlaybackLine,
                       mentionsMe: mentionsMe, mentionToken: mentionToken,
                       shouldGroupMessage: shouldGroupMessage, splitLink: splitLink,
                       pushRecent: pushRecent, isEmoteOnly: isEmoteOnly,
                       parseCommand: parseCommand, displayName: displayName,
                       parseColor: parseColor, validColor: validColor,
                       replyExcerpt: replyExcerpt, cutCodePoints: cutCodePoints,
                       formatEpisode: formatEpisode, typingLabel: typingLabel,
                       isDashboardRoute: isDashboardRoute,
                       snapScale: snapScale, stickerCost: stickerCost, contentRect: contentRect,
                       stickerBox: stickerBox, stickerFrac: stickerFrac,
                       toastDurationMs: toastDurationMs, toastShouldShow: toastShouldShow,
                       nativeCueShowing: nativeCueShowing };
  }
  if (typeof window === 'undefined') return; // node import stops here

  function ownScriptBase() {
    try {
      var s = document.currentScript;
      var src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/chat-overlay\.js(\?|$)/.test(all[i].src)) { src = all[i].src; break; }
        }
      }
      return src ? src.replace(/\/[^\/]*(\?.*)?$/, '') : '';
    } catch (e) { return ''; }
  }
  // One-shot: emote maps used to be cached in localStorage for 6 hours, and that cache was
  // exactly the staleness the server-side refresh removes. Purge whatever older versions
  // of the overlay left behind so it doesn't sit in browsers forever.
  var BASE = (window.__WATCHPARTY_BASE || ownScriptBase() || location.origin).replace(/\/+$/, '');
  var WS_URL = deriveWsUrl(BASE);
  window.__wpBase = BASE;          // call.js loads the voice-isolation worklet/wasm from here
  // Within 40px of the end counts as "following along": new rows keep it pinned there.
  function nearBottom(box) { return box.scrollHeight - box.scrollTop - box.clientHeight < 40; }
  var MAX_MSG_ROWS = 400;        // cap on .wp-msg rows kept in the DOM/rowsById
  var GROUP_GAP_SEC = 300;       // same author inside 5 min renders as one block
  var RECENT_CAP = 16;           // emotes remembered for the picker's "Recent" row
  var PAUSE_HOLD_MS = 1200;      // a pause undone this fast is churn, not an event
  var SEEK_SETTLE_MS = 800;      // scrub debounce before a jump is announced
  var SYNC_SEEK_MS = 1500;       // a seek this close to a pause/play is SyncPlay lining everyone up
  var COALESCE_MS = 12000;       // same-kind playback lines inside this window fold into one

  // ---- browser state ----
  var state = { groupId: null, ws: null, user: null, nick: '', color: '', present: [], open: false, unread: 0, newInPanel: 0,
                emoteRev: 0, emoteMapLoaded: false, emoteFetching: false, emotePending: false,
                reactionSet: [], rowsById: {}, msgRowCount: 0, backoff: 1000, panel: null, btn: null,
                emoteMap: {}, allGrids: {}, acItems: [], acIndex: -1, recentEmotes: [],
                lastMsgMeta: null, dividerShown: false, replyTo: null,
                typingActive: false, lastTypingSent: 0, typingTimer: null, nowPlaying: null,
                subOffsets: {},          // item id -> the room's subtitle offset (s) for it
                stickers: {}, fx: null, tray: null, stkDrag: null,
                rj: null, spQueueAt: 0, unloading: false,
                reloadPage: function () { location.reload(); } };     // a seam for the harness

  function api() { return window.ApiClient; }
  // The page this runs in: window.__wpHost, which every module here reads at call time. kind 'room':
  // watchparty's own party room page (spec 2026-10-30 §7), where room.js set it before loading this
  // file, with who's signed in (user, token: its own Quick Connect sign-in) and a pause() that goes
  // through the room's timeline. There: no SyncPlay, no host theme, no jellyfin-web slider, no __jfPM;
  // the room page narrates playback itself (window.__wpChat.systemLine), so no <video> is hooked here.
  // kind 'jellyfin': jellyfin-web, set here before any sibling module loads.
  //   group()      the party (SyncPlay group / room:<id>) this page is in, or null
  //   apiClient()  the Jellyfin client it signs in with (jellyfin-web's ApiClient; the room's own few calls)
  //   nowItem()    what its player is playing, null for nothing; undefined: nobody here can tell
  //   stream()     the stream's speed {pipeBps(), contentBps()} (abr-lite's __wpAbr), or null
  //   socket()     (a room only) a WebSocket-shaped channel on the page's own socket, for connect()
  if (!window.__wpHost) window.__wpHost = {
    kind: 'jellyfin',
    group: function () { return state.groupId || null; },
    apiClient: function () { return window.ApiClient || null; },
    // local-copy.js knows it from jellyfin-web's PlaybackInfo request
    nowItem: function () { var lc = window.__wpLocalCopy; return lc && lc.nowItem ? lc.nowItem() : undefined; },
    stream: function () { return window.__wpAbr || null; }
  };
  function host() { return window.__wpHost; }
  function room() { return host().kind === 'room' ? host() : null; }
  function hostNowItem() { try { return host().nowItem(); } catch (e) { return null; } }

  function currentUser() {
    if (room()) { try { return Promise.resolve(room().user() || null); } catch (e) { return Promise.resolve(null); } }
    try {
      var a = api();
      if (a && a._currentUser && a._currentUser.Name) return Promise.resolve(a._currentUser.Name);
      if (a && a.getCurrentUser) return a.getCurrentUser().then(function (u) { return u && u.Name; });
    } catch (e) {}
    try {
      var creds = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
      var srv = (creds.Servers || [])[0] || {};
      return Promise.resolve(srv.UserId ? (srv.UserName || null) : null);
    } catch (e) { return Promise.resolve(null); }
  }

  function fetchGroups() {
    var a = api();
    if (!a) return Promise.resolve([]);
    try {
      // null = we couldn't ask (NOT "no group": that would end the call on a network blip)
      return a.getJSON(a.getUrl('SyncPlay/List')).then(function (g) { return Array.isArray(g) ? g : null; },
                                                       function () { return null; });
    } catch (e) { return Promise.resolve(null); }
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
  var SP_KEY = 'wp_sp_group', SP_PROVE_MS = 30000;
  var SP_EVENTS = ['message', 'websocketclose', 'websocketopen'];
  function hookSyncPlay() {
    var a = api(), ev = window.Events;
    if (!a || a === state.spApi || !ev || typeof ev.on !== 'function') return;
    if (state.spApi && state.spOn && typeof ev.off === 'function') {
      SP_EVENTS.forEach(function (t) { try { ev.off(state.spApi, t, state.spOn[t]); } catch (e) {} });
    }
    var early = false, carried = null;
    try { early = typeof a.isWebSocketOpen === 'function' && !a.isWebSocketOpen(); } catch (e) {}
    try { carried = sessionStorage.getItem(SP_KEY); } catch (e) {}
    state.spApi = a; state.spAt = Date.now(); state.spLive = false;
    state.spGroup = early ? (carried || null) : undefined;
    state.spOn = {
      message: function (e, msg) {
        state.spLive = true;
        rjOnMessage(msg);
        var g = syncPlayUpdate(msg);
        if (g === undefined) return;
        // the answer a page that is on its way back gets (rjStart): not a leave
        if (g === null && state.rj && msg.Data.Type === 'NotInGroup') return;
        state.spGroup = g;
        try { if (g) sessionStorage.setItem(SP_KEY, g); else sessionStorage.removeItem(SP_KEY); } catch (x) {}
        tick();   // show / hide the party now, not at the next poll
      },
      websocketclose: function () {
        if (state.unloading) return;                       // a reload or a closed tab: rjResume's mark
        if (state.rj) { state.rj.step = 'socket'; rjLater(state.rj.backoff); return; }
        if (state.spGroup) rjStart(state.spGroup, 'socket');
      },
      websocketopen: function () {
        var r = state.rj;
        if (r && r.step === 'socket') { r.step = 'check'; rjLater(RJ_SETTLE_SOCKET_MS); }
      }
    };
    try { SP_EVENTS.forEach(function (t) { ev.on(a, t, state.spOn[t]); }); } catch (e) { state.spApi = null; return; }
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
  var RJ_KEY = 'wp_sp_rejoin', RJ_RELOAD_KEY = 'wp_sp_rejoin_reload';
  var RJ_MARK_MS = 120000;          // a reload rejoins only if the page went away this recently
  var RJ_MAX_MS = 300000;           // then give up and say so
  var RJ_SETTLE_SOCKET_MS = 1500;   // after the socket opens, before asking (the server attaches it)
  var RJ_JOIN_MS = 8000;            // per join attempt (3 attempts)
  var RJ_PROBE_MS = 4000;           // for the NotInGroup a session outside any group gets
  var RJ_QUEUE_MS = 5000;           // GroupJoined -> its PlayQueue
  var RJ_SETTLE_MS = 45000;         // the queue -> a Ready or the group's next command; jellyfin-web
                                    // gives its own start 30 s before it halts
  var RJ_RELOAD_GAP_MS = 600000;    // at most one rescue reload per tab per 10 min
  var RJ_HALT_LINE = 'Jellyfin stopped your player because the episode took too long to load. To catch up, ' +
                     'open the SyncPlay menu and choose “Resume local playback”.';
  var RJ_FAIL_LINE = 'Couldn’t get back into the SyncPlay group. Pick it again from Jellyfin’s SyncPlay menu.';
  function sameGroup(a, b) { return !!a && !!b && String(a).replace(/-/g, '').toLowerCase() === String(b).replace(/-/g, '').toLowerCase(); }
  function findGroup(groups, id) {
    for (var i = 0; Array.isArray(groups) && i < groups.length; i++) if (groups[i] && sameGroup(groups[i].GroupId, id)) return groups[i];
    return null;
  }
  function rjStart(group, why) {
    if (!group || (state.rj && sameGroup(state.rj.group, group))) return;
    rjEnd(null);
    state.rj = { group: group, why: why, since: Date.now(), step: 'socket', backoff: 1000, tries: 0,
                 out: false, plan: '', baseline: 0, timer: null, own: false };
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
    if (outcome) rjReport(r, outcome);
    if (line && state.panel) addSystemLine(state.panel, line);
  }
  function rjStep() {
    var r = state.rj, a = api();
    if (!r) return;
    if (Date.now() - r.since > RJ_MAX_MS) { rjEnd('gave-up', RJ_FAIL_LINE); return; }
    if (!a) { rjLater(1000); return; }
    if (r.step === 'socket') {
      var open = false;
      try { open = a.isWebSocketOpen(); } catch (e) {}
      if (open) { r.step = 'check'; rjLater(r.why === 'reload' ? 3000 : RJ_SETTLE_SOCKET_MS); return; }
      // a reloaded page opens its own once signed in; before that there may be no token yet
      if (r.why !== 'reload' || Date.now() - r.since > 10000) { try { a.ensureWebSocket(); } catch (e) {} }
      // a failed attempt is one refused connection: try every 5 s at most, so a viewer is
      // back within seconds of their network (a 15 s cap cost ~12 s in rejoin.js)
      r.backoff = Math.min(r.backoff * 2, 5000);
      rjLater(r.backoff);
    } else if (r.step === 'check') {
      r.step = 'asking';
      fetchGroups().then(function (groups) {
        if (state.rj !== r || r.step !== 'asking') return;
        r.step = 'check';
        if (groups === null) { rjLater(3000); return; }
        var g = findGroup(groups, r.group);
        if (!g) { rjEnd('gone'); return; }
        // Listed under our account: another tab on this device may have kept the session (and
        // its membership). Ask: a session in no group answers a ping with NotInGroup. A Join
        // from a session still in the group would pause everyone for nothing.
        if (!r.out && Array.isArray(g.Participants) && state.user && g.Participants.indexOf(state.user) !== -1) {
          r.step = 'probe';
          try { a.sendSyncPlayPing({ Ping: 100 }); } catch (e) {}
          rjLater(RJ_PROBE_MS);
        } else rjJoin(r, a);
      });
    } else if (r.step === 'probe') {
      rjEnd('still-in');
    } else if (r.step === 'join') {
      if (r.tries < 3) rjJoin(r, a); else rjEnd('gave-up', RJ_FAIL_LINE);
    } else if (r.step === 'joined') {
      rjEnd('synced');          // joined, and no queue came: the group plays nothing
    } else if (r.step === 'settle') {
      rjReload(r, 'stuck');
    }
  }
  function rjJoin(r, a) {
    r.step = 'join'; r.tries++;
    r.baseline = state.spQueueAt || 0;
    try { a.joinSyncPlayGroup({ GroupId: r.group }); } catch (e) {}
    rjLater(RJ_JOIN_MS);
  }
  // Every SyncPlay frame on the page's socket, before jellyfin-web's own handling matters.
  function rjOnMessage(msg) {
    var d = msg && msg.Data, r = state.rj;
    if (!d) return;
    if (msg.MessageType === 'SyncPlayGroupUpdate') {
      if (d.Type === 'PlayQueue' && d.Data) {
        if (r && r.step === 'joined') rjQueue(r, d.Data);
        var t = Date.parse(d.Data.LastUpdate);
        if (t > (state.spQueueAt || 0)) state.spQueueAt = t;      // what jellyfin-web's QueueCore holds
        return;
      }
      if (!r) return;
      if (d.Type === 'NotInGroup') {
        r.out = true;
        if (r.step === 'probe') rjJoin(r, api());
      } else if (d.Type === 'GroupJoined') {
        var gid = (d.Data && d.Data.GroupId) || d.GroupId;
        if (!sameGroup(gid, r.group)) { rjEnd('other'); return; }      // they picked another group
        r.step = 'joined';
        rjLater(RJ_QUEUE_MS);
        if (state.panel) addSystemLine(state.panel, 'Rejoined the SyncPlay group after ' +
          (r.why === 'reload' ? 'the page reloaded.' : 'the connection dropped.'));
      } else if (d.Type === 'GroupLeft') {
        rjEnd('left');
      } else if (d.Type === 'GroupDoesNotExist') {
        rjEnd('gone');
      } else if (d.Type === 'JoinGroupDenied' || d.Type === 'LibraryAccessDenied') {
        rjEnd('denied', RJ_FAIL_LINE);
      }
    } else if (msg.MessageType === 'SyncPlayCommand' && r && r.step === 'settle' &&
               (d.Command === 'Unpause' || d.Command === 'Pause')) {
      rjEnd('synced');          // the group moved on with this page in it
    }
  }
  // The queue a fresh member is sent: who brings this page's player along (rejoinQueuePlan)
  function rjQueue(r, q) {
    var v = movieVideo(), live = !!(v && v.currentSrc && !v.ended && v.readyState >= 1);
    r.plan = rejoinQueuePlan(q, r.baseline, live);
    if (r.plan === 'none') { rjEnd('synced'); return; }
    if (r.plan === 'reload') { rjReload(r, 'idle'); return; }
    if (r.plan === 'ready') {
      try { v.pause(); } catch (e) {}           // local: only jellyfin-web's own calls become group requests
      r.own = true;
      try { api().requestSyncPlayReady(rejoinReady(q, v.currentTime, Date.now())); } catch (e) {}
      r.own = false;
    }
    r.step = 'settle';
    rjLater(RJ_SETTLE_MS);
  }
  // A fresh page has a QueueCore that never saw this queue: reload and let rjResume rejoin.
  function rjReload(r, why) {
    var last = 0;
    try { last = Number(sessionStorage.getItem(RJ_RELOAD_KEY)) || 0; } catch (e) {}
    if (Date.now() - last < RJ_RELOAD_GAP_MS) { rjEnd('gave-up', RJ_FAIL_LINE); return; }
    try {
      sessionStorage.setItem(RJ_RELOAD_KEY, String(Date.now()));
      sessionStorage.setItem(RJ_KEY, JSON.stringify({ group: r.group, t: Date.now() }));
    } catch (e) { rjEnd('gave-up', RJ_FAIL_LINE); return; }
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
      a[name] = function () { try { see.apply(null, arguments); } catch (e) {} return f.apply(this, arguments); };
    }
    wrap('leaveSyncPlayGroup', function () {                 // the menu's "Leave group"
      rjEnd('left');
      state.spGroup = null;
      try { sessionStorage.removeItem(SP_KEY); } catch (e) {}
    });
    wrap('requestSyncPlayReady', function () {
      var r = state.rj;
      if (r && !r.own && r.step === 'settle') rjEnd('synced');
    });
    wrap('requestSyncPlaySetIgnoreWait', function (req) {
      var r = state.rj;
      if (r && req && req.IgnoreWait === true && (r.step === 'settle' || r.step === 'joined')) rjEnd('halt', RJ_HALT_LINE);
    });
  }
  // A page that went away in a group (pagehide mark, or a rescue reload) rejoins it.
  function rjResume() {
    var mark = null;
    try { mark = JSON.parse(sessionStorage.getItem(RJ_KEY) || 'null'); sessionStorage.removeItem(RJ_KEY); } catch (e) {}
    var age = mark && typeof mark.t === 'number' ? Date.now() - mark.t : -1;
    if (mark && mark.group && age >= 0 && age <= RJ_MARK_MS) rjStart(mark.group, 'reload');
  }
  function rjReport(r, outcome) {
    var body = JSON.stringify({ type: 'syncplay', action: outcome, reason: r.why + (r.plan ? '/' + r.plan : ''),
                                durationMs: Date.now() - r.since, user: state.user || '' });
    try { if (navigator.sendBeacon && navigator.sendBeacon(BASE + '/telemetry', body)) return; } catch (e) {}
    try { fetch(BASE + '/telemetry', { method: 'POST', body: body, keepalive: true }); } catch (e) {}
  }
  // Only the browser's own pagehide (see call.js: jellyfin-web fires a bubbling one at every
  // in-app navigation). The page's sockets close right after it: not a drop to chase here,
  // but a page that was in a group leaves a mark for the reloaded one.
  window.addEventListener('pagehide', function (e) {
    if (e.target !== document || (typeof PageTransitionEvent === 'function' && !(e instanceof PageTransitionEvent))) return;
    state.unloading = true;
    var g = (state.rj && state.rj.group) || state.spGroup;
    if (g) { try { sessionStorage.setItem(RJ_KEY, JSON.stringify({ group: g, t: Date.now() })); } catch (x) {} }
  });
  window.addEventListener('pageshow', function (e) { if (e.target === document) state.unloading = false; });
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
    } catch (e) { return null; }
  }
  function refreshNowPlaying() {
    var np = localNowPlaying();
    if (np || window.__jfPM) { if (np) state.nowPlaying = np; return; }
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
    fetchNowPlaying().then(function (x) { if (x) state.nowPlaying = x; });
  }
  function fetchNowPlaying() {
    var a = api();
    if (!a || !a.getSessions || !a.deviceId) return Promise.resolve(null);
    var dev;
    try { dev = a.deviceId(); } catch (e) { dev = null; }
    try {
      return a.getSessions({ DeviceId: dev }).then(function (sessions) {
        var list = Array.isArray(sessions) ? sessions : [];
        var s = null, i;
        for (i = 0; i < list.length; i++) {
          if (list[i] && list[i].DeviceId === dev && list[i].NowPlayingItem) { s = list[i]; break; }
        }
        if (!s) for (i = 0; i < list.length; i++) { if (list[i] && list[i].NowPlayingItem) { s = list[i]; break; } }
        if (!s || !s.NowPlayingItem) return null;
        var it = s.NowPlayingItem;
        return { season: it.ParentIndexNumber,
                 episode: it.IndexNumber, title: it.Name || '' };
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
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
      return (md && md.title) ? String(md.title) : '';
    } catch (e) { return ''; }
  }

  // Local, unattributed system lines that log playback state changes for the room — never
  // sent over the WebSocket. Hooked once per <video> element (it can outlive group membership).
  //
  // Everything here exists to keep a burst of raw <video> events from becoming a wall of
  // system lines. Three defences, in order of how much they matter:
  //   1. same-kind lines inside COALESCE_MS overwrite the previous row instead of stacking
  //      (scrubbing the timeline shows ONE "— jumped to … —" that keeps updating);
  //   2. a pause is held for PAUSE_HOLD_MS and cancelled outright if playback resumes inside
  //      it — SyncPlay corrections and buffering pause→seek→play, and none of that is an
  //      event a viewer wants narrated;
  //   3. seeks debounce for SEEK_SETTLE_MS so one drag is one announcement.
  function hookVideo() {
    if (!state.groupId || !state.panel) return;
    var v = movieVideo();
    if (!v || v.dataset.wpHooked) return;
    v.dataset.wpHooked = '1';
    var pb = { hookedAt: Date.now(), lastAnnounceKind: null, lastAnnounceAt: null,
               row: null, pauseTimer: null, seekTimer: null, toggleAt: 0, loading: false };
    function announce(kind, pos) {
      if (!state.groupId || !state.panel) return;
      var now = Date.now();
      var line = playbackEventLine(kind, pos, now, pb);
      if (!line) return;
      var box = state.panel.querySelector('[data-wp="msgs"]');
      var plan = planPlaybackLine(kind, now,
        { kind: pb.lastAnnounceKind, at: pb.lastAnnounceAt }, COALESCE_MS);
      // Fold into the previous row only while it is still the last thing in the log: a chat
      // message may have landed in between, and overwriting someone's message would be a bug.
      if (plan.op === 'replace' && box && pb.row && pb.row === box.lastElementChild) {
        var atBottom = nearBottom(box);
        var t = pb.row.querySelector('.wp-sys-t');
        if (t) t.textContent = sysDisplayText(line); // textContent — XSS-safe
        if (atBottom) box.scrollTop = box.scrollHeight;
      } else {
        pb.row = addSystemLine(state.panel, line);
      }
      pb.lastAnnounceKind = kind;
      pb.lastAnnounceAt = now;
    }
    // Jellyfin reuses this <video> for the next episode: what was pending belongs to the old item
    // (it printed "paused at 0:00" at every episode change), and the new item's first play is its
    // start, not a resume ("resumed at 0:00").
    v.addEventListener('loadstart', function () {
      if (pb.pauseTimer) { clearTimeout(pb.pauseTimer); pb.pauseTimer = null; }
      if (pb.seekTimer) { clearTimeout(pb.seekTimer); pb.seekTimer = null; }
      pb.loading = true;
    });
    v.addEventListener('pause', function () {
      if (!state.groupId || !state.panel || pb.loading) return;
      pb.toggleAt = Date.now();
      if (pb.pauseTimer) clearTimeout(pb.pauseTimer);
      pb.pauseTimer = setTimeout(function () {
        pb.pauseTimer = null;
        announce('pause', v.currentTime);            // read the position once it settles
      }, PAUSE_HOLD_MS);
    });
    v.addEventListener('play', function () {
      if (!state.groupId || !state.panel) return;
      if (pb.loading) { pb.loading = false; return; }
      pb.toggleAt = Date.now();
      // SyncPlay's unpause seeks everyone to the same spot, then plays: one event, the resume
      if (pb.seekTimer) { clearTimeout(pb.seekTimer); pb.seekTimer = null; }
      if (pb.pauseTimer) {                           // pause/play churn — say nothing at all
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
    var n = cutCodePoints(String(arg || '').replace(/[\u0000-\u001f\u007f]/g, '').trim(), 64);
    if (!sendControl({ type: 'nick', nick: n })) {
      addSystemLine(p, '— not connected; nickname not changed —');
    }
  }
  function applyColor(p, arg) {
    var raw = String(arg || '').trim();
    var hex = raw ? parseColor(raw) : '';
    if (raw && !hex) { addSystemLine(p, '— unknown color —'); return; }
    if (!sendControl({ type: 'color', color: hex })) {
      addSystemLine(p, '— not connected; color not changed —');
    }
  }
  // The server is the only writer of nick/color. localStorage keeps a copy purely as the
  // hello-time seed, for a browser whose identity the server has not learned yet.
  function applyProfile(m, announce) {
    var prevNick = state.nick, prevColor = state.color;
    if (typeof m.nick === 'string') state.nick = m.nick;
    if (typeof m.color === 'string') state.color = m.color;
    try {
      if (state.nick) localStorage.setItem('wp_nick', state.nick);
      else localStorage.removeItem('wp_nick');
      if (state.color) localStorage.setItem('wp_color', state.color);
      else localStorage.removeItem('wp_color');
    } catch (e) {}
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
    return String(text == null ? '' : text).replace(/^—\s*/, '').replace(/\s*—$/, '');
  }
  function addSystemLine(p, text) {
    var box = p && p.querySelector('[data-wp="msgs"]');
    if (!box) return null;
    var atBottom = nearBottom(box);
    var row = document.createElement('div');
    row.className = 'wp-sys';
    var t = document.createElement('span');
    t.className = 'wp-sys-t';          // the flanking hairlines are ::before/::after on the row
    t.textContent = sysDisplayText(text);   // textContent — XSS-safe
    row.appendChild(t);
    box.appendChild(row);
    state.msgRowCount++;
    state.lastMsgMeta = null;          // a system line breaks an author's message block
    trimMsgRows(box);
    if (atBottom) box.scrollTop = box.scrollHeight;
    return row;
  }
  // The server's build (a hash of the files it serves): the first one seen is the code this tab
  // runs. jellyfin-web never reloads the page, so after a deploy the reconnect's joined says
  // another -- then a line in the chat offers the reload (after the history: joined clears it).
  function noteBuild(b) {
    if (typeof b !== 'string' || !b) return;
    if (!state.build) { state.build = b; return; }
    if (b === state.build || !state.panel || state.panel.querySelector('[data-wp="reload"]')) return;   // (joined + config.json: one line)
    var row = addSystemLine(state.panel, 'Watch party was updated — reload this page for the new version.');
    if (!row) return;
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'wp-sys-reload'; btn.textContent = 'Reload';
    btn.setAttribute('data-wp', 'reload');
    btn.addEventListener('click', function () { location.reload(); });
    row.querySelector('.wp-sys-t').appendChild(btn);
  }
  // "New messages" rule marking where you left off. Placed above the first message that
  // arrives while the panel is closed, and cleared once you've engaged again (closed the
  // panel, sent something, or rejoined) so the next batch gets a fresh one.
  function addDivider(box) {
    var row = document.createElement('div');
    row.className = 'wp-divider';
    row.textContent = 'New messages';  // textContent — XSS-safe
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
    if (cmd && cmd.cmd === 'nick') {            // /nickname asks the server; a profile frame answers
      applyNick(p, cmd.arg);
      inp.value = ''; autoGrow(inp); hideAc(p);
      return;
    }
    if (cmd && cmd.cmd === 'color') {           // /color asks the server; a profile frame answers
      applyColor(p, cmd.arg);
      inp.value = ''; autoGrow(inp); hideAc(p);
      return;
    }
    if (cmd && cmd.cmd === 'help') {            // /help is local-only, never broadcast
      addSystemLine(p, '/nickname <name> (reset with no arg) · /color <name|#hex> (reset with no arg) · /help');
      inp.value = ''; autoGrow(inp); hideAc(p);
      return;
    }
    if (state.ws && state.ws.readyState === 1) {
      var payload = { type: 'msg', text: text,
        pos: currentVideoPos(), item: formatEpisode(localNowPlaying() || state.nowPlaying) || currentMediaTitle() };
      if (state.replyTo) payload.replyTo = state.replyTo.id;
      state.ws.send(JSON.stringify(payload));
      cancelReply();
      inp.value = '';
      autoGrow(inp); hideAc(p);
      clearDivider();                                          // you're back in the conversation
      if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
      sendTyping(false);
    } else {
      addSystemLine(p, '— not connected; message not sent —');   // keep the text so the user can retry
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
      return v.filter(function (x) { return typeof x === 'string' && x; }).slice(0, RECENT_CAP);
    } catch (e) { return []; }
  }
  function noteRecent(name) {
    state.recentEmotes = pushRecent(state.recentEmotes, name, RECENT_CAP);
    try { localStorage.setItem('wp_recent_emotes', JSON.stringify(state.recentEmotes)); } catch (e) {}
  }
  function insertEmote(ta, name) {
    noteRecent(name);
    insertAtCursor(ta, name + ' ');
    ta.focus(); autoGrow(ta);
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
      b.type = 'button'; b.className = 'wp-emote-pick'; b.title = e.name;
      var img = document.createElement('img');
      img.className = 'wp-emote'; img.src = e.url; img.alt = e.name;
      img.loading = 'lazy';            // a large 7TV set is hundreds of requests otherwise
      if (e.srcset) img.srcset = e.srcset;
      b.appendChild(img);
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        insertEmote(ta, e.name);       // no re-render: the grid must not reshuffle under the cursor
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
      b.type = 'button'; b.className = 'wp-emote-pick'; b.title = e.name + ' · ' + e.label;
      var sp = document.createElement('span');
      sp.className = 'wp-emoji';
      sp.textContent = e.char;         // textContent — XSS-safe
      b.appendChild(sp);
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        insertAtCursor(ta, e.name + ' ');
        ta.focus(); autoGrow(ta);
      });
      grid.appendChild(b);
    });
    return grid;
  }
  // The "All emotes" grid (~1500 buttons) is built once per emote map and filtered in place:
  // rebuilt on every open and keystroke, it was the picker's whole cost. One delegated listener.
  // filterAll(cache, q) -> how many are shown.
  function allGrid(key, build) {
    var map = state.emoteMap, c = state.allGrids[key];
    if (c && c.map === map) return c;
    var grid = document.createElement('div'), items = [];
    grid.className = 'wp-emote-grid';
    filterEmotes(map, '').forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'wp-emote-pick'; b.title = e.name;
      b.setAttribute('data-name', e.name);
      var img = document.createElement('img');
      img.className = 'wp-emote'; img.src = e.url; img.alt = e.name;
      img.loading = 'lazy';            // a large 7TV set is hundreds of requests otherwise
      if (e.srcset) img.srcset = e.srcset;
      b.appendChild(img);
      grid.appendChild(b);
      items.push({ lower: e.name.toLowerCase(), el: b, shown: true });
    });
    build(grid);
    return (state.allGrids[key] = { map: map, grid: grid, items: items });
  }
  function filterAll(c, q) {
    var lq = String(q || '').toLowerCase(), n = 0;
    for (var i = 0; i < c.items.length; i++) {
      var it = c.items[i], on = !lq || it.lower.indexOf(lq) !== -1;
      if (on !== it.shown) { it.shown = on; it.el.style.display = on ? '' : 'none'; }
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
    return function () { var a = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms); };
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
        insertEmote((state.panel || panel).querySelector('[data-wp="input"]'), hit.name);   // no re-render: the grid must not reshuffle under the cursor
      });
    });
    var nAll = filterAll(cache, q);
    var ticons = emoticonList(q, 0);
    var headed = false;                // any section printed above "All emotes"
    if (!q) {                          // "Recent" only on the unfiltered view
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
  function acEl(p) { return p.querySelector('[data-wp="ac"]'); }
  function acOpen(p) { var el = acEl(p); return !!(el && el.style.display !== 'none' && state.acItems.length); }
  function hideAc(p) { var el = acEl(p); if (el) el.style.display = 'none'; state.acItems = []; state.acIndex = -1; }
  function renderAc(p) {
    var el = acEl(p); if (!el) return;
    el.innerHTML = '';
    state.acItems.forEach(function (it, i) {
      var row = document.createElement('div');
      row.className = 'wp-ac-item' + (i === state.acIndex ? ' wp-ac-item--active' : '');
      if (it.char) {                   // emoticon: a glyph, not an image
        var sp = document.createElement('span');
        sp.className = 'wp-emoji';
        sp.textContent = it.char;      // textContent — XSS-safe
        row.appendChild(sp);
      } else {
        var img = document.createElement('img'); img.className = 'wp-emote'; img.src = it.url; img.alt = it.name;
        if (it.srcset) img.srcset = it.srcset;
        row.appendChild(img);
      }
      var nm = document.createElement('span'); nm.textContent = it.name;
      row.appendChild(nm);
      row.addEventListener('mousedown', function (e) { e.preventDefault(); state.acIndex = i; acceptAc(p); });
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
    if (!items.length) { hideAc(p); return; }
    var pk = p.querySelector('[data-wp="emotepicker"]'); if (pk) pk.style.display = 'none';
    state.acItems = items; state.acIndex = 0; renderAc(p);
  }
  function moveAc(p, d) {
    if (!state.acItems.length) return;
    state.acIndex = (state.acIndex + d + state.acItems.length) % state.acItems.length;
    renderAc(p);
  }
  function acceptAc(p) {
    var ta = p.querySelector('[data-wp="input"]');
    var it = state.acItems[state.acIndex];
    if (!it) { hideAc(p); return; }
    var cw = currentWord(ta.value, ta.selectionStart);
    var insert = it.name + ' ';
    ta.value = ta.value.slice(0, cw.start) + insert + ta.value.slice(cw.end);
    var pos = cw.start + insert.length;
    ta.selectionStart = ta.selectionEnd = pos;
    if (!it.char) noteRecent(it.name);   // "Recent" resolves names against the emote map
    hideAc(p); ta.focus(); autoGrow(ta);
  }
  function buildPanel() {
    if (state.panel) return state.panel;
    var p = document.createElement('div');
    p.className = 'wp-panel';
    p.innerHTML =
      '<div class="wp-head">' +
      '<span class="wp-title">Watch Party</span>' +
      '<span class="wp-status" data-wp="status"></span>' +
      '<button class="wp-close" data-wp="close" aria-label="Close chat">×</button></div>' +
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
      '<button type="button" class="wp-emote-btn" data-wp="emotebtn" title="Emotes" aria-label="Emotes">😀</button>' +
      '</div></form>';
    document.body.appendChild(p);
    p.querySelector('[data-wp="close"]').addEventListener('click', function () {
      toggle();
    });
    // The call area can move out of the panel (to the camera column); a rebuilt panel brings its
    // own, so an old one left in the column is dropped along with its tiles.
    if (state.callRoot && state.callRoot.parentNode) state.callRoot.remove();
    state.callRoot = p.querySelector('[data-wp="call"]');
    dropAllTiles();
    // Floating chat: drag by the header, resize from the corner grip (inert when docked).
    p.querySelector('.wp-head').addEventListener('pointerdown', function (e) { chatPointerDown(e, false); });
    var chatGrip = document.createElement('div');
    chatGrip.className = 'wp-chat-size'; chatGrip.title = 'Drag to resize';
    p.appendChild(chatGrip);
    chatGrip.addEventListener('pointerdown', function (e) { chatPointerDown(e, true); });
    // Floating chat goes see-through when idle; hover, focus and new messages make it solid.
    p.addEventListener('mouseenter', function () { state.chatHover = true; wakeChat(); });
    p.addEventListener('mouseleave', function () { state.chatHover = false; wakeChat(); });
    p.addEventListener('focusin', function () { wakeChat(); });
    p.addEventListener('focusout', function () { wakeChat(); });
    var form = p.querySelector('[data-wp="form"]');
    var input = p.querySelector('[data-wp="input"]');
    form.addEventListener('submit', function (e) { e.preventDefault(); sendCurrent(p); });
    input.addEventListener('input', function () {
      autoGrow(input); updateAc(p);
      if (input.value.trim()) {
        sendTyping(true);
        if (state.typingTimer) clearTimeout(state.typingTimer);
        state.typingTimer = setTimeout(function () { sendTyping(false); }, 3000);
      } else {
        if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
        sendTyping(false);
      }
    });
    input.addEventListener('blur', function () {
      hideAc(p);
      if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
      sendTyping(false);
    });
    input.addEventListener('keydown', function (e) {
      // Enter (and the arrows) while an IME is composing belong to the IME: that Enter accepts a
      // Japanese/Chinese/Korean conversion, and sending there sent the half-typed text
      if (e.isComposing || e.keyCode === 229) return;
      if (acOpen(p)) {
        if (e.key === 'ArrowDown') { e.preventDefault(); moveAc(p, 1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); moveAc(p, -1); return; }
        if (e.key === 'Tab') { e.preventDefault(); acceptAc(p); return; }
        if (e.key === 'Escape') { e.preventDefault(); hideAc(p); return; }
      }
      if (e.key === 'Escape' && state.replyTo) { e.preventDefault(); cancelReply(); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCurrent(p); }
    });
    // Swallow key events inside the panel so Jellyfin's global player shortcuts
    // (m=mute, f=fullscreen, space=play/pause, arrows=seek) don't fire while typing.
    // Bubble-phase stopPropagation: the input still receives the key (target phase),
    // but it never reaches Jellyfin's document-level keydown handler.
    ['keydown', 'keyup', 'keypress'].forEach(function (evt) {
      p.addEventListener(evt, function (e) { e.stopPropagation(); });
    });
    // Contain the mouse wheel inside the chat: it scrolls the chat's own scrollable lists
    // (messages, autocomplete, emote grid) but never reaches Jellyfin's player handlers and
    // never scrolls the page/video behind the panel.
    p.addEventListener('wheel', function (e) {
      e.stopPropagation();
      var sc = e.target && e.target.closest && e.target.closest('[data-wp="msgs"],[data-wp="ac"],[data-wp="emotescroll"]');
      if (!sc) e.preventDefault();
    }, { passive: false });
    var msgsBox = p.querySelector('[data-wp="msgs"]');
    var newbar = p.querySelector('[data-wp="newbar"]');
    newbar.addEventListener('click', function () { jumpToLatest(p); });
    msgsBox.addEventListener('scroll', function () {
      if (nearBottom(msgsBox)) clearNewbar(p);
    });
    var emotebtn = p.querySelector('[data-wp="emotebtn"]');
    emotebtn.addEventListener('click', function (e) { e.stopPropagation(); togglePicker(p); });
    var emotesearch = p.querySelector('[data-wp="emotesearch"]');
    emotesearch.addEventListener('input', debounced(function () { renderEmoteGrid(p, emotesearch.value); }, SEARCH_DEBOUNCE_MS));
    emotesearch.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;          // the IME's Enter (see the input's)
      if (e.key === 'Enter') {
        e.preventDefault();
        // Follows the grid's own order (Emoticons render above All emotes), so Enter always
        // inserts the item the user can see first.
        var ta2 = p.querySelector('[data-wp="input"]');
        var tic = emoticonList(emotesearch.value, 1)[0];
        var first = tic || filterEmotes(state.emoteMap, emotesearch.value)[0];
        if (first) {
          if (tic) { insertAtCursor(ta2, tic.name + ' '); ta2.focus(); autoGrow(ta2); }
          else insertEmote(ta2, first.name);
          togglePicker(p);
        }
        return;
      }
      if (e.key === 'Escape') { togglePicker(p); var ta = p.querySelector('[data-wp="input"]'); if (ta) ta.focus(); }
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
    if (state.ws && state.ws.readyState === 1) { state.ws.send(JSON.stringify(obj)); return true; }
    return false;
  }
  function sendTyping(active) {
    if (active) {
      var t = Date.now();
      if (state.typingActive && t - state.lastTypingSent < 2000) return;  // throttle refreshes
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
      .filter(function (u) { return u && u.user !== state.user; })
      .map(function (u) { return u.name; });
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
        e.stopPropagation(); sendReact(row.dataset.wpId, emoji);
      });
      box.appendChild(chip);
    });
  }
  // ---- replies ----
  function startReply(m, name) {
    state.replyTo = { id: String(m.id), user: m.user, nick: m.nick || '',
                      color: m.color || '', text: m.text || '', name: name };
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
    el.innerHTML = '';                       // static markup only; content is built as nodes
    var rt = state.replyTo;
    if (!rt) { el.style.display = 'none'; return; }
    el.style.display = '';
    var lab = document.createElement('span');
    lab.className = 'wp-quote-user';
    lab.textContent = 'Replying to ' + rt.name;      // textContent — XSS-safe
    lab.style.color = validColor(rt.color) || colorForUser(rt.user);
    var body = document.createElement('span');
    body.className = 'wp-quote-text';
    body.textContent = replyExcerpt(rt.text);        // textContent — XSS-safe
    var x = document.createElement('button');
    x.type = 'button'; x.className = 'wp-reply-x'; x.textContent = '×';
    x.title = 'Cancel reply';
    x.setAttribute('aria-label', 'Cancel reply');
    x.addEventListener('click', function (e) { e.stopPropagation(); cancelReply(); });
    el.appendChild(lab); el.appendChild(body); el.appendChild(x);
  }
  function mkQuote(rt) {
    var q = document.createElement('div');
    q.className = 'wp-quote';
    q.setAttribute('role', 'button');
    q.tabIndex = 0;
    q.title = 'Jump to message';
    var name = document.createElement('span');
    name.className = 'wp-quote-user';
    name.textContent = displayName(rt.nick, rt.user);        // textContent — XSS-safe
    name.style.color = validColor(rt.color) || colorForUser(rt.user);
    var body = document.createElement('span');
    body.className = 'wp-quote-text';
    // Emotes render inside a quote; mention names deliberately do NOT — a pill inside
    // someone else's quoted words is noise, and the row itself already carries the ping.
    appendEmoteRun(body, String(rt.text == null ? '' : rt.text), state.emoteMap, []);
    q.appendChild(name); q.appendChild(body);
    function go(e) { e.stopPropagation(); jumpToMessage(rt.id); }
    q.addEventListener('click', go);
    q.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); }
    });
    return q;
  }
  function jumpToMessage(id) {
    var row = state.rowsById[String(id)];
    if (!row) return;         // parent trimmed from the DOM (or never in this session) — no-op
    row.scrollIntoView({ block: 'center' });
    // Own the timer: a re-click within the previous flash's window must cancel that timer,
    // or it fires later and cuts the new flash short instead of letting it run its course.
    if (row._wpFlashTimer) { clearTimeout(row._wpFlashTimer); row._wpFlashTimer = null; }
    row.classList.remove('wp-flash');
    void row.offsetWidth;     // reflow: restarts the animation when the row is re-clicked
    row.classList.add('wp-flash');
    row._wpFlashTimer = setTimeout(function () {
      row.classList.remove('wp-flash');
      row._wpFlashTimer = null;
    }, 1200);
  }

  function openPicker(row) {
    var existing = row.querySelector('[data-wp="picker"]');
    if (existing) { existing.parentNode.removeChild(existing); return; } // toggle
    var picker = document.createElement('div');
    picker.className = 'wp-react-picker';
    picker.setAttribute('data-wp', 'picker');
    state.reactionSet.forEach(function (emoji) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = emoji;
      b.addEventListener('click', function (e) {
        e.stopPropagation(); sendReact(row.dataset.wpId, emoji);
        if (picker.parentNode) picker.parentNode.removeChild(picker);
      });
      picker.appendChild(b);
    });
    row.appendChild(picker);
  }

  function mkEmoteImg(e) {
    var img = document.createElement('img');
    img.className = 'wp-emote';
    img.src = e.url; img.alt = ':' + e.name + ':'; img.title = e.name;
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
      a.textContent = link.url;        // textContent — XSS-safe
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      parent.appendChild(a);
      if (link.post) parent.appendChild(document.createTextNode(link.post));
      return;
    }
    if (names && names.length && mentionToken(value, names)) {
      var sp = document.createElement('span');
      sp.className = 'wp-mention';
      sp.textContent = value;          // textContent — XSS-safe
      parent.appendChild(sp);
      return;
    }
    parent.appendChild(document.createTextNode(value));
  }
  function mkEmojiEl(g) {
    var sp = document.createElement('span');
    sp.className = 'wp-emoji';
    sp.textContent = g.char;           // textContent — XSS-safe
    sp.title = g.name;                 // hover shows the emoticon that produced it
    sp.setAttribute('role', 'img');
    sp.setAttribute('aria-label', g.label);
    return sp;
  }
  function appendTokens(parent, tokens, names) {
    groupEmoteStacks(tokens).forEach(function (g) {
      if (g.type === 'text') { appendTextValue(parent, g.value, names); return; }
      if (g.type === 'emoji') { parent.appendChild(mkEmojiEl(g)); return; }
      if (!g.overlays.length) { parent.appendChild(mkEmoteImg(g.base)); return; }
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
  window.__WATCHPARTY_TEST__.checkTiles = checkTiles;
  window.__WATCHPARTY_TEST__.addSystemLine = function (t) { return addSystemLine(state.panel, t); };
  window.__WATCHPARTY_TEST__.state = state;
  window.__WATCHPARTY_TEST__.setPureCall = function (on) { setPureCall(on); };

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
      grouped = false;   // the first unread names its author, even mid-burst
    }
    var row = document.createElement('div');
    row.className = 'wp-msg' + (grouped ? ' wp-msg--cont' : '') +
                    (mention ? ' wp-msg--mention' : '') +
                    (isEmoteOnly(tokens) ? ' wp-msg--jumbo' : '');
    if (m.replyTo) row.appendChild(mkQuote(m.replyTo));   // first child: its own line, above
    var who = document.createElement('span');
    who.className = 'wp-user';
    who.textContent = dn;                      // textContent — XSS-safe
    who.style.color = validColor(m.color) || colorForUser(m.user);  // chosen color, else hue keyed on identity
    var txt = document.createElement('span');
    txt.className = 'wp-text';
    appendTokens(txt, tokens, names);
    var wall = m.ts ? new Date(m.ts * 1000).toLocaleTimeString() : '';
    var time = document.createElement('span');
    time.className = 'wp-time';
    time.textContent = wall;                   // local wall-clock time
    var tip = m.item || wall;                  // hover: SxxExx · title -> local time
    if (tip) time.title = tip;
    if (time.textContent) row.appendChild(time);
    if (!grouped) {                            // follow-ups in a block drop the name
      var sep = document.createElement('span');
      sep.className = 'wp-sep';
      sep.textContent = ': ';
      row.appendChild(who); row.appendChild(sep);
    }
    row.appendChild(txt);
    box.appendChild(row);
    state.msgRowCount++;
    state.lastMsgMeta = meta;
    if (m.id != null) { row.dataset.wpId = String(m.id); state.rowsById[String(m.id)] = row; }
    trimMsgRows(box);
    row._wpReactions = m.reactions || {};
    var reacts = document.createElement('div');
    reacts.className = 'wp-reacts';
    reacts.setAttribute('data-wp', 'reacts');
    row.appendChild(reacts);
    var add = document.createElement('button');
    add.type = 'button'; add.className = 'wp-react-add'; add.textContent = '+';
    add.title = 'React';
    add.setAttribute('aria-label', 'Add reaction');
    add.addEventListener('click', function (e) { e.stopPropagation(); openPicker(row); });
    row.appendChild(add);
    var rep = document.createElement('button');
    rep.type = 'button'; rep.className = 'wp-reply-add'; rep.textContent = '↩';
    rep.title = 'Reply';
    rep.setAttribute('aria-label', 'Reply');
    rep.addEventListener('click', function (e) { e.stopPropagation(); startReply(m, dn); });
    row.appendChild(rep);
    renderReacts(row);
    if (atBottom) {
      box.scrollTop = box.scrollHeight;
    } else if (state.open) {
      state.newInPanel++;
      showNewbar(state.panel);
    }
    if (!chatVisible()) { state.unread++; renderBadge(); if (!replay) wakeDock(); }
    else wakeChat(true);
    maybeToast(m, replay);
  }

  // live=false dims the status dot, so "reconnecting…" doesn't sit behind a green light.
  function setStatus(s, live) {
    var el = state.panel && state.panel.querySelector('[data-wp="status"]');
    if (el) {
      el.textContent = s; el.title = '';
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
    if (on) { b.textContent = state.unread > 99 ? '99+' : state.unread; b.style.display = ''; }
    else { b.style.display = 'none'; }
  }

  // ---- layout (see effectiveLayout): where the chat and the cameras go ----
  function prefGet(k, def) { try { var v = localStorage.getItem(k); return v === null ? def : v; } catch (e) { return def; } }
  function prefSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function layoutPrefs() {
    var cm = prefGet('wp_chat_mode', null), vm = prefGet('wp_video_mode', null);
    // carried over from the v16 settings: the floating-chat switch and the Theater layout
    if (cm === null) cm = prefGet('wp_chatfloat', '0') !== '0' ? 'float' : 'sidebar';
    if (vm === null) vm = prefGet('wp_layout', 'sidebar') === 'theater' ? 'float' : 'sidebar';
    var mx = Number(prefGet('wp_cam_max', '4'));
    return { chatMode: cm, videoMode: vm, chat: prefGet('wp_chat', '1') !== '0',
             self: prefGet('wp_selfview', '1') !== '0',
             view: prefGet('wp_video_view', 'everyone') === 'speaker' ? 'speaker' : 'everyone',
             camMax: CAM_MAX.indexOf(mx) !== -1 ? mx : 4, pick: camPicks(),
             // pure call is the CALL's mode, not a per-viewer setting (user, 10-10)
             pure: !!(state.callSnap && state.callSnap.roomPure && state.callSnap.roomPure.on) };
  }
  // How many cameras the rotation shows (0 = all) and per-person Pin / Hide, by user name.
  var CAM_MAX = [1, 2, 3, 4, 6, 0];
  function camPicks() {
    try { var o = JSON.parse(prefGet('wp_cam_pick', '{}')); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
  }
  function setCamPick(user, v) {
    var o = camPicks();
    if (v === 'pin' || v === 'hide') o[user] = v; else delete o[user];
    prefSet('wp_cam_pick', JSON.stringify(o));
    if (v === 'hide' && state.camSpot === user) state.camSpot = null;
    relayout();
  }
  function currentLayout() { return effectiveLayout(layoutPrefs(), !!(state.callSnap && state.callSnap.inCall)); }
  // Messages count as seen only when the chat is on screen (see-through counts).
  function chatVisible() { return state.open && currentLayout().chat; }
  function sidePref() { return prefGet('wp_side', 'right') === 'left' ? 'left' : 'right'; }

  function chatAlpha() {
    var a = Number(prefGet('wp_chat_alpha', '0.42'));
    return isFinite(a) ? Math.min(0.95, Math.max(0.1, a)) : 0.42;
  }
  function applyChatAlpha() { document.body.style.setProperty('--wp-chat-alpha', String(chatAlpha())); }

  // Runs on every call.js snapshot (~1/s while anyone talks): nothing here may restart timers
  // or re-place boxes unless something actually changed.
  function applyLayout() {
    var p = state.panel, b = document.body;
    if (!p) return;
    var eff = currentLayout(), inCall = !!(state.callSnap && state.callSnap.inCall);
    // The column: the chat panel when the chat is docked and open (cameras on top of it with
    // Sidebar video); otherwise, in a call with Sidebar video, a column for the cameras alone.
    var panelDocked = eff.chat && !eff.chatFloat && state.open;
    var camColumn = inCall && eff.videoMode === 'sidebar' && !panelDocked && !eff.pure;
    // Switching sides moves the HIDDEN panel from off-screen right to off-screen left (or back);
    // with its slide transition it would sweep across the screen. No animation for that jump.
    var left = sidePref() === 'left';
    if (b.classList.contains('wp-side-left') !== left) {
      b.classList.add('wp-side-switch');
      b.classList.toggle('wp-side-left', left);
      void b.offsetWidth;                        // apply the jump before transitions come back
      requestAnimationFrame(function () { requestAnimationFrame(function () { b.classList.remove('wp-side-switch'); }); });
    }
    b.classList.toggle('wp-chat-off', !eff.chat);
    b.classList.toggle('wp-chatfloat', eff.chatFloat);
    b.classList.toggle('wp-video-float', inCall && eff.videoMode === 'float' && !eff.pure);
    // pure call: the stage covers the area over the movie (shown/hidden by this class, never
    // removed: a picture-in-picture tile inside it must not be detached)
    b.classList.toggle('wp-pure', eff.pure);
    if (eff.pure) ensureStage();
    var C = window.__wpCall;
    if (C && C.setPure && state.pureSent !== eff.pure) { state.pureSent = eff.pure; C.setPure(eff.pure); }
    var call = state.callRoot;
    if (call) {
      var home = camColumn ? ensureCamCol() : p;
      if (call.parentNode !== home) {
        if (home === p) p.insertBefore(call, p.querySelector('[data-wp="msgs"]'));
        else home.appendChild(call);
        callReattach(call);          // a moved <video> pauses: re-attach + play
      }
    }
    if (state.camcol) state.camcol.classList.toggle('wp-in-call', camColumn);
    b.classList.toggle('wp-open', panelDocked || camColumn);
    b.classList.toggle('wp-chat-docked', panelDocked);
    b.classList.toggle('wp-chat-float', eff.chatFloat && state.open);
    // Everything floating is placed relative to the area over the movie: re-place it all when
    // that area (or the floating chat's presence) changes, not on every snapshot.
    var sig = [sidePref(), window.innerWidth, window.innerHeight, columnWidth(), b.classList.contains('wp-chat-float'), eff.pure].join();
    if (sig !== state.viewSig) { state.viewSig = sig; placeAll(); }
    applyChatAlpha();
    armChatIdle();
    renderSettings();
    renderBadge();
  }
  function placeAll() {
    if (document.body.classList.contains('wp-chat-float')) placeChat(); else unplaceChat();
    for (var k in state.boxes) if (state.boxes.hasOwnProperty(k)) state.boxes[k].place();
    placeStage();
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
      if (state.chatIdleTimer) { clearTimeout(state.chatIdleTimer); state.chatIdleTimer = null; }
      b.classList.remove('wp-chat-idle');
      return;
    }
    if (state.chatIdleTimer || b.classList.contains('wp-chat-idle')) return;
    wakeChat();
  }
  // Activity (hover, focus, a new message, opening it): restart the countdown.
  function wakeChat(fresh) {
    var b = document.body;
    if (state.chatIdleTimer) { clearTimeout(state.chatIdleTimer); state.chatIdleTimer = null; }
    if (!b.classList.contains('wp-chat-float')) { b.classList.remove('wp-chat-idle'); return; }
    var p = state.panel, busy = state.chatHover || (p && p.contains(document.activeElement));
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
      el.addEventListener(evt, function (e) { e.stopPropagation(); });
    });
    el.addEventListener('wheel', function (e) {
      e.stopPropagation();
      if (!(scrollSel && e.target.closest && e.target.closest(scrollSel))) e.preventDefault();
    }, { passive: false });
  }
  var NO_DRAG = 'button, select, input, label, a, textarea, .wp-call-q';
  // Pointer drag: move, or resize from a corner grip (o.resize: width, plus height when
  // o.height is given). Clamped to o.view() (default: the area over the movie); done(rect) runs
  // once the pointer is released after a real move (4 px), so a plain click stays a click.
  function dragBox(e, el, o, done) {
    e.stopPropagation();
    var r = el.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY, moved = false, M = FLOAT_MARGIN;
    function move(ev) {
      var dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!moved) { moved = true; el.classList.add('wp-box--drag'); }
      var v = (o.view || floatView)(), lo = v.x0 + M, hi = v.x0 + v.w - M;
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
    try { el.setPointerCapture(e.pointerId); } catch (x) {}
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    e.preventDefault();
  }
  // The column at the screen edge (docked chat panel, or the camera column), if any.
  function columnWidth() {
    if (!document.body.classList.contains('wp-open')) return 0;
    var c = state.camcol, el = c && c.classList.contains('wp-in-call') ? c : state.panel;
    return el ? el.getBoundingClientRect().width : 0;
  }
  // The area over the movie: the window minus the column, on whichever side it is.
  function floatView() {
    var c = columnWidth();
    return { x0: document.body.classList.contains('wp-side-left') ? c : 0,
             w: Math.max(0, window.innerWidth - c), h: window.innerHeight };
  }
  function wholeView() { return { x0: 0, w: window.innerWidth, h: window.innerHeight }; }
  // Stored "fx,fy" (+ optional sizes) → numbers, or null when never set.
  function savedPos(key) {
    var v = prefGet(key, null);
    if (v === null) return null;
    var a = String(v).split(',');
    return a.length >= 2 && a[0] !== '' ? a : null;
  }
  function savePos(key, el, extra) {
    var q = el.getBoundingClientRect(), v = floatView();
    var fr = floatFrac(q.left, q.top, q.width, q.height, v.w, v.h, v.x0);
    prefSet(key, fr.fx.toFixed(4) + ',' + fr.fy.toFixed(4) + (extra ? ',' + extra : ''));
  }

  // ---- floating chat (the panel itself, dragged by its header) ----
  function chatPointerDown(e, resize) {
    var p = state.panel;
    if (!p || e.button !== 0 || !document.body.classList.contains('wp-chat-float')) return;
    if (!resize && e.target.closest && e.target.closest('button, a, input, select, textarea')) return;
    dragBox(e, p, { resize: resize, left: p.classList.contains('wp-chat--grip-left'), width: chatWidth, height: chatHeight }, function (q) {
      savePos('wp_chat_pos', p);
      if (resize) prefSet('wp_chat_size', Math.round(q.width) + ',' + Math.round(q.height));
      placeChat();
    });
  }
  // Default: bottom-right of the movie, above Jellyfin's control bar.
  function placeChat() {
    var p = state.panel;
    if (!p || p.classList.contains('wp-box--drag')) return;
    var v = floatView(), M = FLOAT_MARGIN;
    var sz = String(prefGet('wp_chat_size', '')).split(',');
    var w = chatWidth(sz[0] || 340, v.w), h = chatHeight(sz[1] || Math.min(v.h * 0.52, 520), v.h - 2 * M);
    p.style.width = w + 'px'; p.style.height = h + 'px';
    var pos = savedPos('wp_chat_pos'), at;
    if (pos) at = floatPlace(pos[0], pos[1], w, h, v.w, v.h, v.x0);
    // default: bottom corner on the chat button's side, leaving the button's lane (64 px) free
    else if (sidePref() === 'left') at = { left: v.x0 + 72, top: Math.max(M, v.h - h - 104) };
    else at = { left: Math.max(v.x0 + M, v.x0 + v.w - w - 72), top: Math.max(M, v.h - h - 104) };
    p.style.left = at.left + 'px'; p.style.top = at.top + 'px';
    p.classList.toggle('wp-chat--grip-left', at.left + w / 2 > v.x0 + v.w / 2);
  }
  function unplaceChat() {
    var p = state.panel;
    if (!p) return;
    p.style.left = p.style.top = p.style.width = p.style.height = '';
    p.classList.remove('wp-chat--grip-left');
  }

  // ---- camera column (Sidebar video when the chat isn't the docked column) ----
  // .wp-float marks it as ours for movieVideo() (it holds the call's <video>s).
  function ensureCamCol() {
    if (state.camcol && document.body.contains(state.camcol)) return state.camcol;
    var c = document.createElement('div');
    c.className = 'wp-float wp-camcol';
    c.setAttribute('data-wp', 'camcol');
    contain(c);
    document.body.appendChild(c);
    state.camcol = c;
    return c;
  }

  // ---- pure call: the stage (the call on the main screen, spec 2026-10-10) ----
  // .wp-float: movieVideo() skips the call's <video>s inside it. Sized to the area over the movie
  // (the docked chat column stays beside it); everything else of ours stays on top of it.
  function ensureStage() {
    if (state.stage && document.body.contains(state.stage)) return state.stage;
    var s = document.createElement('div');
    s.className = 'wp-float wp-stage';
    s.setAttribute('data-wp', 'stage');
    s.innerHTML = '<div class="wp-stage-people" data-wp="stagepeople"></div>' +
      '<div class="wp-stage-note" data-wp="stagemovie" hidden>▶ The movie is still playing behind the call</div>';
    contain(s);
    document.body.appendChild(s);
    state.stage = s;
    placeStage();
    return s;
  }
  function placeStage() {
    var s = state.stage;
    if (!s) return;
    var v = floatView(), key = v.x0 + ',' + v.w + ',' + v.h;
    s.style.left = v.x0 + 'px'; s.style.top = '0px';
    s.style.width = v.w + 'px'; s.style.height = v.h + 'px';
    // the pictures are laid out for the stage's size (renderCall): a new size lays them out again
    if (key !== state.stageKey) {
      state.stageKey = key;
      if (!state.stageRelayout) state.stageRelayout = setTimeout(function () {
        state.stageRelayout = null;
        if (state.callSnap && state.callSnap.inCall && currentLayout().pure) { relayout(); reportDisplaySize(); }
      }, 0);
    }
  }
  // A tile leaving the stage drops the geometry the stage gave it.
  function unstage(t) {
    if (!t.el.classList.contains('wp-tile--staged')) return;
    t.el.classList.remove('wp-tile--staged');
    t.el.style.left = t.el.style.top = t.el.style.width = t.el.style.height = '';
  }
  // Voice-only people as name cards while no camera is on (a blank black stage reads as broken).
  function renderStagePeople(snap, show) {
    var box = state.stage && state.stage.querySelector('[data-wp="stagepeople"]');
    if (!box) return;
    var want = dict(), id;
    if (show) for (id in snap.peers) if (own(snap.peers, id)) want[id] = snap.peers[id];
    [].slice.call(box.children).forEach(function (c) { if (!want[c.getAttribute('data-id')]) c.remove(); });
    for (id in want) {
      var pr = want[id], card = box.querySelector('[data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
      if (!card) {
        card = document.createElement('div'); card.className = 'wp-stage-card'; card.setAttribute('data-id', id);
        card.innerHTML = '<span class="wp-stage-initial"></span><span class="wp-stage-name"></span>';
        box.appendChild(card);
      }
      var nm = pr.name || pr.user || 'guest';
      card.querySelector('.wp-stage-initial').textContent = nm.charAt(0).toUpperCase();
      card.querySelector('.wp-stage-name').textContent = nm + (pr.remoteMic ? '' : ' 🔇');
      card.classList.toggle('wp-speaking', pr.level > 0.05);
    }
    box.hidden = !show;
  }
  function renderStageNote() {
    var n = state.stage && state.stage.querySelector('[data-wp="stagemovie"]');
    if (n) n.hidden = !(document.body.classList.contains('wp-pure') && moviePlaying(movieVideo()));
  }

  // ---- video windows (Floating video): one per camera, remembered per person ----
  // A reusable box: drag from anywhere but its controls, resize from the corner grip, placed
  // by fractions of the area over the movie. o.defaultAt(w, h, view) places a first-timer.
  function makeBox(key, o) {
    var el = document.createElement('div');
    el.className = 'wp-float wp-vbox';        // .wp-float: movieVideo() skips videos inside
    el.setAttribute('data-box', key);
    var grip = document.createElement('div');
    grip.className = 'wp-box-size'; grip.title = 'Drag to resize';
    el.appendChild(grip);
    contain(el);
    var box = { key: key, el: el, grip: grip };
    var prefKey = 'wp_box_' + key;
    el.addEventListener('pointerdown', function (e) {
      var resize = e.target === grip;
      if (e.button !== 0 || (!resize && e.target.closest && e.target.closest(NO_DRAG))) return;
      dragBox(e, el, { resize: resize, left: el.classList.contains('wp-box--grip-left'), width: floatWidth }, function (q) {
        savePos(prefKey, el, Math.round(q.width));
        box.place();
        if (resize) reportDisplaySize();          // a bigger window may want a sharper picture
      });
    });
    box.place = function () {
      if (el.classList.contains('wp-box--drag') || !el.parentNode) return;
      var v = floatView(), pos = savedPos(prefKey) || (o.legacy && o.legacy());
      var w = floatWidth(pos && pos[2] || o.width || 320, v.w);
      el.style.width = w + 'px';
      var h = el.offsetHeight || Math.round(w * 9 / 16);
      var at = pos ? floatPlace(pos[0], pos[1], w, h, v.w, v.h, v.x0) : o.defaultAt(w, h, v);
      el.style.left = at.left + 'px';
      el.style.top = at.top + 'px';
      // resize grip on the side facing the middle, so it never sits against an edge
      el.classList.toggle('wp-box--grip-left', at.left + w / 2 > v.x0 + v.w / 2);
    };
    document.body.appendChild(el);
    return box;
  }
  var SELF = '__self';
  // Window for a tile. People stack down the right of the movie (top-right first); your own
  // camera starts bottom-left. The first person inherits the v16 Theater floater's spot.
  function tileBox(key, t, index) {
    state.boxes = state.boxes || {};
    var bx = state.boxes[key];
    if (bx) return bx;
    var persist = key === SELF ? 'self' : 'peer:' + (t.user || key);
    bx = state.boxes[key] = makeBox(persist, {
      legacy: index === 0 && key !== SELF ? function () {
        var p = savedPos('wp_float_pos');
        return p ? [p[0], p[1], prefGet('wp_float_w', '320')] : null;
      } : null,
      defaultAt: function (w, h, v) {
        var M = FLOAT_MARGIN;
        if (key === SELF) return { left: v.x0 + 16, top: Math.max(M, v.h - h - 110) };
        return { left: Math.max(v.x0 + M, v.x0 + v.w - w - 16), top: Math.min(v.h - h - M, 72 + index * (h + 12)) };
      }
    });
    return bx;
  }
  function dropBox(key) {
    var bx = state.boxes && state.boxes[key];
    if (!bx) return;
    bx.el.remove();
    delete state.boxes[key];
  }
  // Speaker view, Floating: ONE window holding the large picture and the strip (a grid inside).
  var SPK = '__speaker';
  function speakerBox() {
    state.boxes = state.boxes || {};
    var bx = state.boxes[SPK];
    if (bx) return bx;
    bx = state.boxes[SPK] = makeBox('speaker', {
      width: 480,
      defaultAt: function (w, h, v) {
        // top-left of the movie: the pill and the per-person windows live on the right
        return { left: v.x0 + 16, top: Math.min(Math.max(FLOAT_MARGIN, v.h - h - FLOAT_MARGIN), 72) };
      }
    });
    bx.el.classList.add('wp-vbox--speaker');
    bx.inner = document.createElement('div');
    bx.inner.className = 'wp-call-grid wp-call-grid--speaker';
    bx.el.insertBefore(bx.inner, bx.grip);
    bx.fresh = true;
    return bx;
  }

  // ---- tiles: one per camera (people, then you) ----
  function makeTile(key, self) {
    var d = document, el = d.createElement('div');
    el.className = 'wp-tile' + (self ? ' wp-tile--self' : '');
    var v = d.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true;   // audio plays from call.js, in the tab
    if (self) v.setAttribute('data-wp', 'callself');
    var label = d.createElement('span'); label.className = 'wp-tile-name';
    var note = d.createElement('span'); note.className = 'wp-tile-note';
    el.appendChild(v); el.appendChild(label); el.appendChild(note);
    var t = { key: key, el: el, video: v, label: label, note: note, pip: false, user: null, shownAt: 0,
              frames: null, rvfc: 0 };
    armFrames(t);
    if (!self) {
      // pin (always in this viewer's rotation) and, in Speaker view, keep-large
      var pin = d.createElement('button');
      pin.type = 'button'; pin.className = 'wp-tile-pip wp-tile-pin'; pin.setAttribute('data-wp', 'pin'); pin.textContent = '📌';
      pin.setAttribute('aria-label', 'Pin');
      pin.addEventListener('click', function () {
        var who = t.user || key;
        setCamPick(who, camPicks()[who] === 'pin' ? '' : 'pin');
      });
      var spot = d.createElement('button');
      spot.type = 'button'; spot.className = 'wp-tile-pip wp-tile-spot'; spot.setAttribute('data-wp', 'spot'); spot.hidden = true;
      spot.setAttribute('aria-label', 'Keep large');
      spot.addEventListener('click', function () {
        var who = t.user || key;
        state.camSpot = state.camSpot === who ? null : who;
        relayout();
      });
      el.appendChild(spot); el.appendChild(pin);
      t.pin = pin; t.spot = spot;
      // call photos: shown only while everyone in the call allows them (renderCall)
      var shot = d.createElement('button');
      shot.type = 'button'; shot.className = 'wp-tile-pip wp-tile-shot'; shot.setAttribute('data-wp', 'shot'); shot.hidden = true;
      shot.textContent = '📸'; shot.title = 'Take a photo'; shot.setAttribute('aria-label', 'Take a photo');
      shot.addEventListener('click', function () { shootTile(t); });
      el.appendChild(shot);
      t.shot = shot;
      var pip = d.createElement('button');
      pip.type = 'button'; pip.className = 'wp-tile-pip'; pip.setAttribute('data-wp', 'pip');
      pip.title = 'Picture-in-picture'; pip.setAttribute('aria-label', 'Picture-in-picture'); pip.textContent = '⧉';
      pip.addEventListener('click', function () {
        if (v.requestPictureInPicture) v.requestPictureInPicture().then(null, function () {});
      });
      el.appendChild(pip);
    }
    // In the browser's own picture-in-picture window the tile's box or section hides entirely,
    // and comes back when that window closes. Never moved or re-attached meanwhile: either
    // would end the picture-in-picture.
    v.addEventListener('enterpictureinpicture', function () { t.pip = true; relayout(); });
    v.addEventListener('leavepictureinpicture', function () { t.pip = false; relayout(); });
    return t;
  }
  // Painted-frame counter for the watchdog (null where requestVideoFrameCallback is missing:
  // then "stuck" is never judged). ONE callback per arm: it counts the next painted frame and
  // stops; checkTiles re-arms every check. A callback re-armed on every frame of every tile (self
  // view included) cost ~5x the main-thread time, for a number read once per POLL_MS.
  function armFrames(t) {
    var v = t.video;
    if (!v.requestVideoFrameCallback) { t.frames = null; return; }
    if (t.frames === null) t.frames = 0;
    if (t.rvfc && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(t.rvfc);
    t.rvfc = v.requestVideoFrameCallback(function () { t.rvfc = 0; t.frames++; });
  }
  function dropTile(key) {
    var t = state.callTiles && state.callTiles[key];
    if (t) {
      if (t.video === document.pictureInPictureElement && document.exitPictureInPicture) {
        document.exitPictureInPicture().then(null, function () {});
      }
      t.video.srcObject = null;
      t.el.remove();
      delete state.callTiles[key];
    }
    dropBox(key);
  }
  function dropAllTiles() {
    for (var k in state.callTiles) if (state.callTiles.hasOwnProperty(k)) dropTile(k);
    for (k in state.boxes) if (state.boxes.hasOwnProperty(k)) dropBox(k);
    state.callTiles = {};
    state.boxes = {};
  }
  // Put a tile in its place; only when that changed (a move pauses the video: re-attach it).
  function homeTile(t, parent, before) {
    if (t.pip) return;                       // never disturb a picture-in-picture video
    if (t.el.parentNode === parent && (before === undefined || t.el.nextSibling === before)) return;
    parent.insertBefore(t.el, before || null);
    reattach(t.video);
  }

  function toggle() {
    state.open = !state.open;
    applyLayout();
    if (state.open) { state.unread = 0; renderBadge();
      wakeChat(true);
      var inp = state.panel && state.panel.querySelector('[data-wp="input"]');
      if (inp) inp.focus();
    } else {
      clearNewbar(state.panel);
      clearDivider();          // you've seen them; the next batch away gets a fresh marker
    }
  }
  // The chat button opens the chat; with the chat switched off (in a call) it switches it back on.
  function chatButtonClick() {
    if (!currentLayout().chat) { setChatOn(true); return; }
    toggle();
  }
  function setChatOn(on) {
    prefSet('wp_chat', on ? '1' : '0');
    if (on) { state.unread = 0; if (!state.open) toggle(); }
    relayout();
    if (on) wakeChat(true);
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
    b.innerHTML = '<span class="material-icons" aria-hidden="true">chat</span><span class="wp-btn-label">Chat</span>' +
      '<span class="wp-badge" style="display:none"></span>';
    b.addEventListener('click', chatButtonClick);
    d.insertBefore(b, d.querySelector('[data-wp="sepcall"]'));
    state.btn = b;
    placeDock();
    renderBadge();
  }
  function removeButton() {
    state.btn = null;                                  // it lives in the dock, removed below
    stopMicTest();
    ['dock', 'setPanel'].forEach(function (k) {
      if (state[k] && state[k].parentNode) state[k].parentNode.removeChild(state[k]);
      state[k] = null;
    });
    stopMicMeter();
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
      '<span class="wp-dk-grip" aria-hidden="true" title="Drag to move">⋮⋮</span>' +
      '<span class="wp-dk-sep" data-wp="sepcall" aria-hidden="true"></span>' +
      '<span class="wp-dk-seg" data-wp="callseg">' +
      '<button type="button" class="wp-callbtn" data-wp="callbtn" data-state="hidden" aria-haspopup="menu" aria-expanded="false" hidden></button>' +
      '<span class="wp-dk-incall" data-wp="dkcall" hidden>' +
      '<button type="button" class="wp-cb" data-wp="callmic" title="Mute" aria-label="Mute">🎙</button>' +
      '<button type="button" class="wp-cb" data-wp="callcam" title="Camera" aria-label="Camera">📷</button>' +
      '<button type="button" class="wp-cb" data-wp="callpure" title="Pure call: the call fills the screen" aria-label="Pure call" aria-pressed="false">⛶</button>' +
      '<button type="button" class="wp-cb wp-call-leave" data-wp="callleave">Leave</button></span></span>' +
      '<span class="wp-dk-sep" aria-hidden="true"></span>' +
      '<button type="button" class="wp-cb wp-dk-stk" data-wp="stickbtn" title="Stickers: drag an emote onto the movie" aria-label="Stickers" aria-expanded="false">😀</button>' +
      '<button type="button" class="wp-cb wp-dk-set" data-wp="settings" title="Settings" aria-label="Settings" aria-expanded="false">⚙</button>' +
      '<span class="wp-call-chips" data-wp="callchips"></span>' +
      '<button type="button" class="wp-call-audio" data-wp="callaudio" style="display:none">🔈 Enable call audio</button>' +
      '<span class="wp-call-note" data-wp="callnote"></span>' +
      // Call -> voice or video
      '<div class="wp-callmenu" data-wp="callmenu" role="menu" hidden>' +
      '<button type="button" role="menuitem" data-wp="callbtnvoice">🎙 Voice only</button>' +
      '<button type="button" role="menuitem" data-wp="callbtncam">📹 Video</button></div>';
    contain(d);
    d.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || (e.target.closest && e.target.closest(NO_DRAG))) return;
      dragBox(e, d, { view: wholeView }, function (q) {
        // the sidebar docks on the half of the screen the pill was left on
        var side = q.left + q.width / 2 < window.innerWidth / 2 ? 'left' : 'right';
        var changed = side !== sidePref();
        if (changed) prefSet('wp_side', side);
        savePos('wp_dock_pos', d);
        if (changed) relayout();
        placeDock(); placeSettings();
      });
    });
    document.body.appendChild(d);
    state.dock = d;
    ensureSettings();
    refreshDevices();              // ready before Settings first opens (enumerateDevices can be slow)
    wireDock();
    wireDockHide(d);
    renderDock(state.callSnap);
    placeDock();
    return d;
  }
  // Kept in the area over the movie. Default: the screen edge on the sidebar's side, middle —
  // where the chat button always was (a v18 chat-button spot is carried over).
  function placeDock() {
    var d = state.dock;
    if (!d || d.classList.contains('wp-box--drag')) return;
    var v = floatView(), pos = savedPos('wp_dock_pos') || savedPos('wp_btn_pos') || [sidePref() === 'left' ? 0 : 1, 0.5];
    // Measure at the left edge: a fixed box shrinks to the room right of it, so measured where it
    // sat near the right edge, the dock wrapped into rows and was placed that way.
    d.style.left = '0px';
    var at = floatPlace(pos[0], pos[1], d.offsetWidth, d.offsetHeight, v.w, v.h, v.x0);
    d.style.left = at.left + 'px'; d.style.top = at.top + 'px';
    state.dockW = d.offsetWidth;
  }
  // The dock keeps out of the movie: gone dockIdleMs() after the mouse stops, back when it moves or
  // a message arrives. One size whenever it shows (no small pill that grows on hover: at the right
  // and bottom edges the growth had to go left/up and pulled the pill out from under the mouse).
  // The delay (or never) is the viewer's pick in Settings > Hide these controls.
  // Held up while it's in use (hovered, settings / Call menu open, keyboard focus in it, dragging,
  // or the browser wants a click to enable call audio).
  // Settings > Hide these controls: '3' / '10' = hide after that many seconds, '0' = never
  function dockIdleMs() { var v = prefGet('wp_dock_hide', '3'); return v === '0' ? 0 : v === '10' ? 10000 : 3000; }
  function dockBusy() {
    var d = state.dock, s = state.setPanel, m = d && d.querySelector('[data-wp="callmenu"]');
    // keyboard focus only: a clicked button keeps focus too, and must not pin the dock open
    var f = d && d.contains(document.activeElement) && document.activeElement;
    try { f = f && f.matches(':focus-visible'); } catch (e) {}
    var t = state.tray;
    if (state.stkDrag || (t && t.style.display !== 'none')) return true;
    return !!(d && (d.classList.contains('wp-box--drag') || f ||
      (s && s.style.display !== 'none') || (m && !m.hidden) || (state.callSnap && state.callSnap.audioBlocked)));
  }
  function renderDockLook() {
    var d = state.dock;
    if (!d) return;
    var shown = !dockIdleMs() || dockBusy() || state.dockHover || state.dockAwake;
    if (shown && !state.dockAwake) wakeDock();     // busy: count down again once it's done
    // Reappearing under a still-moving mouse: the click aimed at the Jellyfin page beneath it
    // must not land on Leave, so for a moment only the chat button takes a click.
    if (shown && d.classList.contains('wp-dock--gone')) state.dockShownAt = Date.now();
    d.classList.toggle('wp-dock--gone', !shown);
    if (d.offsetWidth !== state.dockW) { placeDock(); placeSettings(); }
  }
  function wakeDock() {
    var now = Date.now();
    if (state.dockAwake && now - (state.dockWokeAt || 0) < 250) return;   // mousemove fires a lot
    state.dockWokeAt = now;
    if (state.dockIdleTimer) clearTimeout(state.dockIdleTimer);
    state.dockIdleTimer = null;
    if (dockIdleMs()) state.dockIdleTimer = setTimeout(function () {
      state.dockIdleTimer = null;
      state.dockAwake = false;
      renderDockLook();
    }, dockIdleMs());
    if (!state.dockAwake) { state.dockAwake = true; renderDockLook(); }
  }
  function wireDockHide(d) {
    d.addEventListener('mouseenter', function () { state.dockHover = true; renderDockLook(); });
    d.addEventListener('mouseleave', function () { state.dockHover = false; wakeDock(); renderDockLook(); });
    d.addEventListener('focusout', function () { setTimeout(renderDockLook, 0); });
    d.addEventListener('click', function (e) {
      // just reappeared (renderDockLook): anything but the chat button waits until it can be seen
      // (mouse clicks only: detail 0 = keyboard or script, which aim at a control they can see)
      if (e.detail > 0 && Date.now() - (state.dockShownAt || 0) < DOCK_SHOW_GUARD_MS && !(e.target.closest && e.target.closest('.wp-btn'))) {
        e.preventDefault(); e.stopPropagation();
      }
    }, true);
    if (!state.dockWakeWired) {                        // once per page: the dock may be rebuilt
      state.dockWakeWired = true;
      ['mousemove', 'pointerdown', 'touchstart', 'wheel'].forEach(function (t) {
        document.addEventListener(t, function () { wakeDock(); }, { capture: true, passive: true });
      });
    }
    state.dockAwake = false;
    wakeDock();
  }

  // ---- over the movie: stickers (drag an emote onto the picture) + message pop-ups ----
  // One layer fitted to the PICTURE (contentRect of the movie <video>), under all our boxes.
  // The server owns the sticker board (watchparty_server.py plan_sticker): budget, eviction,
  // cooldown; this side only draws it and previews a drop.
  function fxPref(k) { return prefGet(k, '1') !== '0'; }
  function ensureFx() {
    if (state.fx && document.body.contains(state.fx)) return state.fx;
    var f = document.createElement('div');
    f.className = 'wp-fx';
    f.setAttribute('aria-hidden', 'true');
    f.innerHTML = '<div class="wp-stickers"></div><div class="wp-toasts"></div>';
    document.body.appendChild(f);
    state.fx = f;
    return f;
  }
  function pictureRect() {
    var v = movieVideo();
    if (!v) return null;
    var r = v.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    return contentRect(r, v.videoWidth, v.videoHeight);
  }
  function fxBusy() {
    return Object.keys(state.stickers || {}).some(function (id) { return !!state.stickers[id].el; }) ||
           !!(state.fx && state.fx.querySelector('.wp-toast'));
  }
  // Re-fit the layer and everything on it; runs on resize/fullscreen, on every add, and every
  // 500 ms while anything is showing (the player moves/resizes the video on its own).
  function placeFx() {
    var f = state.fx;
    if (!f) return;
    var r = pictureRect();
    if (!r) { f.style.display = 'none'; return; }
    f.style.display = '';
    f.style.left = r.left + 'px'; f.style.top = r.top + 'px';
    f.style.width = r.width + 'px'; f.style.height = r.height + 'px';
    var local = { left: 0, top: 0, width: r.width, height: r.height };
    Object.keys(state.stickers || {}).forEach(function (id) {
      var st = state.stickers[id];
      if (!st.el) return;
      var b = stickerBox(local, st.x, st.y, st.s);
      st.el.style.left = b.left + 'px'; st.el.style.top = b.top + 'px';
      st.el.style.width = st.el.style.height = b.size + 'px';
      st.el.style.fontSize = (b.size * 0.8) + 'px';
    });
    placeToasts(r);
  }
  function fxLoop() {
    if (state.fxTimer) return;
    state.fxTimer = setInterval(function () {
      if (!fxBusy()) { clearInterval(state.fxTimer); state.fxTimer = null; return; }
      placeFx();
    }, 500);
  }
  // An emote name (7TV) or a glyph -> the element that draws it.
  function stickerFace(e) {
    var m = state.emoteMap && Object.prototype.hasOwnProperty.call(state.emoteMap, e) && state.emoteMap[e];
    if (m) { var img = mkEmoteImg({ name: e, url: m.url, srcset: m.srcset }); img.className = 'wp-stk-img'; img.alt = ''; return img; }
    var sp = document.createElement('span');
    sp.className = 'wp-stk-glyph';
    sp.textContent = e;                // textContent — XSS-safe
    return sp;
  }
  function addSticker(m) {
    if (!m || !m.id) return;
    (m.evicted || []).forEach(function (id) { removeSticker(id, true); });
    var mine = !!(state.user && m.user === state.user);
    if (state.stickers[m.id]) removeSticker(m.id, true);
    var ttl0 = Math.max(0, Number(m.ttl_ms) || 0);
    if (!mine && !fxPref('wp_fx_stickers')) {
      // not drawn, but still on the board: the drop preview's budget must count it
      var hid = { cost: stickerCost(snapScale(m.s)), user: m.user, el: null, timers: [] };
      hid.timers.push(setTimeout(function () { removeSticker(m.id, false); }, ttl0));
      state.stickers[m.id] = hid;
      return;
    }
    var f = ensureFx(), el = document.createElement('div');
    el.className = 'wp-stk' + (mine ? ' wp-stk--mine' : '');
    el.appendChild(stickerFace(m.e));
    var who = document.createElement('span');
    who.className = 'wp-stk-who';
    who.textContent = displayName(m.nick, m.user);
    who.style.color = validColor(m.color) || colorForUser(m.user);
    el.appendChild(who);
    if (mine) {
      el.title = 'Click to remove';
      el.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify({ type: 'unsticker', id: m.id }));
      });
    }
    var ttl = Math.max(0, Number(m.ttl_ms) || 0), FADE = 4000;
    var st = { x: Number(m.x) || 0, y: Number(m.y) || 0, s: snapScale(m.s), el: el, user: m.user,
               cost: stickerCost(snapScale(m.s)), timers: [] };
    state.stickers[m.id] = st;
    f.querySelector('.wp-stickers').appendChild(el);
    st.timers.push(setTimeout(function () {
      el.style.transitionDuration = Math.min(FADE, ttl) + 'ms';
      el.classList.add('wp-stk--fade');
    }, Math.max(0, ttl - FADE)));
    st.timers.push(setTimeout(function () { removeSticker(m.id, false); }, ttl));
    if (mine && !m.replayed) noteOwnDrop();
    placeFx(); fxLoop();
  }
  function removeSticker(id, quick) {
    var st = state.stickers && state.stickers[id];
    if (!st) return;
    delete state.stickers[id];
    st.timers.forEach(clearTimeout);
    if (!st.el) return;
    if (!quick) { if (st.el.parentNode) st.el.parentNode.removeChild(st.el); return; }
    st.el.style.transitionDuration = '300ms';
    st.el.classList.add('wp-stk--fade');
    setTimeout(function () { if (st.el.parentNode) st.el.parentNode.removeChild(st.el); }, 320);
  }
  function clearStickers() {
    Object.keys(state.stickers || {}).forEach(function (id) { removeSticker(id, false); });
    state.stickers = {};
  }
  function stickersUsed() {
    var u = 0;
    Object.keys(state.stickers || {}).forEach(function (id) { u += state.stickers[id].cost; });
    return u;
  }

  // Message pop-ups: Jellyfin's toast look, bottom-LEFT (Jellyfin's subtitles are bottom-centre),
  // lifted over the player controls and over any subtitle line that reaches them.
  function maybeToast(m, replay) {
    if (!fxPref('wp_fx_toasts') || !toastShouldShow(m, state.user, replay) || !pictureRect()) return;
    var f = ensureFx(), box = f.querySelector('.wp-toasts');
    var t = document.createElement('div');
    var names = myNames();
    var mention = !!((m.replyTo && state.user && m.replyTo.user === state.user) || mentionsMe(m.text, names));
    t.className = 'wp-toast' + (mention ? ' wp-toast--mention' : '');
    if (m.replyTo) {
      var q = document.createElement('div');
      q.className = 'wp-toast-re';
      q.textContent = '↩ ' + displayName(m.replyTo.nick, m.replyTo.user);
      t.appendChild(q);
    }
    var body = document.createElement('div');
    body.className = 'wp-toast-body';
    var who = document.createElement('span');
    who.className = 'wp-toast-who';
    who.textContent = displayName(m.nick, m.user);
    who.style.color = validColor(m.color) || colorForUser(m.user);
    body.appendChild(who);
    body.appendChild(document.createTextNode(': '));
    appendTokens(body, tokenizeEmotes(m.text, state.emoteMap), names);
    t.appendChild(body);
    box.appendChild(t);
    var all = box.querySelectorAll('.wp-toast:not(.wp-toast--out)');
    for (var i = 0; i < all.length - 3; i++) dropToast(all[i]);
    setTimeout(function () { dropToast(t); }, toastDurationMs(m.text));
    placeFx(); fxLoop();
  }
  function dropToast(t) {
    if (!t || t.classList.contains('wp-toast--out')) return;
    t.classList.add('wp-toast--out');
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 320);
  }
  function shown(el) {
    if (!el) return false;
    var cs = getComputedStyle(el), r = el.getBoundingClientRect();
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && r.height > 0;
  }
  function placeToasts(pic) {
    var box = state.fx && state.fx.querySelector('.wp-toasts');
    if (!box || !box.firstChild) return;
    var bottom = 16, picBottom = pic.top + pic.height;
    var tb = box.getBoundingClientRect();
    var osd = document.querySelector('.videoOsdBottom');
    if (osd && !osd.classList.contains('hide') && !osd.classList.contains('videoOsdBottom-hidden') && shown(osd)) {
      bottom = Math.max(bottom, picBottom - osd.getBoundingClientRect().top + 8);
    }
    var subs = document.querySelectorAll('.videoSubtitlesInner');
    for (var i = 0; i < subs.length; i++) {
      var sr = subs[i].getBoundingClientRect();
      if (!String(subs[i].textContent || '').trim() || !shown(subs[i])) continue;
      if (sr.left < tb.right && sr.right > tb.left) bottom = Math.max(bottom, picBottom - sr.top + 8);
    }
    if (nativeCueShowing(movieVideo())) bottom = Math.max(bottom, pic.height * NATIVE_CUE_LIFT);
    box.style.bottom = Math.min(bottom, pic.height * 0.7) + 'px';
  }

  // ---- the sticker tray (😀 in the dock) and drag-and-drop ----
  function ensureTray() {
    if (state.tray && document.body.contains(state.tray)) return state.tray;
    var t = document.createElement('div');
    t.className = 'wp-stktray';
    t.style.display = 'none';
    t.innerHTML = '<input type="search" class="wp-emote-search" data-wp="stksearch" placeholder="Search emotes" aria-label="Search emotes">' +
      '<div class="wp-stk-hint">Drag onto the movie · scroll or +/− to resize</div>' +
      '<div class="wp-emote-scroll" data-wp="stkscroll"></div>';
    contain(t, '[data-wp="stkscroll"]');
    t.querySelector('[data-wp="stksearch"]').addEventListener('input', debounced(function (e) { renderTray(e.target.value); }, SEARCH_DEBOUNCE_MS));
    t.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggleTray(false); });
    document.body.appendChild(t);
    state.tray = t;
    if (!state.trayOutside) {
      state.trayOutside = true;
      document.addEventListener('mousedown', function (e) {
        var tr = state.tray, b = state.dock && state.dock.querySelector('[data-wp="stickbtn"]');
        if (tr && tr.style.display !== 'none' && !state.stkDrag && !tr.contains(e.target) && !(b && b.contains(e.target))) toggleTray(false);
      });
    }
    return t;
  }
  function toggleTray(force) {
    var t = ensureTray(), open = typeof force === 'boolean' ? force : t.style.display === 'none';
    t.style.display = open ? '' : 'none';
    var b = state.dock && state.dock.querySelector('[data-wp="stickbtn"]');
    if (b) { b.setAttribute('aria-expanded', open ? 'true' : 'false'); b.classList.toggle('wp-cb--on', open); }
    if (open) {
      toggleSettings(false); toggleCallMenu(false);
      var q = t.querySelector('[data-wp="stksearch"]'); q.value = '';
      renderTray(''); placeTray(); q.focus();
    }
    renderDockLook();
  }
  function placeTray() {
    var s = state.tray, d = state.dock;
    if (!s || !d || s.style.display === 'none') return;
    var r = d.getBoundingClientRect(), M = FLOAT_MARGIN, G = 8, vw = window.innerWidth, vh = window.innerHeight;
    var w = s.offsetWidth, h = s.offsetHeight, left, top;
    var above = r.top - G - M >= h, below = vh - r.bottom - G - M >= h;
    if (above || below) {
      left = Math.min(vw - w - M, Math.max(M, r.right - w));
      top = above && (r.top > vh / 2 || !below) ? r.top - h - G : r.bottom + G;
    } else {
      left = r.left + r.width / 2 > vw / 2 ? r.left - w - G : r.right + G;
      left = Math.min(vw - w - M, Math.max(M, left));
      top = Math.min(vh - h - M, Math.max(M, r.bottom - h));
    }
    s.style.left = left + 'px'; s.style.top = top + 'px';
  }
  // Tray items: {name: what goes on the wire, url/srcset for 7TV, char for a glyph, title}.
  function trayItems(q) {
    var out = [], seen = {}, add = function (sec, it) { if (seen[it.name]) return; seen[it.name] = 1; sec.items.push(it); };
    var map = state.emoteMap || {};
    var mk7 = function (n) { return { name: n, url: map[n].url, srcset: map[n].srcset, title: n }; };
    if (!q) {
      var rec = { head: 'Recent', items: [] };
      state.recentEmotes.forEach(function (n) {
        if (Object.prototype.hasOwnProperty.call(map, n)) add(rec, mk7(n));
        else if (state.reactionSet.indexOf(n) !== -1) add(rec, { name: n, char: n, title: n });
      });
      if (rec.items.length) out.push(rec);
      var rs = { head: 'Reactions', items: [] };
      state.reactionSet.forEach(function (c) { add(rs, { name: c, char: c, title: c }); });
      if (rs.items.length) out.push(rs);
    }
    var ic = { head: 'Emoticons', items: [] };
    emoticonList(q || '', 0).forEach(function (e) { add(ic, { name: e.char, char: e.char, title: e.name + ' · ' + e.label }); });
    if (ic.items.length) out.push(ic);
    // "All emotes": the cached grid (allGrid), filtered in place
    out.push({ head: q ? '' : 'All emotes', all: true, items: [] });
    return out;
  }
  function trayButtons(grid) {
    grid.addEventListener('pointerdown', function (ev) { var hit = pickedName(ev, grid); if (hit) startStickDrag(ev, hit.name, hit.el); });
    grid.addEventListener('keydown', function (ev) {
      var hit = pickedName(ev, grid);
      if (hit && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); dropSticker(hit.name, 0.5, 0.5, 1, null); }
    });
    var imgs = grid.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) imgs[i].draggable = false;
  }
  function renderTray(q) {
    var sc = state.tray && state.tray.querySelector('[data-wp="stkscroll"]');
    if (!sc) return;
    sc.innerHTML = '';
    var secs = trayItems(String(q || '')), cache = allGrid('tray', trayButtons);
    if (!filterAll(cache, q)) secs = secs.filter(function (sec) { return !sec.all; });
    if (!secs.length) {
      var e = document.createElement('div'); e.className = 'wp-emote-empty';
      e.textContent = q ? 'No emotes match “' + q + '”' : 'No emotes loaded';
      sc.appendChild(e); return;
    }
    secs.forEach(function (sec) {
      if (sec.head) sc.appendChild(mkEmoteHead(sec.head));
      if (sec.all) { sc.appendChild(cache.grid); return; }
      var grid = document.createElement('div');
      grid.className = 'wp-emote-grid';
      sec.items.forEach(function (it) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'wp-emote-pick'; b.title = it.title;
        if (it.url) {
          var img = document.createElement('img');
          img.className = 'wp-emote'; img.src = it.url; img.alt = it.name; img.loading = 'lazy';
          if (it.srcset) img.srcset = it.srcset;
          img.draggable = false;
          b.appendChild(img);
        } else {
          var sp = document.createElement('span'); sp.className = 'wp-emoji'; sp.textContent = it.char;
          b.appendChild(sp);
        }
        b.addEventListener('pointerdown', function (ev) { startStickDrag(ev, it.name, b); });
        b.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); dropSticker(it.name, 0.5, 0.5, 1, null); }
        });
        grid.appendChild(b);
      });
      sc.appendChild(grid);
    });
  }
  // Cooldown as the server will judge it: 3 drops in 10 s, then 10 s off (a refusal from the
  // server sets the real end; this just greys the preview early).
  function noteOwnDrop() {
    var now = Date.now();
    state.stkDrops = (state.stkDrops || []).filter(function (t) { return now - t < 10000; });
    state.stkDrops.push(now);
  }
  function coolLeftMs() {
    var now = Date.now(), until = state.stkCoolUntil || 0;
    var d = (state.stkDrops || []).filter(function (t) { return now - t < 10000; });
    if (d.length >= 3) until = Math.max(until, d[0] + 10000);
    return Math.max(0, until - now);
  }
  function renderCoolBtn() {
    var b = state.dock && state.dock.querySelector('[data-wp="stickbtn"]');
    if (!b) return;
    var left = Math.ceil((state.stkCoolUntil || 0) - Date.now());
    b.classList.toggle('wp-stk-cool', left > 0);
    b.setAttribute('data-cool', left > 0 ? String(Math.ceil(left / 1000)) : '');
    if (left > 0) setTimeout(renderCoolBtn, Math.min(1000, left));
  }
  function startStickDrag(e, name, btn) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    var x0 = e.clientX, y0 = e.clientY, ghost = null, scale = 1;
    var drag = state.stkDrag = { name: name, scale: 1 };
    function size() { var r = pictureRect(); return Math.max(24, (r ? r.height : 640) * STICKER_BASE * scale); }
    function paint(cx, cy) {
      var sz = size(), cost = stickerCost(scale), used = stickersUsed();
      ghost.style.width = ghost.style.height = sz + 'px';
      ghost.style.fontSize = (sz * 0.8) + 'px';
      ghost.style.left = (cx - sz / 2) + 'px'; ghost.style.top = (cy - sz / 2) + 'px';
      var cool = coolLeftMs(), over = used + cost > STICKER_BUDGET + 1e-9;
      ghost.classList.toggle('wp-stk-ghost--cool', cool > 0);
      ghost.classList.toggle('wp-stk-ghost--over', !cool && over);
      ghost.querySelector('.wp-stk-cost').textContent = cool > 0 ? 'wait ' + Math.ceil(cool / 1000) + ' s'
        : (scale + '× · ' + (Math.round(Math.min(used + cost, 99) * 100) / 100) + '/' + STICKER_BUDGET + (over ? ' · bumps oldest' : ''));
      drag.cx = cx; drag.cy = cy;
    }
    function move(ev) {
      if (!ghost) {
        if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) return;
        ghost = document.createElement('div');
        ghost.className = 'wp-stk-ghost';
        ghost.appendChild(stickerFace(name));
        var c = document.createElement('span'); c.className = 'wp-stk-cost'; ghost.appendChild(c);
        document.body.appendChild(ghost);
      }
      paint(ev.clientX, ev.clientY);
    }
    function wheel(ev) {
      if (!ghost) return;
      ev.preventDefault(); ev.stopPropagation();
      scale = snapScale(scale + (ev.deltaY < 0 ? STICKER_S_STEP : -STICKER_S_STEP));
      drag.scale = scale; paint(drag.cx, drag.cy);
    }
    function key(ev) {
      if (!ghost) return;
      if (ev.key === '+' || ev.key === '=' || ev.key === '-' || ev.key === '−') {
        ev.preventDefault(); ev.stopPropagation();
        scale = snapScale(scale + (ev.key === '-' || ev.key === '−' ? -STICKER_S_STEP : STICKER_S_STEP));
        drag.scale = scale; paint(drag.cx, drag.cy);
      } else if (ev.key === 'Escape') { ev.stopPropagation(); end(null); }
    }
    function end(ev) {
      btn.removeEventListener('pointermove', move);
      btn.removeEventListener('pointerup', end);
      btn.removeEventListener('pointercancel', cancel);
      document.removeEventListener('wheel', wheel, true);
      document.removeEventListener('keydown', key, true);
      if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
      state.stkDrag = null;
      if (!ev) return;
      if (!ghost) { dropSticker(name, 0.5, 0.5, 1, null); return; }    // a plain click: centre, 1x
      var at = stickerFrac(pictureRect(), ev.clientX, ev.clientY);
      if (at) dropSticker(name, at.x, at.y, scale, { x: ev.clientX, y: ev.clientY });
    }
    function cancel() { end(null); }
    try { btn.setPointerCapture(e.pointerId); } catch (x) {}
    btn.addEventListener('pointermove', move);
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', cancel);
    document.addEventListener('wheel', wheel, { capture: true, passive: false });
    document.addEventListener('keydown', key, true);
    e.preventDefault();
  }
  function dropSticker(name, x, y, s, at) {
    if (!pictureRect()) { stickNote('Nothing playing to stick it on', at); return; }
    if (!(state.ws && state.ws.readyState === 1)) { stickNote('Not connected', at); return; }
    if (state.emoteMap && Object.prototype.hasOwnProperty.call(state.emoteMap, name)) noteRecent(name);
    state.stkLastAt = at;
    state.ws.send(JSON.stringify({ type: 'sticker', e: name, x: x, y: y, s: snapScale(s) }));
  }
  function stickNote(text, at) {
    var n = document.createElement('div');
    n.className = 'wp-stk-note';
    n.textContent = text;
    document.body.appendChild(n);
    var r = pictureRect(), x = at ? at.x : (r ? r.left + r.width / 2 : window.innerWidth / 2),
        y = at ? at.y : (r ? r.top + r.height / 2 : window.innerHeight / 2);
    n.style.left = Math.max(8, Math.min(window.innerWidth - n.offsetWidth - 8, x - n.offsetWidth / 2)) + 'px';
    n.style.top = Math.max(8, y - n.offsetHeight / 2) + 'px';
    setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, 2200);
  }
  function onStickerNo(m) {
    if (m.reason === 'cooldown') {
      state.stkCoolUntil = Date.now() + (Number(m.retry_ms) || 0);
      renderCoolBtn();
      stickNote('Cooling down — ' + Math.ceil((Number(m.retry_ms) || 0) / 1000) + ' s', state.stkLastAt);
    } else if (m.reason === 'full') stickNote('Screen full — try smaller', state.stkLastAt);
    else stickNote('Can\'t stick that', state.stkLastAt);
  }

  // ---- settings panel (⚙ in the dock): every setting in one place ----
  function ensureSettings() {
    if (state.setPanel && document.body.contains(state.setPanel)) return state.setPanel;
    var s = document.createElement('div');
    s.className = 'wp-setpanel';
    s.setAttribute('data-wp', 'laymenu');
    s.style.display = 'none';
    s.innerHTML =
      '<div class="wp-set-sec">Hide these controls</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Hide these controls" data-wp="setdockhide">' +
      '<button type="button" role="radio" data-mode="0" title="Always show the full controls">Never</button>' +
      '<button type="button" role="radio" data-mode="3" title="Hide 3 s after the mouse stops">After 3 s</button>' +
      '<button type="button" role="radio" data-mode="10" title="Hide 10 s after the mouse stops">After 10 s</button></div>' +
      '<div class="wp-set-sec">Over the video</div>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="setfxstk"> Stickers from others</label>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="setfxtoast"> Message pop-ups</label>' +
      '<div data-wp="setcopysec" style="display:none"><div class="wp-set-sec">Party copies</div>' +
      '<div class="wp-set-row"><span class="wp-set-note" data-wp="setcopynote"></span>' +
      '<button type="button" class="wp-cb wp-set-btn" data-wp="setcopies">Manage…</button></div></div>' +
      '<div class="wp-set-sec">Chat</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Chat layout" data-wp="setchat">' +
      '<button type="button" role="radio" data-mode="sidebar">Sidebar</button>' +
      '<button type="button" role="radio" data-mode="float">Floating</button></div>' +
      '<label class="wp-lay-alpha" data-wp="layalpharow"><span>Background</span>' +
      '<input type="range" min="10" max="95" step="5" data-wp="layalpha" aria-label="Floating chat background opacity when idle">' +
      '<output data-wp="layalphaval"></output></label>' +
      '<div class="wp-set-sec">Video</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Video layout" data-wp="setvideo">' +
      '<button type="button" role="radio" data-mode="sidebar">Sidebar</button>' +
      '<button type="button" role="radio" data-mode="float">Floating</button></div>' +
      '<div class="wp-set-note">The sidebar docks on the side of the screen the chat button is on — drag the button across to switch.</div>' +
      '<div class="wp-lay-seg" role="radiogroup" aria-label="Video view" data-wp="setview">' +
      '<button type="button" role="radio" data-mode="speaker" title="Whoever is talking large, the others in a strip">Speaker</button>' +
      '<button type="button" role="radio" data-mode="everyone" title="A picture per person">Everyone</button></div>' +
      '<div class="wp-set-row"><span class="wp-set-lbl">Cameras shown</span>' +
      '<select class="wp-set-sel" data-wp="setcammax" aria-label="Cameras shown"></select></div>' +
      '<div class="wp-set-note">Speaker: whoever is talking large, the others in a strip. Everyone: a picture each. ' +
      'Past the number shown, people rotate in when they talk — pin or hide them below or on their picture.</div>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="layself"> Show my camera</label>' +
      '<div data-wp="setpuresec"><label class="wp-q-hp"><input type="checkbox" data-wp="setpure"> Pure call — the call fills everyone\'s screen, up to 1080p</label>' +
      '<div class="wp-set-note">For everyone in the call (also the ⛶ button). Turning it on pauses whatever is playing.</div></div>' +
      '<div class="wp-set-row"><span class="wp-set-lbl">Camera</span>' +
      '<select class="wp-set-sel" data-wp="devcam" aria-label="Camera"></select></div>' +
      '<div class="wp-set-note wp-set-warn" data-wp="camnote"></div>' +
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
      '<div data-wp="spksec"><div class="wp-set-sec">Speaker</div>' +
      '<div class="wp-set-row"><select class="wp-set-sel" data-wp="devspk" aria-label="Speaker"></select>' +
      '<button type="button" class="wp-cb wp-set-btn" data-wp="spktest">Test</button></div>' +
      '<div class="wp-set-note wp-set-warn" data-wp="spknote"></div>' +
      '<div class="wp-set-note">Moves call voices only — the movie plays through your system\'s output.</div></div>' +
      '<div class="wp-set-sec">Call photos</div>' +
      '<label class="wp-q-hp"><input type="checkbox" data-wp="setphotos"> Allow call photos</label>' +
      '<div class="wp-set-note" data-wp="photonote"></div>' +
      '<div class="wp-set-note">Like FaceTime photos: the other person\'s browser takes the photo with their camera at its best quality. ' +
      'Works only when everyone in the call has this on, and you always see when someone takes yours.</div>' +
      '<div data-wp="peoplesec"><div class="wp-set-sec">People</div><div class="wp-people" data-wp="people"></div></div>' +
      '<div class="wp-set-note" data-wp="devnote"></div>' +
      '<div class="wp-call-q" data-wp="callqpanel">' +
      '<div class="wp-set-sec">Call quality</div>' +
      '<div class="wp-q-row"><span>Send video</span><select data-wp="cap-up-v"></select><select data-wp="cap-up-a"></select></div>' +
      '<div class="wp-q-row"><span>Receive video</span><select data-wp="cap-down-v"></select><select data-wp="cap-down-a"></select></div>' +
      '<div class="wp-q-row wp-q-prio"><span>When tight</span><select data-wp="prio" aria-label="When the connection is tight">' +
      '<option value="movie">Movie first (cameras step down)</option><option value="cams">Cameras first (the movie may drop quality or pause to buffer)</option></select></div>' +
      '<div class="wp-set-note">While the movie is paused or an episode is starting, cameras are never stepped down for it.</div></div>';
    contain(s, '.wp-setpanel');
    s.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggleSettings(false); });
    document.body.appendChild(s);
    state.setPanel = s;
    // a click anywhere else closes it (the dock's ⚙ toggles it itself); registered once
    if (!state.setOutside) document.addEventListener('mousedown', function (e) {
      var sp = state.setPanel, dk = state.dock;
      if (!sp || sp.style.display === 'none') return;
      if (sp.contains(e.target) || (dk && dk.contains(e.target))) return;
      toggleSettings(false);
    });
    state.setOutside = true;
    return s;
  }
  // Next to the dock, never over it (its ⚙ must stay clickable to close): above or below it
  // when there's room, else beside it (on the side facing the middle), clamped to the window.
  function placeSettings() {
    var s = state.setPanel, d = state.dock;
    if (!s || !d || s.style.display === 'none') return;
    var r = d.getBoundingClientRect(), M = FLOAT_MARGIN, G = 8, vw = window.innerWidth, vh = window.innerHeight;
    var w = s.offsetWidth, h = s.offsetHeight, left, top;
    var above = r.top - G - M >= h, below = vh - r.bottom - G - M >= h;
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
        var toLeft = c.left - G - w, toRight = c.right + G;
        if (toLeft >= M && (r.left + r.width / 2 > vw / 2 || toRight + w > vw - M)) left = toLeft;
        else if (toRight + w <= vw - M) left = toRight;
      }
    }
    s.style.left = left + 'px';
    s.style.top = top + 'px';
  }
  function toggleSettings(force) {
    var s = state.setPanel;
    if (!s) return;
    var open = typeof force === 'boolean' ? force : s.style.display === 'none';
    if (open) { toggleCallMenu(false); if (state.tray) toggleTray(false); }
    s.style.display = open ? '' : 'none';
    if (open) { refreshDevices(); renderSettings(); placeSettings(); }
    else { stopMicTest(); stopMicMeter(); renderSettings(); }
    renderDockLook();
  }
  // Mirrors the prefs into the panel whenever the layout is applied (in or out of a call).
  function renderSettings() {
    var s = state.setPanel, btn = state.dock && state.dock.querySelector('[data-wp="settings"]');
    if (!s || !btn) return;
    var open = s.style.display !== 'none';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.classList.toggle('wp-cb--on', open);
    if (!open) return;
    var prefs = layoutPrefs(), inCall = !!(state.callSnap && state.callSnap.inCall);
    var seg = function (name, cur) {
      var bs = s.querySelectorAll('[data-wp="' + name + '"] [data-mode]');
      for (var i = 0; i < bs.length; i++) bs[i].setAttribute('aria-checked', bs[i].getAttribute('data-mode') === cur ? 'true' : 'false');
    };
    seg('setdockhide', String(dockIdleMs() / 1000));
    s.querySelector('[data-wp="setfxstk"]').checked = fxPref('wp_fx_stickers');
    s.querySelector('[data-wp="setfxtoast"]').checked = fxPref('wp_fx_toasts');
    // party copies (local-copy.js): only when the server allows them
    var lc = window.__wpLocalCopy, lcOn = !!(lc && lc.enabled());
    s.querySelector('[data-wp="setcopysec"]').style.display = lcOn ? '' : 'none';
    if (lcOn) s.querySelector('[data-wp="setcopynote"]').textContent = lc.summary();
    seg('setchat', prefs.chatMode);
    seg('setvideo', prefs.videoMode);
    seg('setview', prefs.view);
    var cm = s.querySelector('[data-wp="setcammax"]');
    if (!cm.options.length) CAM_MAX.forEach(function (n) {
      var o = document.createElement('option'); o.value = String(n); o.textContent = n ? String(n) : 'All'; cm.appendChild(o);
    });
    if (document.activeElement !== cm) cm.value = String(prefs.camMax);
    s.querySelector('[data-wp="layalpharow"]').style.display = prefs.chatMode === 'float' ? '' : 'none';
    var al = s.querySelector('[data-wp="layalpha"]'), pct = String(Math.round(chatAlpha() * 100));
    if (al.value !== pct && document.activeElement !== al) al.value = pct;
    s.querySelector('[data-wp="layalphaval"]').textContent = al.value + '%';
    s.querySelector('[data-wp="layself"]').checked = prefs.self;
    s.querySelector('[data-wp="setpure"]').checked = prefs.pure;
    s.querySelector('[data-wp="setpuresec"]').style.display = inCall ? '' : 'none';
    var ph = state.callSnap && state.callSnap.photos, phMine = ph ? !!ph.mine : prefGet('wp_call_photos', '0') === '1';
    s.querySelector('[data-wp="setphotos"]').checked = phMine;
    var phNote = photoStatus(ph, inCall, phMine), phEl = s.querySelector('[data-wp="photonote"]');
    phEl.textContent = phNote;
    phEl.style.display = phNote ? '' : 'none';
    // voice isolation: the setting, and in a call what actually happened
    var vi = state.callSnap && state.callSnap.local && state.callSnap.local.voiceIso;
    s.querySelector('[data-wp="setvoiceiso"]').checked = vi ? !!vi.want : prefGet('wp_voiceiso', '0') === '1';
    var viNote = !inCall || !vi || !vi.want ? '' : vi.state === 'on' ? 'On.' : vi.state === 'starting' ? 'Starting…'
      : vi.state === 'failed' ? 'Couldn\'t start (' + (vi.err || 'error') + ') — using your normal microphone.' : '';
    s.querySelector('[data-wp="voiceisonote"]').textContent = viNote;
    s.querySelector('[data-wp="voiceisonote"]').style.display = viNote ? '' : 'none';
    // call quality needs a call: shown (with the live mic meter) only while in one
    var q = s.querySelector('[data-wp="callqpanel"]');
    q.style.display = inCall ? '' : 'none';
    if (inCall) renderCallQuality();
    renderDevices(s, inCall);
    renderPeople(s, inCall);
    // the level meter: your live call mic, or the pre-join test stream
    var snapL = state.callSnap && state.callSnap.local;
    var live = inCall && snapL && snapL.stream ? snapL.stream.getAudioTracks()[0] : state.micTest ? state.micTest.getAudioTracks()[0] : null;
    if (live && (!meter || meter.track !== live)) startMicMeter(live);
    else if (!live && meter) stopMicMeter();
    // rows come and go (slider, call quality): re-place so it never grows over the dock
    if (s.offsetHeight !== state.setH) { state.setH = s.offsetHeight; placeSettings(); }
  }

  // ---- call UI (renders call.js snapshots into the dock, the column and the windows) ----
  var VIDEO_TIERS = ['off', 'low', 'med', 'high', 'full'];    // 1080p only in pure call
  var VIDEO_LABELS = { off: 'Off', low: 'Low 360p', med: 'Medium 540p', high: 'High 720p', full: 'Full HD 1080p (pure call)' };
  var AUDIO_TIERS = [24000, 32000, 64000];
  // Call controls may be in the panel, the call area (wherever it sits), the dock or settings.
  function callEl(p, name) {
    var sel = '[data-wp="' + name + '"]', roots = [p, state.callRoot, state.dock, state.setPanel];
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i];
      if (!r) continue;
      if (r.matches && r.matches(sel)) return r;
      var hit = r.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }
  // (a "hide video" dock button used to set wp_call_video=0; it's gone, so drop the leftover)
  try { localStorage.removeItem('wp_call_video'); } catch (e) {}
  function attachStream(v, stream) {
    if (v.srcObject !== stream) v.srcObject = stream || null;
    if (stream && v.paused) { var pr = v.play(); if (pr && pr.then) pr.then(null, function () {}); }
  }
  // renderCall runs about once a second in a call: writes only what changed (an unchanged
  // textContent write still replaces the text node and dirties layout)
  function setText(el, v) { if (el.textContent !== v) el.textContent = v; }
  function setTitle(el, v) { if (el.title !== v) el.title = v; }
  // A <video> that moved in the DOM can stall: re-attaching its stream and calling play()
  // restarts it. Never for one in picture-in-picture (that would end it). Voice is unaffected
  // either way: call.js plays remote audio from the tab.
  function reattach(v) {
    var s = v.srcObject;
    if (!s || v === document.pictureInPictureElement) return;
    v.srcObject = null;
    attachStream(v, s);
  }
  function callReattach(root) {
    if (!root) return;
    var vids = root.querySelectorAll('.wp-tile video');
    for (var i = 0; i < vids.length; i++) reattach(vids[i]);
  }
  function fillSelect(sel, values, labels, cur) {
    if (!sel.options.length) {
      for (var i = 0; i < values.length; i++) {
        var o = sel.ownerDocument.createElement('option');
        o.value = String(values[i]);
        o.textContent = labels ? labels[values[i]] : (values[i] / 1000) + ' kbps';
        sel.appendChild(o);
      }
    }
    sel.value = String(cur);
  }
  function callSelectedCaps() {
    var p = state.panel;
    return { up: { v: callEl(p, 'cap-up-v').value, a: Number(callEl(p, 'cap-up-a').value) },
             down: { v: callEl(p, 'cap-down-v').value, a: Number(callEl(p, 'cap-down-a').value) } };
  }
  function callNotify(text) { if (state.panel) addSystemLine(state.panel, text); }

  function wireDock() {
    var p = state.panel, C = function () { return window.__wpCall; };
    callEl(p, 'settings').addEventListener('click', function () { toggleSettings(); });
    callEl(p, 'stickbtn').addEventListener('click', function () { toggleTray(); });
    // Call / Join opens the voice-or-video menu; picking one joins (inside that click, which
    // voice isolation's AudioContext needs)
    callEl(p, 'callbtn').addEventListener('click', function () { toggleCallMenu(); });
    callEl(p, 'callbtnvoice').addEventListener('click', function () { toggleCallMenu(false); joinCall(false); });
    callEl(p, 'callbtncam').addEventListener('click', function () { toggleCallMenu(false); joinCall(true); });
    if (!state.menuOutside) {                          // once per page: the dock may be rebuilt
      state.menuOutside = true;
      document.addEventListener('mousedown', function (e) {
        var d = state.dock, m = d && d.querySelector('[data-wp="callmenu"]'), b = d && d.querySelector('[data-wp="callbtn"]');
        if (m && !m.hidden && !m.contains(e.target) && !(b && b.contains(e.target))) toggleCallMenu(false);
      });
    }
    state.dock.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggleCallMenu(false); });
    callEl(p, 'callmic').addEventListener('click', function () {
      var c = C(), snap = state.callSnap;
      if (c && snap) c.setMic(!snap.local.mic);
    });
    callEl(p, 'callcam').addEventListener('click', function () {
      var c = C(), snap = state.callSnap;
      if (!c || !snap) return;
      var r = c.setCam(!snap.local.cam);
      if (r && r.then) r.then(null, function (e) {
        if (c.reportEvent) c.reportEvent({ ev: 'cam-fail', err: String((e && (e.name || e.message)) || e) });
        callNotify('Camera unavailable (permission denied or in use).');
      });
    });
    callEl(p, 'callpure').addEventListener('click', function () { setPureCall(!layoutPrefs().pure); });
    callEl(p, 'callleave').addEventListener('click', function (e) { var c = C(); if (c) c.leave(leaveWhy(e)); });
    callEl(p, 'callaudio').addEventListener('click', function () { var c = C(); if (c) c.resumeAudio(); });
    var sp = state.setPanel;
    sp.querySelector('[data-wp="setdockhide"]').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_dock_hide', b.getAttribute('data-mode'));
      state.dockWokeAt = 0;                            // restart the countdown with the new delay
      wakeDock(); renderDockLook(); renderSettings();
    });
    sp.querySelector('[data-wp="setfxstk"]').addEventListener('change', function (e) {
      prefSet('wp_fx_stickers', e.target.checked ? '1' : '0');
      if (!e.target.checked) Object.keys(state.stickers).forEach(function (id) {
        var st = state.stickers[id];
        if (st.user === state.user || !st.el) return;
        var el = st.el;              // keep counting it for the budget, just stop drawing it
        st.el = null;
        el.style.transitionDuration = '300ms'; el.classList.add('wp-stk--fade');
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 320);
      });
    });
    sp.querySelector('[data-wp="setfxtoast"]').addEventListener('change', function (e) {
      prefSet('wp_fx_toasts', e.target.checked ? '1' : '0');
      if (!e.target.checked && state.fx) { var ts = state.fx.querySelectorAll('.wp-toast'); for (var i = 0; i < ts.length; i++) dropToast(ts[i]); }
    });
    sp.querySelector('[data-wp="setchat"]').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_chat_mode', b.getAttribute('data-mode'));
      relayout();
      wakeChat(true);
    });
    sp.querySelector('[data-wp="setvideo"]').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_video_mode', b.getAttribute('data-mode'));
      relayout();
    });
    sp.querySelector('[data-wp="setview"]').addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-mode]');
      if (!b) return;
      prefSet('wp_video_view', b.getAttribute('data-mode'));
      relayout();
    });
    sp.querySelector('[data-wp="setcammax"]').addEventListener('change', function (e) {
      prefSet('wp_cam_max', e.target.value);
      relayout();
    });
    // The resting (see-through) background opacity. While sliding, show the resting look so the
    // change is visible even though the chat would otherwise be solid.
    sp.querySelector('[data-wp="layalpha"]').addEventListener('input', function (e) {
      prefSet('wp_chat_alpha', String(Number(e.target.value) / 100));
      applyChatAlpha();
      sp.querySelector('[data-wp="layalphaval"]').textContent = e.target.value + '%';
      if (state.chatIdleTimer) { clearTimeout(state.chatIdleTimer); state.chatIdleTimer = null; }
      if (document.body.classList.contains('wp-chat-float')) document.body.classList.add('wp-chat-idle');
    });
    // in the click handler on purpose: call.js creates its AudioContext right here (see there)
    sp.querySelector('[data-wp="setvoiceiso"]').addEventListener('change', function (e) {
      var c = C();
      if (c && c.setVoiceIso) c.setVoiceIso(!!e.target.checked);
      else prefSet('wp_voiceiso', e.target.checked ? '1' : '0');
      relayout();
    });
    sp.querySelector('[data-wp="layself"]').addEventListener('change', function (e) {
      prefSet('wp_selfview', e.target.checked ? '1' : '0');
      relayout();
    });
    sp.querySelector('[data-wp="setpure"]').addEventListener('change', function (e) { setPureCall(!!e.target.checked); });
    sp.querySelector('[data-wp="setphotos"]').addEventListener('change', function (e) {
      var c = C();
      if (c && c.setPhotos) c.setPhotos(!!e.target.checked);
      else prefSet('wp_call_photos', e.target.checked ? '1' : '0');
      relayout();
    });
    ['mic', 'cam', 'spk'].forEach(function (kind) {
      sp.querySelector('[data-wp="dev' + kind + '"]').addEventListener('change', function (e) {
        var c = C(), v = e.target.value;
        if (c && c.setDevice) c.setDevice(kind, v).then(null, function () {});
        else prefSet('wp_dev_' + kind, v);
        if (kind === 'mic' && state.micTest) startMicTest();               // test the newly chosen mic
        relayout();
      });
      // a list that changed while it was open is applied once it closes (see fillDevices)
      sp.querySelector('[data-wp="dev' + kind + '"]').addEventListener('blur', function () { renderSettings(); });
    });
    ['ns', 'ec', 'agc'].forEach(function (k) {
      sp.querySelector('[data-wp="proc' + k + '"]').addEventListener('change', function (e) {
        var c = C(), o = {};
        o[k] = !!e.target.checked;
        if (c && c.setMicProcessing) c.setMicProcessing(o);
        else prefSet('wp_mic_' + k, o[k] ? '1' : '0');
        if (state.micTest) startMicTest();
        relayout();
      });
    });
    sp.querySelector('[data-wp="mictest"]').addEventListener('click', function () {
      if (state.micTest) { stopMicTest(); renderSettings(); } else startMicTest();
    });
    sp.querySelector('[data-wp="setcopies"]').addEventListener('click', function () {
      if (window.__wpLocalCopy) { toggleSettings(false); window.__wpLocalCopy.open(); }
    });
    sp.querySelector('[data-wp="spktest"]').addEventListener('click', function () {
      var c = C();
      if (c && c.testSpeaker) c.testSpeaker();
    });
    var people = sp.querySelector('[data-wp="people"]');
    people.addEventListener('change', function (e) {
      var row = e.target.closest && e.target.closest('.wp-person');
      if (row && e.target.classList.contains('wp-person-pick')) setCamPick(row.getAttribute('data-user'), e.target.value);
    });
    people.addEventListener('input', function (e) {
      if (e.target.tagName === 'SELECT') return;
      var row = e.target.closest && e.target.closest('.wp-person'), c = C();
      if (row && c && c.setPeerVolume) c.setPeerVolume(row.getAttribute('data-user'), Number(e.target.value) / 100);
    });
    people.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('.wp-person-mute'), c = C();
      if (!b || !c || !c.setPeerVolume) return;
      c.setPeerVolume(b.parentNode.getAttribute('data-user'), null, b.getAttribute('aria-pressed') !== 'true');
    });
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', function () { if (state.setPanel && state.setPanel.style.display !== 'none') refreshDevices(); });
    }
    sp.querySelector('[data-wp="callqpanel"]').addEventListener('change', function (e) {
      var c = C();
      if (!c) return;
      if (e.target && e.target.getAttribute('data-wp') === 'prio') { if (c.setPrio) c.setPrio(e.target.value); return; }
      c.setCaps(callSelectedCaps());
    });
  }
  // The Call menu (voice only / video) opens beside the Call button: below it when the pill is
  // in the top half of the screen, above it otherwise; never together with settings.
  function toggleCallMenu(force) {
    var d = state.dock, m = d && d.querySelector('[data-wp="callmenu"]'), btn = d && d.querySelector('[data-wp="callbtn"]');
    if (!m) return;
    var open = typeof force === 'boolean' ? force : m.hidden;
    if (open && (btn.hidden || btn.disabled)) open = false;
    if (open === !m.hidden) return;
    m.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) return;
    toggleSettings(false);
    var live = btn.dataset.state === 'live';
    d.querySelector('[data-wp="callbtnvoice"]').textContent = live ? '🎙 Join with voice only' : '🎙 Voice only';
    d.querySelector('[data-wp="callbtncam"]').textContent = live ? '📹 Join with video' : '📹 Video';
    var r = d.getBoundingClientRect();
    m.classList.toggle('wp-callmenu--up', r.top > window.innerHeight / 2);
    // under the Call button, shifted left if it would run off the screen's right edge
    var left = Math.max(0, btn.offsetLeft), room = window.innerWidth - FLOAT_MARGIN - r.left - m.offsetWidth;
    m.style.left = Math.max(-r.left + FLOAT_MARGIN, Math.min(left, room)) + 'px';
    var first = m.querySelector('button');
    if (first) first.focus();
  }
  // Re-render after a settings change: renderCall when there is a snapshot (it re-applies the
  // layout first), else just the layout.
  function relayout() { if (state.callSnap) renderCall(state.callSnap); else applyLayout(); }
  // Join (or start) the call, camera on or off. A camera that is denied or busy (FaceTime,
  // Zoom) fails getUserMedia for the whole join, so that case retries with voice only.
  // Resolves true once in the call; failures get a chat line.
  var MEDIA_ERRORS = { NotAllowedError: 1, NotReadableError: 1, NotFoundError: 1, OverconstrainedError: 1, AbortError: 1, SecurityError: 1 };
  function joinCall(cam) {
    var c = window.__wpCall, snap = state.callSnap;
    if (!c || !snap || snap.inCall || callButtonView(snap).disabled) return Promise.resolve(false);
    stopMicTest();                                     // never hold the mic twice (some USB mics refuse)
    var method = cam ? 'video' : 'voice';
    var tell = function (ev, e) {
      if (c.reportEvent) c.reportEvent({ ev: ev, method: method, err: e ? String(e.name || e.message || e) : undefined });
    };
    var fail = function (e) {
      tell('join-fail', e);
      callNotify(e && e.message === 'full' ? 'The call is full.'
        : e && e.name === 'InsecureContextError' ? 'Calls need a secure page — open Jellyfin at its https:// address (browsers block the microphone on ' + location.protocol + '//' + location.host + ').'
        : e && e.name === 'NotSupportedError' ? 'Couldn\'t join the call — this browser has no microphone access.'
        : 'Couldn\'t join the call — the microphone permission is needed.');
      return false;
    };
    // join() runs synchronously inside the click (call.js creates its AudioContext there); a
    // synchronous throw still lands in fail() (reported + a chat line), never a dead button
    var first;
    try { first = c.join({ cam: !!cam }); } catch (e) { first = Promise.reject(e); }
    return first.then(function () { tell('join-ok'); return true; }, function (e) {
      if (!cam || !e || !MEDIA_ERRORS[e.name]) return fail(e);
      return c.join({ cam: false }).then(function () {
        tell('join-fallback', e);
        callNotify('Camera unavailable — joined with voice only.');
        return true;
      }, fail);
    });
  }
  // ---- pure call on/off (dock ⛶ or Settings; spec 2026-10-10 §2) ----
  // It's the whole call's mode: the switch goes to the server, and everyone's stage follows the
  // call-state that comes back. On while something plays: this page pauses the group's playback
  // (SyncPlay, so everyone stays in step) and leaves a player fullscreen that would hide the
  // stage. Off never resumes the movie.
  function setPureCall(on) {
    var c = window.__wpCall;
    if (!c || !c.setRoomPure || !(state.callSnap && state.callSnap.inCall)) return;
    var paused = on ? pauseForPure() : false;
    c.setRoomPure(on, paused);
    if (c.reportEvent) c.reportEvent({ ev: 'pure', detail: (on ? 'on' : 'off') + (paused ? ' paused' : '') });
  }
  // Everyone in the room (in the call or not) is told who switched it, and whether that paused
  // the movie; the state as found on (re)connect is applied silently.
  function notePureSwitch(snap) {
    var rp = snap && snap.roomPure;
    if (!rp) return;
    var was = state.pureSeen;
    state.pureSeen = rp.on;
    if (was === undefined || was === rp.on || !rp.live || !rp.by || !state.panel) return;
    addSystemLine(state.panel, rp.on ? '📺 ' + rp.by + ' switched the call to pure call' + (rp.paused ? ' and paused the movie' : '')
                                     : '📺 ' + rp.by + ' ended pure call');
  }
  function pauseForPure() {
    var v = movieVideo();
    if (!moviePlaying(v)) return false;
    var fs = document.fullscreenElement;
    if (fs && fs !== document.documentElement && document.exitFullscreen) document.exitFullscreen().then(null, function () {});
    if (room()) { try { room().pause(); } catch (e) {} return true; }
    var local = function () {
      try { var pm = window.__jfPM; if (pm && pm.pause) { pm.pause(); return; } } catch (e) {}
      try { v.pause(); } catch (e) {}
    };
    // jellyfin-apiclient's own requestSyncPlayPause is exactly this POST (checked in the 10.11 bundle)
    var a = api();
    if (state.groupId && a && (a.requestSyncPlayPause || (a.ajax && a.getUrl))) {
      var r;
      try { r = a.requestSyncPlayPause ? a.requestSyncPlayPause() : a.ajax({ type: 'POST', url: a.getUrl('SyncPlay/Pause') }); } catch (e) { r = null; }
      if (r && r.then) r.then(null, local); else local();
    } else local();
    return true;
  }

  // ---- call photos: the shutter on a tile, the saved file, the pop-ups ----
  var PHOTO_REASONS = { off: 'they have call photos off', 'not-everyone': 'not everyone in the call has photos on',
                        'camera-off': 'their camera is off', busy: 'their camera is busy', 'slow-down': 'one at a time',
                        timeout: 'no answer', gone: 'they left the call', failed: 'their camera couldn\'t take it' };
  function shootTile(t) {
    var c = window.__wpCall;
    if (!c || !c.takePhoto || t.shot.disabled) return;
    t.el.classList.remove('wp-tile--flash'); void t.el.offsetWidth; t.el.classList.add('wp-tile--flash');
    setTimeout(function () { t.el.classList.remove('wp-tile--flash'); }, 450);
    var who = t.label.textContent || 'them';
    c.takePhoto(t.key).then(function (shot) {
      var name = shot.name || who, url = savePhoto(shot.blob, photoFileName(name, new Date()));
      photoCard(url, 'Photo of ' + name + ' saved', shot.w + '×' + shot.h);
      callNotify('📸 Photo of ' + name + ' saved (' + shot.w + '×' + shot.h + ')');
    }, function (e) {
      callNotify('📸 Couldn\'t take a photo of ' + who + ' — ' + (PHOTO_REASONS[e && e.reason] || (e && e.reason) || 'it failed') + '.');
    });
  }
  // Someone took a photo of me: I see what they got (the subject always knows).
  function onPhotoEvent(ev) {
    if (!ev || ev.kind !== 'of-me' || !ev.blob) return;
    photoCard(keepUrl(URL.createObjectURL(ev.blob)), '📸 ' + ev.by + ' took a photo of you', ev.w + '×' + ev.h);
    callNotify('📸 ' + ev.by + ' took a photo of you');
  }
  // blob: URLs of this session's photos, newest last; the oldest are released past a dozen.
  function keepUrl(url) {
    state.shotUrls = state.shotUrls || [];
    state.shotUrls.push(url);
    while (state.shotUrls.length > 12) URL.revokeObjectURL(state.shotUrls.shift());
    return url;
  }
  function savePhoto(blob, filename) {
    var url = keepUrl(URL.createObjectURL(blob)), a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    return url;
  }
  function photoCard(url, text, sub) {
    var box = state.shotBox;
    if (!box || !document.body.contains(box)) {
      box = state.shotBox = document.createElement('div');
      box.className = 'wp-shots'; box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
    }
    var card = document.createElement('div'), img = document.createElement('img'), txt = document.createElement('div');
    card.className = 'wp-shot';
    img.src = url; img.alt = text; img.title = 'Open the photo';
    img.addEventListener('click', function () { window.open(url, '_blank'); });
    txt.className = 'wp-shot-text'; txt.textContent = text;
    var s2 = document.createElement('div'); s2.className = 'wp-shot-sub'; s2.textContent = sub || '';
    txt.appendChild(s2);
    var x = document.createElement('button');
    x.type = 'button'; x.className = 'wp-shot-x'; x.textContent = '×'; x.setAttribute('aria-label', 'Dismiss');
    x.addEventListener('click', function () { card.remove(); });
    card.appendChild(img); card.appendChild(txt); card.appendChild(x);
    box.appendChild(card);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(function () { card.remove(); }, 8000);
  }

  function renderCallQuality() {
    var snap = state.callSnap, p = state.panel;
    if (!snap || !snap.caps) return;
    fillSelect(callEl(p, 'cap-up-v'), VIDEO_TIERS, VIDEO_LABELS, snap.caps.up.v);
    fillSelect(callEl(p, 'cap-up-a'), AUDIO_TIERS, null, snap.caps.up.a);
    fillSelect(callEl(p, 'cap-down-v'), VIDEO_TIERS, VIDEO_LABELS, snap.caps.down.v);
    fillSelect(callEl(p, 'cap-down-a'), AUDIO_TIERS, null, snap.caps.down.a);
    var pr = callEl(p, 'prio');
    if (pr && snap.prio && pr.value !== snap.prio) pr.value = snap.prio;
  }
  var meter = null;
  // Level meter on one mic track (the call's raw mic, or the pre-join test); restarted when
  // that track changes (a device or processing switch swaps it).
  function startMicMeter(t) {
    stopMicMeter();
    if (!t || !window.AudioContext) return;
    try {
      var ac = new AudioContext(), an = ac.createAnalyser();
      an.fftSize = 512;
      ac.createMediaStreamSource(new MediaStream([t])).connect(an);
      var buf = new Float32Array(an.fftSize), bar = callEl(state.panel, 'callmeter');
      meter = { ac: ac, raf: 0, track: t };
      var step = function () {
        an.getFloatTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        bar.style.width = Math.min(100, Math.round(Math.sqrt(sum / buf.length) * 400)) + '%';
        meter.raf = requestAnimationFrame(step);
      };
      step();
      ac.resume().then(null, function () {});
    } catch (e) { meter = null; }
  }
  function stopMicMeter() {
    if (!meter) return;
    try { cancelAnimationFrame(meter.raf); meter.ac.close(); } catch (e) {}
    meter = null;
    var bar = callEl(state.panel, 'callmeter');
    if (bar) bar.style.width = '0%';
  }

  // ---- devices, the pre-join mic test, per-person volume ----
  function stored(k, def) { return prefGet(k, def); }
  function devState() {
    var l = state.callSnap && state.callSnap.local;
    if (l && l.dev) return { dev: l.dev, miss: l.devMiss, proc: l.proc, canSink: l.canSink };
    return { dev: { mic: stored('wp_dev_mic', ''), cam: stored('wp_dev_cam', ''), spk: stored('wp_dev_spk', '') },
             miss: {}, canSink: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
             proc: { ns: stored('wp_mic_ns', '1') !== '0', agc: stored('wp_mic_agc', '1') !== '0',
                     ec: stored('wp_mic_ec', null) !== null ? stored('wp_mic_ec', '1') !== '0' : stored('wp_call_hp', '0') !== '1' } };
  }
  function refreshDevices() {
    var C = window.__wpCall;
    var p = C && C.listDevices ? C.listDevices() : navigator.mediaDevices && navigator.mediaDevices.enumerateDevices
      ? navigator.mediaDevices.enumerateDevices().then(function (ds) {
          var o = { mic: [], cam: [], spk: [], labeled: false };
          ds.forEach(function (d) { var k = { audioinput: 'mic', videoinput: 'cam', audiooutput: 'spk' }[d.kind];
            if (k && d.deviceId) { o[k].push({ id: d.deviceId, label: d.label || '' }); if (d.label) o.labeled = true; } });
          return o; })
      : Promise.resolve({ mic: [], cam: [], spk: [], labeled: false });
    return p.then(function (d) { state.devices = d; renderSettings(); }, function () {});
  }
  var DEV_NAMES = { mic: 'Microphone', cam: 'Camera', spk: 'Speaker' };
  // Options rebuilt only when the list changed, and never while the <select> has focus: replacing
  // the options closes an open dropdown under the user (the first click after opening Settings,
  // while enumerateDevices was still answering). The blur/change handlers re-render.
  // "System default" first; a chosen device that's gone stays listed as missing.
  function fillDevices(sel, kind, list, cur) {
    var ids = list.filter(function (d) { return d.id !== 'default' && d.id !== 'communications'; });
    var sig = kind + '|' + cur + '|' + ids.map(function (d) { return d.id + ':' + d.label; }).join(',');
    if (sel.getAttribute('data-sig') !== sig && (document.activeElement !== sel || !sel.options.length)) {
      sel.setAttribute('data-sig', sig);
      sel.textContent = '';
      var add = function (v, text) { var o = document.createElement('option'); o.value = v; o.textContent = text; sel.appendChild(o); };
      add('', 'System default');
      ids.forEach(function (d, i) { add(d.id, d.label || DEV_NAMES[kind] + ' ' + (i + 1)); });
      if (cur && !ids.some(function (d) { return d.id === cur; })) add(cur, '(chosen device — not connected)');
    }
    if (document.activeElement !== sel) sel.value = cur || '';
  }
  function renderDevices(s, inCall) {
    var d = state.devices || { mic: [], cam: [], spk: [], labeled: false }, st = devState();
    fillDevices(s.querySelector('[data-wp="devmic"]'), 'mic', d.mic, st.dev.mic);
    fillDevices(s.querySelector('[data-wp="devcam"]'), 'cam', d.cam, st.dev.cam);
    fillDevices(s.querySelector('[data-wp="devspk"]'), 'spk', d.spk, st.dev.spk);
    s.querySelector('[data-wp="spksec"]').style.display = st.canSink ? '' : 'none';
    var note = function (name, text) { var el = s.querySelector('[data-wp="' + name + '"]'); el.textContent = text; el.style.display = text ? '' : 'none'; };
    note('micnote', st.miss && st.miss.mic ? 'Chosen microphone not found — using the system default.' : '');
    note('camnote', st.miss && st.miss.cam ? 'Chosen camera not found — using the system default.' : '');
    note('spknote', st.miss && st.miss.spk ? 'Chosen speaker not available — using the system default.' : '');
    note('devnote', d.labeled ? '' : 'Device names appear once the microphone is allowed (Test mic, or join the call).');
    ['ns', 'ec', 'agc'].forEach(function (k) { s.querySelector('[data-wp="proc' + k + '"]').checked = !!st.proc[k]; });
    var mt = s.querySelector('[data-wp="mictest"]');
    mt.style.display = inCall ? 'none' : '';
    mt.textContent = state.micTest ? 'Stop test' : 'Test mic';
    mt.classList.toggle('wp-cb--on', !!state.micTest);
  }
  // Rows keyed by person, updated in place (this runs ~1/s in a call; a rebuild would make a
  // slider jump while it's dragged).
  function renderPeople(s, inCall) {
    var box = s.querySelector('[data-wp="people"]'), snap = state.callSnap, seen = dict();
    s.querySelector('[data-wp="peoplesec"]').style.display = inCall ? '' : 'none';
    if (inCall && snap) {
      for (var id in snap.peers) {
        if (!own(snap.peers, id)) continue;
        var pr = snap.peers[id], user = pr.user || id;
        if (seen[user]) continue;
        seen[user] = true;
        var row = box.querySelector('[data-user="' + (window.CSS && CSS.escape ? CSS.escape(user) : user) + '"]');
        if (!row) {
          row = document.createElement('div'); row.className = 'wp-person'; row.setAttribute('data-user', user);
          var nm = document.createElement('span'); nm.className = 'wp-person-name';
          var sl = document.createElement('input'); sl.type = 'range'; sl.min = '0'; sl.max = '200'; sl.step = '5';
          sl.setAttribute('aria-label', 'Volume');
          var pc = document.createElement('span'); pc.className = 'wp-person-pct';
          var mb = document.createElement('button'); mb.type = 'button'; mb.className = 'wp-cb wp-person-mute';
          var pk = document.createElement('select'); pk.className = 'wp-set-sel wp-person-pick'; pk.setAttribute('aria-label', 'Camera');
          [['', 'Auto'], ['pin', 'Pin'], ['hide', 'Hide']].forEach(function (o) {
            var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; pk.appendChild(op);
          });
          pk.title = 'Camera: Auto = rotates in when they talk; Pin = always shown; Hide = never shown (voice still plays)';
          row.appendChild(nm); row.appendChild(sl); row.appendChild(pc); row.appendChild(mb); row.appendChild(pk);
          box.appendChild(row);
        }
        row.querySelector('.wp-person-name').textContent = pr.name || user;
        var slider = row.querySelector('input'), v = String(Math.round((pr.vol === undefined ? 1 : pr.vol) * 100));
        if (document.activeElement !== slider && slider.value !== v) slider.value = v;
        var shown = (document.activeElement === slider ? slider.value : v) + '%';
        slider.title = 'Volume ' + shown + ' (only for you; past 100% boosts their voice)';
        var pcEl = row.querySelector('.wp-person-pct');
        if (pcEl && pcEl.textContent !== shown) pcEl.textContent = shown;
        var pks = row.querySelector('.wp-person-pick'), pv = camPicks()[user] || '';
        if (document.activeElement !== pks && pks.value !== pv) pks.value = pv;
        var mute = row.querySelector('.wp-person-mute');
        mute.textContent = pr.localMute ? '🔇' : '🔈';
        mute.title = pr.localMute ? 'Unmute (only for you)' : 'Mute (only for you)';
        mute.setAttribute('aria-pressed', pr.localMute ? 'true' : 'false');
      }
    }
    [].slice.call(box.children).forEach(function (r) { if (!seen[r.getAttribute('data-user')]) r.remove(); });
  }
  function startMicTest() {
    var C = window.__wpCall;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    var c = C && C.micConstraints ? C.micConstraints() : true;
    navigator.mediaDevices.getUserMedia({ audio: c }).then(null, function () {
      return navigator.mediaDevices.getUserMedia({ audio: true });           // chosen mic gone: default
    }).then(function (st) {
      stopMicTest();
      state.micTest = st;
      refreshDevices();                                                      // names appear now
      renderSettings();
    }, function () { callNotify('Couldn\'t open the microphone for a test (permission?).'); });
  }
  // Released on stop, when settings close, on join (never hold the mic twice) and on group leave.
  function stopMicTest() {
    if (!state.micTest) return;
    state.micTest.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
    state.micTest = null;
    if (meter && !(state.callSnap && state.callSnap.inCall)) stopMicMeter();
  }

  // The dock's buttons for this snapshot. Every toggle gets a real boolean:
  // classList.toggle(name, undefined) FLIPS the class instead of setting it.
  function renderDock(snap) {
    var d = state.dock, p = state.panel;
    if (!d) return;
    var view = callButtonView(snap), inCall = !!(snap && snap.inCall);
    var btn = callEl(p, 'callbtn');
    btn.hidden = view.state === 'hidden' || inCall;
    btn.dataset.state = view.state;
    btn.textContent = (view.state === 'full' ? '' : '📞 ') + view.text;
    btn.title = view.state === 'idle' ? 'Start a call — voice or video' : view.state === 'live' ? view.title + ' — voice or video' : view.title;
    btn.setAttribute('aria-label', btn.title || 'Call');
    btn.disabled = !!view.disabled;
    callEl(p, 'dkcall').hidden = !inCall;
    // the call segment (and its separator) only exist once call.js is there
    var noCall = view.state === 'hidden' && !inCall;
    callEl(p, 'callseg').hidden = noCall;
    callEl(p, 'sepcall').hidden = noCall;
    if (inCall || view.disabled) toggleCallMenu(false);
    var menu = callEl(p, 'callmenu');
    if (!menu.hidden) {
      callEl(p, 'callbtnvoice').textContent = view.state === 'live' ? '🎙 Join with voice only' : '🎙 Voice only';
      callEl(p, 'callbtncam').textContent = view.state === 'live' ? '📹 Join with video' : '📹 Video';
    }
    var chips = callEl(p, 'callchips'), firstMore = chips.querySelector('.wp-more');
    [].slice.call(chips.children).forEach(function (c) { if (!c.classList.contains('wp-more')) c.remove(); });
    if (inCall) {
      var eff = currentLayout(), id;
      for (id in snap.peers) {
        if (!own(snap.peers, id)) continue;
        var vp = snap.peers[id];
        if (vp.remoteCam) continue;
        // voice-only people (names via textContent)
        var chip = document.createElement('span');
        chip.className = 'wp-call-chip' + (vp.level > 0.05 ? ' wp-speaking' : '') + (vp.state !== 'connected' ? ' wp-call-chip--wait' : '');
        chip.textContent = (vp.name || vp.user || 'guest') + (vp.remoteMic ? '' : ' 🔇');
        chips.insertBefore(chip, firstMore);
      }
      var mic = callEl(p, 'callmic'), cam = callEl(p, 'callcam');
      mic.textContent = snap.local.mic ? '🎙' : '🔇';
      mic.setAttribute('aria-pressed', snap.local.mic ? 'false' : 'true');
      mic.title = snap.local.mic ? 'Mute' : 'Unmute';
      cam.classList.toggle('wp-cb--on', !!snap.local.cam);
      cam.title = snap.local.cam ? 'Turn camera off' : 'Turn camera on';
      var pureOn = !!eff.pure, pb = callEl(p, 'callpure');
      pb.classList.toggle('wp-cb--on', pureOn);
      pb.setAttribute('aria-pressed', pureOn ? 'true' : 'false');
      pb.title = pureOn ? 'End pure call (for everyone)' : 'Pure call for everyone: the call fills the screen (pauses what\'s playing)';
    }
    callEl(p, 'callaudio').style.display = snap && snap.audioBlocked ? '' : 'none';
    callEl(p, 'callnote').textContent = snap && snap.pressure >= 2 ? 'Saving bandwidth for the movie' : '';
    renderDockLook();   // "Enable call audio" holds it open
    // the dock grows while you're in a call: keep it on screen (and its corner) as it does
    if (d.offsetWidth !== state.dockW) { placeDock(); placeSettings(); }
  }

  // After a reload mid-call: call.js says (once, when the room is known) whether this tab left a
  // call in this room moments ago; if so join again the same way (camera on/off).
  function maybeRejoin(snap) {
    var c = window.__wpCall;
    if (!c || !c.takeRejoin || !snap || snap.inCall) return;
    var plan = c.takeRejoin();
    if (!plan) return;
    setTimeout(function () {
      if (c.reportEvent) c.reportEvent({ ev: 'rejoin', method: plan.cam ? 'video' : 'voice' });
      joinCall(plan.cam).then(function (ok) { if (ok) callNotify('Rejoined the call after the page reloaded.'); });
    }, 0);
  }
  // Video plainly arriving (track unmuted, frames decoding) — mesh only: SFU keeps the last
  // inTier after a camera unpublishes. Telemetry for "the roster says camera off but its
  // picture is arriving" (one candidate for 2026-10-05 22:25, no cameras on screen).
  function videoArriving(pr, mode) { return mode === 'mesh' && !!(pr && pr.flowing && pr.inTier && pr.inTier.fps > 0); }
  // ---- camera watchdog: a tile that should be showing a live picture, but isn't ----
  // Every POLL_MS in a call: each remote tile with a live camera is checked on screen (attached,
  // visible, inside the window, playing, frames advancing). Two bad checks in a row heal it
  // (re-render, re-place its window, re-attach the stream) and report what was wrong, so the
  // cause shows up in telemetry instead of as "toggle your camera".
  function checkTiles() {
    // fresh: the cached snapshot only refreshes on an emit, and inbound stats (inTier) don't emit
    var C = window.__wpCall, snap = C && C.snapshot && state.callSnap ? C.snapshot() : state.callSnap;
    if (!snap || !snap.inCall || document.hidden) { state.tileBad = {}; return; }
    state.tileBad = state.tileBad || {};
    var stale = syncPip();
    if (stale.length) {
      for (var si = 0; si < stale.length; si++) reportTileHeal(stale[si], ['pip-stale'], Date.now());
      relayout();
    }
    var lay = currentLayout(), heal = [], seen = {}, nowMs = Date.now(), floatMode = lay.videoMode === 'float' || lay.pure;
    renderStageNote();
    for (var id in snap.peers) {
      if (!own(snap.peers, id)) continue;
      var pr = snap.peers[id];
      if (!pr.remoteCam && videoArriving(pr, snap.mode)) reportTileHeal(id, ['roster-cam'], nowMs);
      if (!pr.hasVideo || pr.state !== 'connected' || !(pr.inTier && pr.inTier.fps > 0)) continue;
      var t = state.callTiles && state.callTiles[id];
      if (!t) continue;                       // outside this viewer's rotation: by choice
      if (t.pip) continue;
      // in the sidebar a tile with no box on screen is tucked away on purpose (column closed);
      // a floating window is never hidden except for picture-in-picture
      if (!floatMode && !(t.el.isConnected && t.el.getClientRects().length)) continue;
      seen[id] = true;
      var v = t.video, r = t.el.getBoundingClientRect(), bx = state.boxes && state.boxes[id];
      var frames = t.frames, prev = state.tileBad[id] || { frames: null, n: 0 };
      var flags = tileTrouble({ connected: t.el.isConnected, hidden: !!(bx && bx.el.classList.contains('wp-box--hidden')) || !t.el.getClientRects().length,
                                w: r.width, h: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom,
                                vw: window.innerWidth, vh: window.innerHeight,
                                srcOk: v.srcObject === pr.stream, paused: v.paused, frames: frames, lastFrames: prev.frames });
      var n = flags.length ? prev.n + 1 : 0;
      state.tileBad[id] = { frames: frames, n: n };
      if (n >= 2) { heal.push(id); reportTileHeal(id, flags, nowMs); state.tileBad[id].n = 0; }
      if (!t.rvfc) armFrames(t);              // it counted a frame since the last check: next one
    }
    for (var k in state.tileBad) if (state.tileBad.hasOwnProperty(k) && !seen[k]) delete state.tileBad[k];
    if (!heal.length) return;
    relayout();
    for (var j = 0; j < heal.length; j++) {
      var ht = state.callTiles[heal[j]], hb = state.boxes && state.boxes[heal[j]];
      if (!ht) continue;
      if (hb) hb.place();
      reattach(ht.video);
      armFrames(ht);
    }
  }
  // The browser's own picture-in-picture element is the truth; t.pip only mirrors it from the
  // enter/leave events. A missed leave left t.pip stuck true: the tile's window stayed hidden
  // and never re-homed while its "size" read as full screen (top tier still sent) — "no cameras
  // on screen" with healthy stats until the other person toggled their camera (2026-10-05 22:25,
  // right after a pop-out). Returns the keys that were wrong.
  function syncPip() {
    var real = document.pictureInPictureElement || null, fixed = [];
    for (var k in state.callTiles) {
      if (!state.callTiles.hasOwnProperty(k)) continue;
      var t = state.callTiles[k], is = !!real && t.video === real;
      if (!!t.pip !== is) { t.pip = is; fixed.push(k); }
    }
    return fixed;
  }
  function reportTileHeal(id, flags, nowMs) {
    state.tileHealAt = state.tileHealAt || {};
    var key = id + ':' + flags.join(',');
    if (state.tileHealAt[key] && nowMs - state.tileHealAt[key] < 60000) return;
    state.tileHealAt[key] = nowMs;
    var C = window.__wpCall;
    if (C && C.reportEvent) {
      var vis = document.fullscreenElement ? ' fs=' + (document.fullscreenElement.tagName || '?').toLowerCase() : '';
      C.reportEvent({ ev: 'tile-heal', detail: flags.join(',') + vis + ' view=' + layoutPrefs().view + '/' + currentLayout().videoMode });
    }
  }
  function renderCall(snap) {
    state.callSnap = snap;
    notePureSwitch(snap);
    maybeRejoin(snap);
    var p = state.panel;
    if (!p) return;
    applyLayout();                 // moves the call area first, so everything below renders in place
    renderDock(snap);
    p.classList.toggle('wp-in-call', !!(snap && snap.inCall));
    state.callTiles = state.callTiles || {};
    state.boxes = state.boxes || {};
    var grid = callEl(p, 'callgrid'), area = callEl(p, 'call'), id;
    if (!snap || !snap.inCall) {
      dropAllTiles();
      state.camRot = null; state.camSpot = null; state.camExtra = []; state.camMoreOpen = false;
      renderMoreChips(snap);
      area.classList.remove('wp-has-video');
      stopMicMeter();
      return;
    }
    var eff = currentLayout(), prefs = layoutPrefs(), floatMode = eff.videoMode === 'float';
    var now = Date.now();
    var pipFixed = syncPip();
    for (var pf = 0; pf < pipFixed.length; pf++) reportTileHeal(pipFixed[pf], ['pip-stale'], now);
    // tiles: the people in this viewer's rotation (see rotateCams; a paused or still-connecting
    // camera shows a note), then you. In Speaker view the large one comes first.
    var cams = [];
    for (id in snap.peers) {
      if (!own(snap.peers, id) || !snap.peers[id].remoteCam) continue;
      var cp = snap.peers[id];
      cams.push({ id: id, user: cp.user || cp.name || id, speaking: cp.level > 0.05 });
    }
    var speaker = prefs.view === 'speaker';
    var wasExtra = state.camExtra || [];
    var rot = rotateCams(cams, { max: prefs.camMax, pick: prefs.pick, spot: state.camSpot, speaker: speaker }, state.camRot, now);
    state.camRot = rot.st;
    state.camExtra = rot.extra;
    var order = rot.shown.slice();
    if (rot.large) { order.splice(order.indexOf(rot.large), 1); order.unshift(rot.large); }
    var mine = !!(snap.local.cam && snap.local.stream && prefs.self);
    for (id in state.callTiles) {
      if (state.callTiles.hasOwnProperty(id) && (id === SELF ? !mine : order.indexOf(id) === -1)) dropTile(id);
    }
    for (var i = 0; i < order.length; i++) {
      var pr = snap.peers[order[i]], t = state.callTiles[order[i]];
      if (!t) { t = state.callTiles[order[i]] = makeTile(order[i], false); t.shownAt = wasExtra.indexOf(order[i]) !== -1 ? now : 0; }
      t.user = pr.user || pr.name || null;
      setText(t.label, pr.name || pr.user || 'guest');
      attachStream(t.video, pr.stream);
      // a camera that just rotated IN (it wasn't being sent) takes a moment to start again: no alarm
      var showing = pr.hasVideo;
      setText(t.note, pr.state !== 'connected' ? 'Connecting…'
        : (showing || now - t.shownAt < 4000 ? '' : 'Camera paused to protect the movie'));
      var who = t.user || order[i], pinned = prefs.pick[who] === 'pin';
      t.pin.setAttribute('aria-pressed', pinned ? 'true' : 'false');
      setTitle(t.pin, pinned ? 'Unpin' : 'Pin (always show this camera)');
      t.spot.hidden = !speaker;
      var spotOn = !!state.camSpot && state.camSpot === who;
      setText(t.spot, spotOn ? '⤡' : '⤢');
      setTitle(t.spot, spotOn ? 'Back to whoever is talking' : 'Keep this camera large');
      t.el.classList.toggle('wp-tile--large', order[i] === rot.large);
      t.el.classList.toggle('wp-tile--quiet', !showing);
      t.el.classList.toggle('wp-speaking', pr.level > 0.05);
      t.shot.hidden = !(snap.photos && snap.photos.allOn && showing);
      t.shot.disabled = !!pr.shooting;
    }
    if (mine) {
      var st = state.callTiles[SELF];
      if (!st) st = state.callTiles[SELF] = makeTile(SELF, true);
      setText(st.label, 'You');
      attachStream(st.video, snap.local.stream);
      order.push(SELF);
    }
    if (state.callTiles[SELF]) state.callTiles[SELF].el.classList.remove('wp-tile--large');
    // homes: Speaker view = one grid (the column, or one window when Floating); Everyone = a
    // window each (Floating) or a section each in the column (Sidebar)
    var n = 0, spk = speaker && order.length > 0, pure = eff.pure;
    if (!(spk && floatMode) || pure) dropBox(SPK);
    if (pure) {
      // the stage: every camera in it (rects from stageRects), you as a corner inset
      var stg = ensureStage(), vis = [];
      for (i = 0; i < order.length; i++) {
        var pk = order[i], pt = state.callTiles[pk];
        dropBox(pk);
        pt.el.classList.toggle('wp-tile--pip', !!pt.pip);
        if (pk !== SELF && !pt.pip) vis.push(pk);
      }
      var rects = stageRects(vis.length, stg.clientWidth, stg.clientHeight, speaker && vis.length > 1);
      for (i = 0; i < vis.length; i++) {
        var vt = state.callTiles[vis[i]], rc = rects[i];
        homeTile(vt, stg);                    // positioned absolutely: DOM order doesn't matter
        vt.el.classList.add('wp-tile--staged');
        if (rc) { vt.el.style.left = rc.left + 'px'; vt.el.style.top = rc.top + 'px'; vt.el.style.width = rc.width + 'px'; vt.el.style.height = rc.height + 'px'; }
      }
      if (state.callTiles[SELF]) { homeTile(state.callTiles[SELF], stg); unstage(state.callTiles[SELF]); }
      renderStagePeople(snap, cams.length === 0);
      renderStageNote();
      spk = false;
      order = [];                            // nothing for the column or the windows
    } else {
      for (var uk in state.callTiles) if (state.callTiles.hasOwnProperty(uk)) unstage(state.callTiles[uk]);
      renderStagePeople(snap, false);
    }
    if (spk) {
      var home = grid, sb = null;
      if (floatMode) {
        sb = speakerBox();
        home = sb.inner;
      }
      for (i = 0; i < order.length; i++) {
        var sk = order[i], stt = state.callTiles[sk];
        dropBox(sk);
        stt.el.classList.toggle('wp-tile--pip', !!stt.pip);
        var bef = null;
        for (var jj = i + 1; jj < order.length; jj++) {
          var nx = state.callTiles[order[jj]];
          if (nx && nx.el.parentNode === home) { bef = nx.el; break; }
        }
        homeTile(stt, home, bef);
        if (!stt.pip) n++;
      }
      home.style.gridTemplateColumns = 'repeat(' + speakerCols(n) + ', minmax(0, 1fr))';
      home.classList.add('wp-call-grid--speaker');
      if (sb && sb.fresh) { sb.fresh = false; sb.place(); }
      if (floatMode) n = 0;                  // nothing in the column
    }
    for (i = 0; i < order.length && !spk; i++) {
      var key = order[i], tt = state.callTiles[key];
      if (floatMode) {
        var bx = tileBox(key, tt, i);
        bx.el.classList.toggle('wp-box--hidden', !!tt.pip);
        // the stage or the column set this while it was popped out; left on, the tile came back
        // into its window invisible until it was rebuilt (2026-10-10, pop-out across pure call)
        tt.el.classList.toggle('wp-tile--pip', !!tt.pip);
        var fresh = tt.el.parentNode !== bx.el;
        homeTile(tt, bx.el, bx.grip);
        if (fresh && !tt.pip) bx.place();
      } else {
        dropBox(key);
        tt.el.classList.toggle('wp-tile--pip', !!tt.pip);
        // keep the order (people, then you) without moving tiles that are already in place
        var before = null;
        for (var j = i + 1; j < order.length; j++) {
          var nt = state.callTiles[order[j]];
          if (nt && nt.el.parentNode === grid) { before = nt.el; break; }
        }
        homeTile(tt, grid, before);
        if (!tt.pip) n++;
      }
    }
    // Sidebar: each section is its 16:9 picture (you smaller, see the CSS); two across from 4
    if (!(spk && !floatMode)) {
      var lay = gridLayout(n);
      grid.style.gridTemplateColumns = lay.cols ? 'repeat(' + lay.cols + ', minmax(0, 1fr))' : '';
      grid.classList.remove('wp-call-grid--speaker');
      grid.classList.toggle('wp-call-grid--scroll', !!lay.scroll);
    } else grid.classList.remove('wp-call-grid--scroll');
    grid.style.gridTemplateRows = '';
    area.classList.toggle('wp-has-video', !floatMode && n > 0);
    renderMoreChips(snap);
    renderBadge();
    renderSettings();
    reportDisplaySize();
  }
  // "+N" in the dock: cameras outside this viewer's rotation. Clicking it lists them as chips;
  // one click on a name pins it (a hidden person's chip shows them again instead).
  function renderMoreChips(snap) {
    var chips = callEl(state.panel, 'callchips'), extra = (snap && snap.inCall && state.camExtra) || [];
    if (!chips) return;
    if (!extra.length) state.camMoreOpen = false;
    // updated in place (never rebuilt: this runs ~1/s while anyone talks and would eat clicks)
    var want = [], picks = camPicks(), i;
    if (extra.length) want.push({ key: '+', text: '+' + extra.length + ' 📹', title: extra.length + ' more camera' + (extra.length === 1 ? '' : 's') + ' — pick who you see' });
    if (state.camMoreOpen) extra.forEach(function (id) {
      var pr = snap.peers[id];
      if (!pr) return;
      var who = pr.user || pr.name || id, hidden = picks[who] === 'hide';
      want.push({ key: 'u:' + who, who: who, hidden: hidden, speaking: pr.level > 0.05,
                  text: (hidden ? '👁 ' : '📌 ') + (pr.name || who),
                  title: hidden ? 'Show this camera again' : 'Pin — always show this camera' });
    });
    var have = {}, els = chips.querySelectorAll('.wp-more');
    for (i = 0; i < els.length; i++) have[els[i].getAttribute('data-key')] = els[i];
    var keep = {};
    want.forEach(function (w) {
      var b = have[w.key];
      if (!b) {
        b = document.createElement('button');
        b.type = 'button'; b.setAttribute('data-key', w.key);
        b.setAttribute('data-wp', w.key === '+' ? 'camsmore' : 'campick');
        b.addEventListener('click', function () {
          if (w.key === '+') { state.camMoreOpen = !state.camMoreOpen; relayout(); return; }
          state.camMoreOpen = false;                      // one pick closes the list
          setCamPick(b._who, b._hidden ? '' : 'pin');
        });
      }
      b._who = w.who; b._hidden = w.hidden;
      b.className = 'wp-call-chip wp-more' + (w.key === '+' ? ' wp-more-n' : '') + (w.speaking ? ' wp-speaking' : '');
      if (b.textContent !== w.text) b.textContent = w.text;
      b.title = w.title;
      if (w.key === '+') b.setAttribute('aria-expanded', state.camMoreOpen ? 'true' : 'false');
      if (b.parentNode !== chips) chips.appendChild(b);
      keep[w.key] = true;
    });
    for (var k in have) if (!keep[k]) have[k].remove();
  }
  // Tell call.js how big the other people's pictures really are on screen, so they send no more
  // than that (see tierForDisplay): the tallest visible remote picture in device pixels, any
  // picture-in-picture window counts as full size, hidden video as nothing.
  // Per person when call.js supports it: a camera outside this viewer's rotation (no tile) isn't
  // sent at all; a tile tucked away (PiP / hidden) keeps the smallest live tier (1 px).
  function reportDisplaySize() {
    var C = window.__wpCall, snap = state.callSnap;
    if (!C || !C.setDisplayHeight || !snap || !snap.inCall) return;
    var max = 0, dpr = window.devicePixelRatio || 1;
    if (C.setDisplayHeights) {
      var per = {};
      for (var pk in state.callTiles) {
        if (!state.callTiles.hasOwnProperty(pk) || pk === SELF) continue;
        var pt = state.callTiles[pk];
        per[pk] = pt.pip ? Infinity : (!pt.el.isConnected || !pt.el.getClientRects().length) ? 1
          : Math.max(1, pt.el.getBoundingClientRect().height * dpr);
      }
      C.setDisplayHeights(per);
      return;
    }
    for (var k in state.callTiles) {
      if (!state.callTiles.hasOwnProperty(k) || k === SELF) continue;
      var t = state.callTiles[k];
      if (t.pip) { max = Infinity; break; }
      if (!t.el.isConnected || !t.el.getClientRects().length) continue;   // hidden (display:none)
      max = Math.max(max, t.el.getBoundingClientRect().height * dpr);
    }
    C.setDisplayHeight(max);
  }

  // ---- call.js bridge (voice/video; own lifecycle in call.js) ----
  // call.js owns every RTC object; the chat socket is only its signaling pipe to the server.
  // Frames that arrive before call.js has loaded wait here (bounded), then flush in order.
  var CALL_FRAMES = { 'call-state': 1, 'call-ok': 1, 'call-full': 1, 'call-error': 1, 'rtc': 1,
                      'call-photo-req': 1, 'call-photo-part': 1, 'call-photo-end': 1, 'call-photo-no': 1 };
  var callQueue = [], callAttached = false;
  function callSend(obj) {
    if (state.ws && state.ws.readyState === 1) { state.ws.send(JSON.stringify(obj)); return true; }
    return false;
  }
  function callBridge() {
    var C = window.__wpCall;
    if (!C) return null;
    if (!callAttached) {
      C.attach(callSend); callAttached = true; C.on(renderCall);
      if (C.onPhoto) C.onPhoto(onPhotoEvent);
      // call telemetry: the stats reports carry the layout this viewer is using (the overlay
      // owns those settings; call.js only relays them)
      if (C.setContext) C.setContext(function () {
        var e = currentLayout(), p = layoutPrefs();
        var shown = 0;
        for (var tk in state.callTiles) {
          if (!state.callTiles.hasOwnProperty(tk) || tk === SELF) continue;
          var te = state.callTiles[tk].el;
          if (te.isConnected && te.getClientRects().length) shown++;
        }
        return { chat: e.chat ? e.chatMode : 'off', video: e.pure ? 'pure' : e.videoMode, self: !!p.self, view: p.view, camMax: p.camMax,
                 tiles: shown };
      });
    }
    while (callQueue.length) C.onFrame(callQueue.shift());
    return C;
  }
  function toCall(m) {
    var C = callBridge();
    if (C) { C.onFrame(m); return; }
    callQueue.push(m);
    if (callQueue.length > 16) callQueue.shift();
  }
  // A deliberate SyncPlay leave or group switch ends the call (a reconnect does not — call.js
  // keeps the call across a new `joined` for the same room).
  function callLeave(why) {
    var C = callBridge();
    if (C) C.leave(why);
  }
  // A Leave click, described for the call telemetry: a real mouse (trusted, detail > 0, where),
  // or a script/keyboard (detail 0) -- then the stack names who clicked it.
  function leaveWhy(e) {
    var d = state.dock, look = d ? (d.classList.contains('wp-dock--gone') ? 'gone' : 'shown') : '-';
    var st = '';
    try {
      st = String(new Error().stack || '').split('\n').slice(2, 6).map(function (l) {
        return l.replace(/^\s*at\s*/, '').replace(/https?:\/\/[^\s)]*\//g, '').replace(/\?[^:\s)]*/g, '');
      }).join(' < ');
    } catch (x) {}
    return 'button t=' + (e && e.isTrusted ? 1 : 0) + ' d=' + (e ? e.detail : '-') + ' xy=' + (e ? Math.round(e.clientX) + ',' + Math.round(e.clientY) : '-') +
      ' dock=' + look + ' shown=' + (state.dockShownAt ? Date.now() - state.dockShownAt : '-') + ' | ' + st;
  }

  // ---- WS lifecycle ----
  // The page's Jellyfin access token. The server asks Jellyfin whose it is, and THAT account is
  // who this socket is, whatever `user` says (review 2026-10-10: any name could be typed there).
  function accessToken() {
    if (room()) { try { return String(room().token() || ''); } catch (e) { return ''; } }
    try {
      var a = api(), t = a && typeof a.accessToken === 'function' ? a.accessToken() : null;
      if (t) return String(t);
    } catch (e) {}
    try {
      var creds = JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}');
      var srv = (creds.Servers || [])[0] || {};
      return srv.AccessToken ? String(srv.AccessToken) : '';
    } catch (e2) { return ''; }
  }
  // The server's refusal of a hello: it couldn't confirm who this is.
  var AUTH_TEXT = {
    'not-invited': 'This room is invite-only.',
    'room-deleted': 'This room was deleted.',
    auth: 'Couldn\'t confirm your Jellyfin sign-in. Reload the page (sign in again if it keeps happening).',
    'auth-unavailable': 'Can\'t reach Jellyfin to confirm your sign-in. Retrying…'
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
    (m.history || []).forEach(function (hm) { addMessage(hm, true); });
    state.unread = 0; renderBadge();
    clearNewbar(state.panel);
    if (typeof m.emoteRev === 'number' && m.emoteRev !== state.emoteRev) loadEmotes();
    toCall({ type: 'joined', room: m.room, call: m.call });
    clearStickers();
    (m.stickers || []).forEach(function (x) { x.replayed = true; addSticker(x); });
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
    joined: onJoined, msg: function (m) { addMessage(m); }, react: onReact,
    present: function (m) { setPresence(m.users || []); },
    typing: function (m) { renderTyping(m.users || []); },
    emotes: function (m) { if (m.rev !== state.emoteRev) loadEmotes(); },
    profile: function (m) { applyProfile(m, true); },
    sticker: function (m) { addSticker(m); }, unsticker: function (m) { removeSticker(m.id, true); },
    'sticker-no': function (m) { onStickerNo(m); },
    suboffset: function (m) { onSubOffset(m); },
    'room-deleted': function () { state.authFail = 'room-deleted'; }
  };

  function connect() {
    if (state.ws || !state.groupId) return;
    setStatus(connStatus('connecting…'));
    // (a party room page hands over a channel on its own socket: one socket per tab)
    var ws = host().socket ? host().socket() : new WebSocket(WS_URL);
    state.ws = ws;
    ws.onopen = function () {
      if (!state.authFail) state.backoff = 1000;
      ws.send(JSON.stringify({ type: 'hello', groupId: state.groupId, user: state.user || 'guest',
                               nick: state.nick || '', color: state.color || '', token: accessToken() }));
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'error' && AUTH_TEXT[m.reason]) { onAuthError(m); return; }
      var t = String(m.type);                       // (own keys only: a 'constructor' frame is nothing)
      var h = own(CALL_FRAMES, t) ? toCall : own(FRAMES, t) ? FRAMES[t] : null;
      if (h) h(m);
    };
    ws.onclose = function () {
      state.ws = null; setStatus(connStatus('reconnecting…'));
      state.typingActive = false;
      if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
      renderTyping([]);
      // (invite-only, or deleted: retrying won't change it -- and a retry would re-make a deleted room)
      if (state.groupId && state.authFail !== 'not-invited' && state.authFail !== 'room-deleted') setTimeout(connect, state.backoff = Math.min(state.backoff * 2, 15000));
    };
    ws.onerror = function () { try { ws.close(); } catch (x) {} };
  }

  function disconnect() {
    clearStickers();
    state.typingActive = false;
    if (state.typingTimer) { clearTimeout(state.typingTimer); state.typingTimer = null; }
    renderTyping([]);              // onclose is unhooked below: "X is typing" would ride into the next room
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
  var SUB_FINE_S = 5, SUB_NUDGE_S = 0.1, SUB_SEND_MS = 250, SUB_QUIET_MS = 2000, SUB_NOTE_MS = 1500;
  var sub = { held: false, localAt: 0, anchor: 0, sendT: null, noteT: {} };
  function subSlider() {
    var s = document.querySelector('.subtitleSyncSlider');
    return s && typeof s.updateOffset === 'function' ? s : null;
  }
  function nowItemKey() {
    var it = null;
    try { var pm = window.__jfPM; if (pm) it = pm.currentItem(pm.getCurrentPlayer()); } catch (e) {}
    if (!it) it = hostNowItem();
    return subItemKey(it && it.Id);
  }
  function addSubFine(s) {
    var box = s.closest && s.closest('.subtitleSyncContainer');
    if (!box || box.querySelector('.wp-subfine')) return;
    box.classList.add('wp-subfine-on');
    var row = document.createElement('div');
    row.className = 'wp-subfine';
    row.innerHTML = '<button type="button" class="wp-subfine-b" data-d="-1" title="0.1 s less">−0.1</button>' +
      '<input type="range" class="wp-subfine-r" min="' + -SUB_FINE_S + '" max="' + SUB_FINE_S + '" step="' + SUB_STEP + '" value="0"' +
      ' aria-label="Fine subtitle offset, ±' + SUB_FINE_S + ' s" title="Fine: ±' + SUB_FINE_S + ' s">' +
      '<button type="button" class="wp-subfine-b" data-d="1" title="0.1 s more">+0.1</button>';
    box.appendChild(row);
    var fine = row.querySelector('.wp-subfine-r');
    var grab = function () { sub.anchor = (subRound(s.value) || 0) - (+fine.value || 0); };   // whatever set it last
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
      var d = +b.getAttribute('data-d') * SUB_NUDGE_S, v = subRound((subRound(s.value) || 0) + d);
      if (v === null) return;
      s.updateOffset(v);
      fine.value = String(Math.max(-SUB_FINE_S, Math.min(SUB_FINE_S, (+fine.value || 0) + d)));
      subLocal(v);
    });
    // keys typed here are the tuner's, not the player's shortcuts (jellyfin-web's text field does the same)
    row.addEventListener('keydown', function (e) { e.stopPropagation(); });
  }
  // jellyfin-web's own slider and text field: read the value once its handler has run (capture runs first)
  function subJfChanged(e) {
    var t = e.target;
    if (!t || !t.closest || !t.closest('.subtitleSyncContainer') || t.closest('.wp-subfine')) return;
    if (e.type === 'keydown' && !(e.key === 'Enter' && t.classList.contains('subtitleSyncTextField'))) return;
    if (e.type === 'change' && !t.classList.contains('subtitleSyncSlider')) return;
    setTimeout(function () {
      var s = subSlider(), v = s && subRound(s.value);
      if (v === null || !s) return;
      var fine = document.querySelector('.wp-subfine-r');
      if (fine) fine.value = '0';                    // the fine slider starts again from here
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
    sub.sendT = setTimeout(function () { sendControl({ type: 'suboffset', item: item, s: v }); }, SUB_SEND_MS);
  }
  function subTuning() {
    var a = document.activeElement;
    return sub.held || Date.now() - sub.localAt < SUB_QUIET_MS ||
      !!(a && a.classList && a.classList.contains('subtitleSyncTextField'));
  }
  function subApply() {
    var s = subSlider(), item = s && nowItemKey();
    if (!item || !(item in state.subOffsets) || subTuning()) return;
    s.updateOffset(state.subOffsets[item]);        // a no-op in the player when it already holds it
  }
  function onSubOffset(m) {
    var item = subItemKey(m.item), v = subRound(m.s);
    if (!item || v === null) return;
    state.subOffsets[item] = v;                     // (our own comes back too: the server's order wins)
    subApply();
    if (!m.user || m.user === state.user || !state.panel) return;
    var who = m.nick || m.user;
    clearTimeout(sub.noteT[m.user]);                // one line once they stop dragging, not one per step
    sub.noteT[m.user] = setTimeout(function () {
      if (state.subOffsets[item] === v) addSystemLine(state.panel, '💬 ' + who + ' set the subtitle offset to ' + subOffsetText(v));
    }, SUB_NOTE_MS);
  }

  // ---- main poll loop ----
  function tick() {
    if (room()) { roomTick(); return; }
    hookSyncPlay();     // even in a hidden tab: a hook that comes late can't vouch for this page
    checkHostTheme();
    widenSubtitleOffset();
    subApply();
    // A hidden tab (another tab in front) checks for a party every 4th tick (16 s) instead of
    // every 4 s — unless it's in a call. Chat itself arrives over the socket either way.
    if (document.hidden && !(state.callSnap && state.callSnap.inCall)) {
      state.hiddenTicks = (state.hiddenTicks || 0) + 1;
      if (state.hiddenTicks % 4 !== 1) return;
    } else state.hiddenTicks = 0;
    ensureDashLive();   // no-op off the dashboard route or once loaded
    currentUser().then(function (name) {
      state.user = name;
      var inCall = !!(state.callSnap && state.callSnap.inCall), page = pageGroup();
      // This page is in no group and not in a call: the answer is "none" whatever SyncPlay/List
      // says, so don't ask (every 4 s, on every page of every open tab).
      var listed = page === null && !inCall && !state.rj ? Promise.resolve([]) : fetchGroups();
      return listed.then(function (groups) {
        if (groups === null) return;           // the poll failed: change nothing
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
          callBridge();      // subscribes the call UI once call.js has loaded
          refreshNowPlaying();
          if (gid !== state.groupId) {
            if (state.groupId) callLeave('group switch');
            disconnect();
            state.groupId = gid;
            connect();
          }
          hookVideo();   // after groupId is set: it bails without one, and on the first tick
                         // that left the video unhooked until the next poll 4s later
        } else {
          removeButton();
          if (state.open) toggle();
          if (state.groupId) callLeave('no group');
          disconnect();
        }
      });
    }).catch(function () {});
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
    if (!row) { if (b) b.remove(); return; }
    if (!(id in wtItems)) {
      wtItems[id] = null;                       // asked once; a failed lookup shows no button
      var a = api();
      try {
        a.getItem(a.getCurrentUserId(), id).then(function (it) { wtItems[id] = it; renderWatchTogether(); }, function () {});
      } catch (e) {}
    }
    if (!watchTogetherFor(wtItems[id])) { if (b) b.remove(); return; }
    if (b && b.parentNode !== row) { b.remove(); b = null; }
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      b.className = 'button-flat detailButton emby-button wp-wt-btn';
      b.title = 'Watch this together in a party room';
      b.setAttribute('aria-label', 'Watch together');
      b.innerHTML = '<div class="detailButton-content"><span class="material-icons detailButton-icon" aria-hidden="true">groups</span>' +
        '<span class="wp-wt-lbl">Watch together</span></div>';
      b.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        location.href = BASE + '/room?item=' + encodeURIComponent(b.getAttribute('data-id'));
      });
      var play = row.querySelector('.btnPlay');
      row.insertBefore(b, play && play.nextSibling ? play.nextSibling : null);
    }
    b.setAttribute('data-id', id);
    // icon only, like its neighbours, where the label won't fit
    var key = row.clientWidth + '|' + row.children.length;
    if (b.getAttribute('data-fit') !== key) {
      b.setAttribute('data-fit', key);
      b.classList.remove('wp-wt-compact');
      var right = row.getBoundingClientRect().right;
      for (var i = 0; i < row.children.length; i++) {
        var r = row.children[i].getBoundingClientRect();
        if (r.width > 0 && r.right > right + 1) { b.classList.add('wp-wt-compact'); break; }
      }
    }
  }

  // Room mode: the room page's group is the party, always. (hookVideo stays off: room.js narrates.)
  function roomTick() {
    var r = room();
    currentUser().then(function (name) {
      state.user = name;
      buildPanel();
      ensureButton();
      callBridge();
      refreshNowPlaying();
      if (state.groupId !== r.group()) {
        if (state.groupId) callLeave('group switch');
        disconnect();
        state.groupId = r.group();
        connect();
      }
    }).catch(function () {});
  }

  // The server resolves 7TV sets now; the client just consumes the merged map. Config and
  // emotes are independent fetches so a slow/failed one can't hold up the other.
  function loadEmotes() {
    if (typeof fetch !== 'function') return;
    fetch(BASE + '/config.json').then(function (r) { return r.json(); }).then(function (cfg) {
      if (cfg) noteBuild(cfg.build);
      if (cfg) { state.roomsOn = !!cfg.jellyfinPublicUrl; renderWatchTogether(); }
      if (cfg && cfg.instanceName) {
        state.instanceName = cfg.instanceName;
        var t = state.panel && state.panel.querySelector('.wp-title');
        if (t) t.textContent = cfg.instanceName;
      }
    }).catch(function () {});
    // Serialize emote fetches: overlapping requests (e.g. a reconnect's `joined` rev check
    // racing an `emotes` WS frame at nearly the same moment) can resolve out of order and
    // apply the OLDER response last, regressing state.emoteMap/emoteRev and misreporting a
    // real addition as "removed". A call that lands while one is already in flight just flags
    // emotePending and returns — no second concurrent fetch — and the settle handler below
    // re-runs loadEmotes() once (after clearing the in-flight flag) so the coalesced update
    // isn't lost.
    if (state.emoteFetching) { state.emotePending = true; return; }
    state.emoteFetching = true;
    fetch(BASE + '/emotes.json').then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    }).then(function (d) {
      var next = (d && d.emotes) || {};
      state.emoteRev = (d && d.rev) || 0;
      // Silent on first load — otherwise every viewer is told "1500 emotes added". This also
      // covers the empty -> full transition after a cold start or a 7TV outage: as long as
      // state.emoteMap was empty, that's indistinguishable from a genuine first load, so it
      // stays silent too (the || {} guards state.emoteMap before its first assignment below).
      if (state.emoteMapLoaded && state.panel && Object.keys(state.emoteMap || {}).length) {
        var lines = emoteChangeLines(state.emoteMap, next, 6);
        if (lines.length) {
          lines.forEach(function (t) { addSystemLine(state.panel, t); });
          // addSystemLine deliberately doesn't touch the badge (only addMessage does), so
          // opt in here — once per change event, not once per line.
          if (!state.open) { state.unread++; renderBadge(); }
        }
      }
      state.emoteMap = next;
      state.emoteMapLoaded = true;
    }).catch(function () {}).then(function () {
      // keep whatever map we already have on failure; clear the guard BEFORE the re-entrant
      // call below, or it immediately bounces off its own just-set flag and the update is lost
      state.emoteFetching = false;
      if (state.emotePending) { state.emotePending = false; loadEmotes(); }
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
    '<div class="backgroundContainer"></div>' +   // the page colour, whatever page is showing
    '<div class="selectionCommandsPanel"></div>' +
    '<button class="button-link" type="button">x</button>' +
    '<button class="raised button-submit emby-button" type="button">x</button>' +
    '<a class="navMenuOption navMenuOption-selected">x</a>' +
    '<div class="itemProgressBar"><div class="itemProgressBarForeground"></div></div>' +
    '<div class="mdl-slider-container"><div class="mdl-slider-background-lower"></div></div>' +
    '<label class="emby-checkbox-label"><input type="checkbox" class="emby-checkbox" checked tabindex="-1">' +
    '<span>x</span><span class="checkboxOutline"></span></label>';
  var THEME_SAMPLE_PROPS = [
    ['.selectionCommandsPanel', 'backgroundColor'], ['.selectionCommandsPanel', 'backgroundImage'],
    ['.button-link', 'color'],
    ['.button-submit', 'backgroundColor'], ['.button-submit', 'backgroundImage'],
    ['.navMenuOption-selected', 'backgroundColor'], ['.navMenuOption-selected', 'backgroundImage'],
    ['.navMenuOption-selected', 'color'],
    ['.itemProgressBarForeground', 'backgroundColor'], ['.itemProgressBarForeground', 'backgroundImage'],
    ['.mdl-slider-background-lower', 'backgroundColor'],
    ['.checkboxOutline', 'backgroundColor'], ['.checkboxOutline', 'borderTopColor']
  ];
  var DEFAULT_BASE = [16, 16, 20];   // chat-overlay.css --wp-base-rgb
  function sampleHostTheme() {
    if (!document.body) return null;
    var host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:absolute;left:-10000px;top:0;width:300px;visibility:hidden;pointer-events:none';
    host.innerHTML = THEME_SAMPLE_HTML;   // static markup, no data
    document.body.appendChild(host);
    var accents = [], bases = [];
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
    } finally { host.parentNode.removeChild(host); }
    var cur = parseRgb('rgb(' + document.documentElement.style.getPropertyValue('--wp-base-rgb') + ')');
    return themeVars(accents, bases.filter(Boolean), DEFAULT_BASE, cur);
  }
  var themeKey = '';
  function applyHostTheme() {
    var vars;
    try { vars = sampleHostTheme(); } catch (e) { return; }
    if (!vars) return;
    var key = JSON.stringify(vars);
    if (key === themeKey) return;
    themeKey = key;
    var st = document.documentElement.style;
    Object.keys(vars).forEach(function (k) {
      if (vars[k] === undefined) return;
      if (vars[k] === null) st.removeProperty(k); else st.setProperty(k, vars[k]);
    });
  }
  // Themes arrive late and change live: the built-in theme <link> is swapped at login and on a
  // theme change, the branding <style> is rendered inside <body>, and its @import loads from a
  // CDN with no DOM change at all. So: sample now, a few times while the page settles, and again
  // whenever the page's stylesheet list changes (checked each tick — cheap, no probe markup).
  var themeSheetsSig = null, themeResample = [];
  function styleSheetsSig() {
    var out = [];
    try {
      for (var i = 0; i < document.styleSheets.length; i++) {
        var sh = document.styleSheets[i], n = sh.ownerNode;
        out.push((sh.href || '') + ':' + (sh.disabled ? 1 : 0) + ':' + (n && !sh.href ? (n.textContent || '').length : ''));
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
    (document.head || document.documentElement).appendChild(s);
  }

  // Stall telemetry rides the same injection: it hooks ANY <video> (not just SyncPlay),
  // so it lives in its own script with its own lifecycle — see stall-telemetry.js.
  function ensureTelemetry() { loadScriptOnce('__wpTelLoaded', 'stall-telemetry.js'); }

  // ABR-lite rides the same injection too: it needs the playbackManager handle that the
  // jellyfin-web chunk patch exposes (window.__jfPM) and stays inert without it — see abr-lite.js.
  function ensureAbr() { loadScriptOnce('__wpAbrLoaded', 'abr-lite.js'); }

  // Voice/video call: loaded on every page, inert until someone clicks Join — see call.js.
  function ensureCall() { loadScriptOnce('__wpCallLoaded', 'call.js'); }

  // Party copies: loaded on every page (its PlaybackInfo hook must be in place before the first
  // play), inert unless config.json says partyCopies — see local-copy.js.
  function ensureLocalCopy() { loadScriptOnce('__wpLcLoaded', 'local-copy.js'); }

  // Admin dashboard decoration (per-viewer buffer / ingest / wire / latency, from the
  // telemetry the players post). Fetched only once the SPA is on the dashboard route —
  // every other page, every non-admin viewer, never loads it. Own lifecycle in
  // dash-live.js (it mounts, polls and unmounts itself as the route changes).
  function isDashboardRoute(hash) {
    var h = (hash == null) ? String(location.hash || '') : String(hash);
    return /^#\/dashboard\/?($|[?#])/.test(h);
  }
  function ensureDashLive() {
    if (isDashboardRoute()) loadScriptOnce('__wpDashLoaded', 'dash-live.js');
  }

  // The injected loader script may run before OR after DOMContentLoaded depending on
  // injection method (plugin in-flight vs. on-disk loader). The `started` guard ensures
  // we set up exactly one poll loop regardless of how many times start() is reached.
  var started = false;
  function start() {
    if (started) return;
    started = true;
    // jellyfin-web's ApiClient opens its socket soon after it exists: hook it before that
    if (!room()) (function hookSoon(n) {
      hookSyncPlay();
      if (!state.spApi && n > 0) setTimeout(function () { hookSoon(n - 1); }, 50);
    })(200);
    // the room page posts its playback lines (who paused, what's on) into the chat
    if (room()) window.__wpChat = { systemLine: function (text) { if (state.panel) addSystemLine(state.panel, text); } };
    try { state.nick = localStorage.getItem('wp_nick') || ''; } catch (e) { state.nick = ''; }
    try { state.color = localStorage.getItem('wp_color') || ''; } catch (e) { state.color = ''; }
    state.recentEmotes = loadRecent();
    ensureStyles();
    if (!room()) {           // jellyfin-web only: its theme, its player's telemetry and bitrate, party copies (stage 2 in a room)
      checkHostTheme();
      ensureTelemetry();
      ensureAbr();
      ensureLocalCopy();
    }
    ensureCall();
    window.addEventListener('wp-call-ready', function () { callBridge(); });
    loadEmotes();
    setInterval(tick, POLL_MS);
    setInterval(checkTiles, POLL_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });   // back in front: check now
    window.addEventListener('hashchange', ensureDashLive);   // dashboard nav: don't wait a tick
    if (!room()) {
      window.addEventListener('hashchange', renderWatchTogether);
      setInterval(renderWatchTogether, 800);            // jellyfin-web renders the details page late
    }
    // the offset typed before a tick widened the slider: capture runs ahead of jellyfin-web's own Enter
    ['pointerdown', 'keydown'].forEach(function (k) {
      document.addEventListener(k, function (e) {
        if (e.target && e.target.closest && e.target.closest('.subtitleSyncContainer')) widenSubtitleOffset();
      }, true);
    });
    document.addEventListener('pointerdown', function (e) {
      if (e.target && e.target.closest && e.target.closest('.subtitleSyncContainer')) sub.held = true;
    }, true);
    ['pointerup', 'pointercancel'].forEach(function (k) {
      document.addEventListener(k, function () { sub.held = false; }, true);
    });
    document.addEventListener('change', subJfChanged, true);
    document.addEventListener('keydown', subJfChanged, true);
    // Everything floating keeps its corner through window resizes and fullscreen (which resizes
    // too): a changed view re-places it all.
    var onView = function () { state.viewSig = null; applyLayout(); reportDisplaySize(); placeFx(); placeTray(); };
    window.addEventListener('resize', onView);
    document.addEventListener('fullscreenchange', onView);
    tick();
  }
  window.addEventListener('DOMContentLoaded', start);
  if (document.readyState !== 'loading') start();
})();
