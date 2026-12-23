/* Watch Party chat overlay: the chat, the dock, stickers and the call's UI over the party room page
 * (room.js loads it once it has set window.__wpHost). */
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
  // What a tile says about its link, {text, over: it's over a picture that still shows}. p: call.js's
  // snapshot of one person; shownMs: how long the tile has been up. A camera held back on purpose is not a
  // broken one, so each has its own words. There's no telling when a link comes back: a lost one counts
  // down to the fresh connection that's then made (call.js GRACE_MS).
  function linkNote(p, shownMs) {
    var secs = function (ms) {
      return Math.max(1, Math.floor(ms / 1000)) + ' s';
    };
    if (p.state !== 'connected') {
      if (p.grace) return { text: 'They lost the connection. Waiting for them…', over: false };
      if (typeof p.badMs !== 'number') return { text: 'Connecting…', over: false };
      var left = p.retryMs - p.badMs;
      return {
        text:
          'Connection lost. Reconnecting…' + (p.badMs >= 3000 && left >= 1000 ? ' A fresh try in ' + secs(left) : ''),
        over: false
      };
    }
    if (p.held && !p.hasVideo) return { text: shownMs < 4000 ? '' : 'Camera paused to protect the movie', over: false };
    var still = typeof p.stillMs === 'number' ? p.stillMs : null;
    if (still >= 3000 && still < 60000) {
      if (p.quietMs >= 3000) return { text: 'Nothing is coming through. Waiting… ' + secs(still), over: true };
      return { text: 'Picture stopped, the sound still works… ' + secs(still), over: true };
    }
    if (!p.hasVideo && (still === null || still >= 3000))
      return { text: shownMs < 4000 ? '' : 'Camera paused', over: false };
    if (p.slowMs >= 5000) return { text: 'Weak connection: the picture is slow', over: true };
    return { text: '', over: false };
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
        tok = { type: 'emote', name: w, url: map[w].url, srcset: map[w].srcset, zw: !!map[w].zw };
        out.push(map[w].gif ? asGif(tok, map[w]) : tok);
      } else if ((tok = emoticonToken(w))) {
        out.push(tok); // emote map wins; this is the fallback
      } else if (w !== '') {
        out.push({ type: 'text', value: w });
      }
    }
    return out.length ? out : [{ type: 'text', value: '' }];
  }
  // ---- GIFs people add ----
  // The room's own (`gifs` on the chat socket: [{name, id, ext, w, h, size, by}]) are drawn by name, as emotes
  // are. A person's own (`myGifs`: the same without `by`, theirs alone) are not: two people may have one of
  // the same name, and so may the room. A message or a sticker of one carries it: `gif`, {kind: 'mine', name,
  // id, ext, w, h}. So does one of a GIF picked on KLIPY: {kind: 'klipy', id, url, w, h, name}.
  // One's address on this server (roomgifs.py gif_get, mygifs.py my_gif_get); '' for anything else.
  function gifPath(g) {
    var id = String((g && g.id) || ''),
      ext = String((g && g.ext) || ''),
      at = !g || !g.kind ? '/gifs/' : g.kind === 'mine' ? '/profile-gifs/' : '';
    return at && /^[0-9a-f]{32}$/.test(id) && /^(gif|webp)$/.test(ext) ? at + id + '.' + ext : '';
  }
  // A picture's address on KLIPY, or '' when it isn't one (the server has checked too: gifs.py _klipy).
  function klipyUrl(url) {
    var on = /^https:\/\/static[12]?\.klipy\.com\/[A-Za-z0-9._~:\/?=&%+@-]{1,500}$/;
    return typeof url === 'string' && on.test(url) ? url : '';
  }
  // Where an attached GIF's picture is, or ''; and what it is known by when it is gone (one from KLIPY by its
  // address: the id is its sender's word, and could be somebody else's GIF's).
  function gifUrl(g, base) {
    if (g.kind === 'klipy') return klipyUrl(g.url);
    var path = gifPath(g);
    return path && (base || '') + path;
  }
  function gifKey(g) {
    return g.kind === 'klipy' ? g.url : g.id;
  }
  // The viewer's own list, each as a message would carry it.
  function asMine(gifs) {
    return (Array.isArray(gifs) ? gifs : []).map(function (g) {
      return { kind: 'mine', name: g.name, id: g.id, ext: g.ext, w: g.w, h: g.h };
    });
  }
  // What an attached GIF is drawn as: its picture, or its name when there is none (`gone`: not any more).
  function gifTokens(g, base, gone) {
    var url = gone ? '' : gifUrl(g, base);
    if (!url) return [{ type: 'text', value: String(g.name || 'GIF') }];
    return [asGif({ type: 'emote', name: g.name, url: url, zw: false }, g)];
  }
  // What a word can be drawn as: the server's 7TV map and the room's GIFs in one, a GIF winning a name
  // both have. A GIF's entry is marked, and has its size: {url, gif: true, w, h}.
  function mergeEmotes(map7, gifs, base) {
    var out = dict();
    for (var n in map7 || {}) if (own(map7, n)) out[n] = map7[n];
    (gifs || []).forEach(function (g) {
      var path = gifPath(g);
      if (path) out[g.name] = asGif({ url: (base || '') + path }, g);
    });
    return out;
  }
  function asGif(to, g) {
    to.gif = true;
    to.w = g.w;
    to.h = g.h;
    return to;
  }
  // The picture of a message that is one GIF and nothing else (then drawn large), or null.
  function onlyGif(tokens) {
    var gif = null;
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (t.type === 'text' && /^\s*$/.test(t.value)) continue;
      if (!t.gif || gif) return null;
      gif = t;
    }
    return gif;
  }
  // How wide it is then, px: up to 160 high, a tiny one enlarged a little (its row also keeps it within the chat).
  function gifWidth(w, h) {
    return Math.max(1, Math.round((Math.min(160, Math.max(48, h)) * w) / h));
  }

  // 7TV's emotes by name; the room's GIFs have a section of their own (gifGrid)
  function filterEmotes(map, query) {
    var q = String(query == null ? '' : query).toLowerCase();
    var out = [];
    var names = map ? Object.keys(map) : [];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (map[name].gif) continue;
      if (!q || name.toLowerCase().indexOf(q) !== -1)
        out.push({ name: name, url: map[name].url, srcset: map[name].srcset });
    }
    return out;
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
          if (t.gif) asGif(cur.base, t);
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
  // (the colon some type before an emote's name is not part of it)
  function emoteSuggestions(map, query, limit) {
    var q = String(query == null ? '' : query)
      .toLowerCase()
      .replace(/^:/, '');
    var lim = limit || 8;
    if (!map || q.length < 2) return [];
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

  // An account picture's address on this server (rooms.py picture_get), from its id; '' for none.
  function picPath(id) {
    return /^[0-9a-f]{32}$/.test(String(id || '')) ? '/pictures/' + id + '.jpg' : '';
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
  // the DOM; with floating video they sit in the floating .wp-float instead.
  // Identical copy in chat-overlay.js and stall-telemetry.js.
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
  // A camera on its way from one place to another (overlay-call.js flyTiles): its box p (0..1) of the
  // way, quick at first and easing in.
  function flyBox(from, to, p) {
    var e = 1 - Math.pow(1 - Math.min(1, Math.max(0, p)), 3),
      at = function (k) {
        return from[k] + (to[k] - from[k]) * e;
      };
    return { left: at('left'), top: at('top'), width: at('width'), height: at('height') };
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
  // The call's people for the join / leave pop-ups (12-10): Jellyfin user -> the name shown,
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
  function toastDurationMs(text) {
    return Math.min(9000, 4000 + 40 * String(text || '').length);
  }
  function toastShouldShow(m, me, replay) {
    return !replay && !!m && !!m.user && m.user !== me && !!String(m.text || '').trim();
  }

  // -- script errors, as telemetry (jserror rows; 2026-11-11) --
  // Whose a page error is, by the file it came from: this server's script ('room.js', ...), '' for
  // one the browser hid ("Script error." with no file: a script from another origin loaded without
  // CORS), or null (another script's: hls.js's, an extension's, or the browser's own with no file,
  // such as ResizeObserver's loop warning).
  function errSource(filename, base, msg) {
    var f = String(filename || '');
    if (!f) return /^(Uncaught )?Script error\.?$/.test(String(msg || '')) ? '' : null;
    f = f.split(/[?#]/)[0];
    var b = String(base || '').replace(/\/+$/, '');
    if (b && f.indexOf(b + '/') === 0) return f.slice(b.length + 1).slice(0, 40);
    return null;
  }
  // a message or stack with no URL query strings (stream URLs carry api_key, copies ?t= tickets), blob: URLs
  // shortened, and of another site's URL only which site (KLIPY's have the host's key in the path); at most
  // max chars. base: this server, whose own keep their path
  function cleanErrText(text, max, base) {
    var b = String(base || '').replace(/\/+$/, '');
    return String(text == null ? '' : text)
      .replace(/(blob:[^\s)'"]*)/g, 'blob:')
      .replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s\/?#)'"]*)[^\s"]*/gi, function (url, scheme, site) {
        if (b && url.indexOf(b + '/') === 0) return url;
        return scheme + site.split('@').pop() + /[)'\].,;:]*$/.exec(url.slice(scheme.length + site.length))[0];
      })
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
    return cleanErrText(out.join(' | '), 600, base);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      errSource: errSource,
      cleanErrText: cleanErrText,
      errStack: errStack,
      tileTrouble: tileTrouble,
      linkNote: linkNote,
      movieVideo: movieVideo,
      gridLayout: gridLayout,
      rotateCams: rotateCams,
      speakerCols: speakerCols,
      callButtonView: callButtonView,
      callRoster: callRoster,
      rosterStep: rosterStep,
      stageRects: stageRects,
      flyBox: flyBox,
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
      gifPath: gifPath,
      klipyUrl: klipyUrl,
      gifKey: gifKey,
      asMine: asMine,
      gifTokens: gifTokens,
      mergeEmotes: mergeEmotes,
      onlyGif: onlyGif,
      gifWidth: gifWidth,
      emoteChangeLines: emoteChangeLines,
      groupEmoteStacks: groupEmoteStacks,
      currentWord: currentWord,
      emoteSuggestions: emoteSuggestions,
      emoticonToken: emoticonToken,
      emoticonList: emoticonList,
      emoticonAcItems: emoticonAcItems,
      mentionsMe: mentionsMe,
      mentionToken: mentionToken,
      shouldGroupMessage: shouldGroupMessage,
      splitLink: splitLink,
      pushRecent: pushRecent,
      isEmoteOnly: isEmoteOnly,
      wheelSteps: wheelSteps,
      parseCommand: parseCommand,
      displayName: displayName,
      picPath: picPath,
      parseColor: parseColor,
      validColor: validColor,
      colorSwatches: colorSwatches,
      colorForUser: colorForUser,
      replyExcerpt: replyExcerpt,
      cutCodePoints: cutCodePoints,
      cleanNick: cleanNick,
      formatEpisode: formatEpisode,
      typingLabel: typingLabel,
      snapScale: snapScale,
      stickerCost: stickerCost,
      contentRect: contentRect,
      stickerBox: stickerBox,
      stickerFrac: stickerFrac,
      toastDurationMs: toastDurationMs,
      toastShouldShow: toastShouldShow
    };
  }
  if (typeof window === 'undefined') return; // node import stops here
  // Only the party room page runs this (room.js sets __wpHost first); anywhere else it does nothing.
  if (!window.__wpHost) return;

  // This server, whole: room.html sets __WATCHPARTY_BASE to the path it is served under ('' at the
  // root), and a script error's file is a whole URL (errSource matches it against this).
  var BASE = String(window.__WATCHPARTY_BASE || '').replace(/\/+$/, '');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(BASE)) BASE = location.origin + BASE; // a path, or nothing
  window.__wpBase = BASE; // call.js loads the voice-isolation worklet/wasm from here
  // Within 40px of the end counts as "following along": new rows keep it pinned there.
  function nearBottom(box) {
    return box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  }
  var MAX_MSG_ROWS = 400; // cap on .wp-msg rows kept in the DOM/rowsById
  var GROUP_GAP_SEC = 300; // same author inside 5 min renders as one block
  var RECENT_CAP = 16; // emotes remembered for the picker's "Recent" row
  var WARM_MAX = 300; // 7TV pictures fetched ahead (warmEmotes): ~40 KB each, so ~12 MB, once per browser
  var WARM_AT_ONCE = 3; // (a few: the movie may be starting on the same connection)

  // ---- browser state ----
  // Three parts of this file (window.__wpOverlayApp, O): overlay-call.js (the call's UI), overlay-stickers.js
  // and overlay-gifsearch.js, loaded beside it, in order, before start()'s second half. State a part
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
    setOpen: false, // the room's Settings sheet is up: the chat's parts in it are drawn (ensureSettings)
    present: [],
    pics: dict(), // account pictures: user -> id ('' for none), of everyone here and in the chat's history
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
    emotes7: dict(), // the server's 7TV map (/emotes.json)
    warmed: dict(), // 7TV picture URLs already fetched ahead, or past WARM_MAX (warmEmotes)
    gifs: [], // the room's own GIFs, in the order they were added
    myGifs: [], // the viewer's own (asMine)
    gifView: null, // the search, in the picker
    goneGifs: dict(), // attached GIFs with no picture (any more), by gifKey: their name is drawn
    emoteMap: dict(), // both in one, by name (emotesChanged)
    allGrids: {},
    gifGrids: dict(),
    gifSets: dict(),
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
    stickers: {},
    fx: null,
    tray: null,
    stkDrag: null
  };

  // The page this runs in: window.__wpHost, the party room page (spec 2026-10-30 §7), which room.js
  // set before loading this file and which every module here reads at call time. The room page
  // narrates playback itself (window.__wpNotice), so no <video> is hooked here.
  //   group()      the party (room:<id>) this page is in
  //   user(), token()  who's signed in: the room's own Quick Connect sign-in
  //   apiClient()  the room's few Jellyfin calls
  //   nowItem()    what its player is playing, null for nothing
  //   stream()     the stream's speed {pipeBps(), contentBps()}, or null
  //   socket()     a WebSocket-shaped channel on the page's own socket, for connect()
  //   pause()      a pause through the room's timeline
  function host() {
    return window.__wpHost;
  }
  function hostNowItem() {
    try {
      return host().nowItem();
    } catch (e) {
      return null;
    }
  }

  function currentUser() {
    try {
      return Promise.resolve(host().user() || null);
    } catch (e) {
      return Promise.resolve(null);
    }
  }
  // What's playing, for the episode label on a sent message: the room page knows its item.
  function refreshNowPlaying() {
    var it = hostNowItem();
    if (it) state.nowPlaying = { season: it.ParentIndexNumber, episode: it.IndexNumber, title: it.Name || '' };
  }

  // ---- UI ----
  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; // cap ~5 lines, then scroll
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
  // The server is the only keeper of nick/color (profiles.json, per Jellyfin account): the browser
  // keeps no copy, so a sign-out leaves nothing of one viewer's profile for the next.
  function applyProfile(m, announce) {
    var prevNick = state.nick,
      prevColor = state.color;
    if (typeof m.nick === 'string') state.nick = m.nick;
    if (typeof m.color === 'string') state.color = m.color;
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
  // (10-31). The chat keeps what answers the viewer (/help, nick, not connected, auth, reload).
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
      box.className = 'wp-notices wp-dark';
      document.body.appendChild(box);
    }
    if (!box.hasAttribute('role')) {
      // a live region: a screen reader reads each notice out as it appears
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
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
  // runs. A room tab stays open across a deploy, so the reconnect's joined then says another --
  // and a line in the chat offers the reload (after the history: joined clears it).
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
  // One message, {text} or {gif}, as the reply that's pending if one is. false: not connected.
  function sendMsg(m) {
    if (!(state.ws && state.ws.readyState === 1)) return false;
    m.type = 'msg';
    m.item = formatEpisode(state.nowPlaying);
    if (state.replyTo) m.replyTo = state.replyTo.id;
    state.ws.send(JSON.stringify(m));
    cancelReply();
    clearDivider(); // you're back in the conversation
    return true;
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
    if (sendMsg({ text: text })) {
      inp.value = '';
      autoGrow(inp);
      hideAc(p);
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
  // name -> its 7TV emote, or null (a GIF by that name hides it)
  function plainEmote(name) {
    var e = own(state.emoteMap, name) ? state.emoteMap[name] : null;
    return e && !e.gif ? e : null;
  }
  function noteRecent(name) {
    if (own(state.emoteMap, name) && !plainEmote(name)) return; // (GIFs have a section of their own)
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
  // The room's GIFs and then the viewer's own, the first sections of the picker and of the sticker tray:
  // {el, grid, items}, one per place and set, made once (build(grid) adds what is that place's own). Its cells
  // stay the same elements as the list changes, which it can do while one is dragged or has the focus.
  function gifGrid(place, mine, build) {
    var key = place + (mine ? '-mine' : ''),
      list = mine ? state.myGifs : state.gifs,
      c = state.gifGrids[key];
    if (!c) {
      c = state.gifGrids[key] = { el: document.createElement('div'), grid: document.createElement('div'), items: [] };
      c.el.className = 'wp-gifs';
      c.grid.className = 'wp-emote-grid wp-gif-grid';
      c.el.appendChild(mkEmoteHead(mine ? 'Your GIFs' : "This room's GIFs"));
      c.el.appendChild(c.grid);
      build(c.grid, mine);
    }
    if (c.list === list) return c;
    c.list = list;
    var had = dict();
    c.items.forEach(function (it) {
      had[it.id] = it;
    });
    c.items = list
      .filter(function (g) {
        return gifPath(g);
      })
      .map(function (g) {
        var it = had[g.id] || { id: g.id, lower: g.name.toLowerCase(), el: mkGifPick(g), shown: true };
        delete had[g.id];
        return it;
      });
    for (var gone in had) c.grid.removeChild(had[gone].el);
    c.items.forEach(function (it, i) {
      if (c.grid.children[i] !== it.el) c.grid.insertBefore(it.el, c.grid.children[i] || null);
    });
    return c;
  }
  function mkGifPick(g) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'wp-emote-pick wp-gif-pick';
    b.title = g.name;
    b.setAttribute('data-name', g.name);
    b._wpGif = g;
    var img = document.createElement('img');
    img.className = 'wp-emote';
    img.loading = 'lazy'; // (up to 8 MB each)
    img.draggable = false;
    img.alt = g.name;
    img.src = BASE + gifPath(g);
    b.appendChild(img);
    return b;
  }
  // Both for one place, as `q` leaves them: {el, n: how many}. all: a set with none is shown too.
  function gifSets(place, q, build, all) {
    var el = state.gifSets[place] || (state.gifSets[place] = document.createElement('div')),
      n = 0;
    [false, true].forEach(function (mine) {
      var c = gifGrid(place, mine, build),
        some = filterAll(c, q);
      c.el.style.display = some || all ? '' : 'none';
      if (c.el.parentNode !== el) el.appendChild(c.el);
      n += some;
    });
    return { el: el, n: n };
  }
  // The picker's: a click sends the GIF, and the last tile adds one (host().gifForm, room-gifs.js).
  function pickerGifs(q) {
    var sets = gifSets('picker', q, pickerButtons, !q),
      adds = sets.el.querySelectorAll('.wp-gif-add');
    for (var i = 0; i < adds.length; i++) adds[i].style.display = q ? 'none' : '';
    return sets;
  }
  function pickerButtons(grid, mine) {
    grid.addEventListener('click', function (ev) {
      var hit = pickedName(ev, grid);
      if (!hit) return;
      ev.stopPropagation();
      if (hit.el._wpGif) sendGif(state.panel, hit.el._wpGif);
      else openGifForm(state.panel, mine);
    });
    var add = document.createElement('button');
    add.type = 'button';
    add.className = 'wp-emote-pick wp-gif-pick wp-gif-add';
    add.setAttribute('data-wp-icon', 'add_photo_alternate');
    add.textContent = 'Add a GIF';
    grid.appendChild(add);
  }
  // What asks the server to attach one: of your own it knows the rest, or refuses.
  function gifAsk(g) {
    return g.kind === 'klipy' ? g : { kind: g.kind, id: g.id };
  }
  function sendGif(p, g) {
    if (!sendMsg(g.kind ? { gif: gifAsk(g) } : { text: g.name })) addSystemLine(p, '— not connected; GIF not sent —');
    closePicker(p);
    state.gifView.hide();
    p.querySelector('[data-wp="input"]').focus(); // (what was typed is still there)
  }
  // Adding one: the form takes the picker's place until it's saved or given up (a click elsewhere only hides
  // both, and what was filled in stays).
  function openGifForm(p, mine) {
    var picker = p.querySelector('[data-wp="emotepicker"]'),
      box = p.querySelector('[data-wp="gifform"]');
    picker.classList.add('wp-emote-picker--form');
    host().gifForm(box, mine, function () {
      picker.classList.remove('wp-emote-picker--form');
      box.textContent = '';
      if (picker.style.display !== 'none') p.querySelector('[data-wp="emotesearch"]').focus();
    });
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
    var gifs = pickerGifs(q);
    scroll.appendChild(gifs.el);
    var headed = !q || gifs.n > 0; // any section printed above "All emotes"
    if (!q) {
      // "Recent" only on the unfiltered view
      var recent = [];
      state.recentEmotes.forEach(function (n) {
        var e = plainEmote(n);
        if (e) recent.push({ name: n, url: e.url, srcset: e.srcset });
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
      if (!ticons.length && !gifs.n) {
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
    if (!show) return closePicker(panel);
    picker.style.display = '';
    hideAc(panel);
    var search = panel.querySelector('[data-wp="emotesearch"]');
    search.value = '';
    renderEmoteGrid(panel, '');
    // (a GIF being added when it was closed is still there, and so is a search for one)
    if (!state.gifView.focus()) (panel.querySelector('[data-wp="gifform"] input') || search).focus();
  }
  function closePicker(panel) {
    panel.querySelector('[data-wp="emotepicker"]').style.display = 'none';
  }
  function acEl(p) {
    return p.querySelector('[data-wp="ac"]');
  }
  function acOpen(p) {
    var el = acEl(p);
    return !!(el && el.style.display !== 'none' && state.acItems.length);
  }
  // The textarea is a combobox over the .wp-ac listbox: aria-expanded says whether the list shows,
  // aria-activedescendant names the highlighted option (focus never leaves the textarea).
  function acAria(p) {
    var ta = p.querySelector('[data-wp="input"]');
    if (!ta) return;
    var open = acOpen(p);
    ta.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && state.acIndex >= 0) ta.setAttribute('aria-activedescendant', 'wp-ac-opt-' + state.acIndex);
    else ta.removeAttribute('aria-activedescendant');
  }
  function hideAc(p) {
    var el = acEl(p);
    if (el) el.style.display = 'none';
    state.acItems = [];
    state.acIndex = -1;
    acAria(p);
  }
  function renderAc(p) {
    var el = acEl(p);
    if (!el) return;
    el.innerHTML = '';
    state.acItems.forEach(function (it, i) {
      var row = document.createElement('div');
      row.className = 'wp-ac-item' + (i === state.acIndex ? ' wp-ac-item--active' : '');
      row.id = 'wp-ac-opt-' + i;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === state.acIndex ? 'true' : 'false');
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
    acAria(p);
  }
  function updateAc(p) {
    var ta = p.querySelector('[data-wp="input"]');
    var cw = currentWord(ta.value, ta.selectionStart);
    // Emoticons complete from ONE character (`:` offers `:)`, `:D`, …) — emoticonAcItems
    // only accepts a punctuation-led word, so this can't fire on ordinary prose.
    var items = emoticonAcItems(cw.word, 8);
    items = items.concat(emoteSuggestions(state.emoteMap, cw.word, 8 - items.length));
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
    // Move the highlight on the rows already there; rebuilding would refetch every <img>.
    var el = acEl(p);
    var rows = el ? el.children : [];
    if (rows.length !== state.acItems.length) {
      renderAc(p);
      return;
    }
    for (var i = 0; i < rows.length; i++) {
      var on = i === state.acIndex;
      rows[i].classList.toggle('wp-ac-item--active', on);
      rows[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    acAria(p);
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
      '<div class="wp-call wp-dark" data-wp="call"><div class="wp-call-grid" data-wp="callgrid"></div></div>' +
      '<div class="wp-msgs" data-wp="msgs" role="log" aria-live="polite"></div>' +
      '<button class="wp-newbar" data-wp="newbar" style="display:none"></button>' +
      '<form class="wp-form" data-wp="form">' +
      '<div class="wp-emote-picker" data-wp="emotepicker" style="display:none">' +
      '<div class="wp-emote-bar"><input class="wp-emote-search" data-wp="emotesearch" autocomplete="off" aria-label="Search GIFs and emotes" placeholder="Search GIFs and emotes…"/></div>' +
      '<div class="wp-emote-scroll" data-wp="emotescroll"></div><div data-wp="gifform"></div></div>' +
      '<div class="wp-ac" data-wp="ac" id="wp-ac-list" role="listbox" aria-label="Emote suggestions" style="display:none"></div>' +
      '<div class="wp-replychip" data-wp="replychip" style="display:none"></div>' +
      '<div class="wp-typing" data-wp="typing"></div>' +
      '<div class="wp-input-row">' +
      '<textarea class="wp-input" data-wp="input" autocomplete="off" rows="1" ' +
      'placeholder="Message…" maxlength="2000" aria-label="Message" aria-autocomplete="list" ' +
      'aria-controls="wp-ac-list" aria-expanded="false"></textarea>' +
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
    // Swallow key events inside the panel so the room's player shortcuts
    // (m=mute, f=fullscreen, space=play/pause, arrows=seek) don't fire while typing.
    // Bubble-phase stopPropagation: the input still receives the key (target phase),
    // but it never reaches the room's document-level keydown handler.
    ['keydown', 'keyup', 'keypress'].forEach(function (evt) {
      p.addEventListener(evt, function (e) {
        e.stopPropagation();
      });
    });
    // Contain the mouse wheel inside the chat: it scrolls the chat's own scrollable lists
    // (messages, autocomplete, emote grid) but never reaches the room's player handlers and
    // never scrolls the page/video behind the panel.
    p.addEventListener(
      'wheel',
      function (e) {
        e.stopPropagation();
        var sc = e.target && e.target.closest && e.target.closest('[data-wp="msgs"],[data-wp="ac"],.wp-emote-scroll');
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
        // Follows the grid's own order (GIFs, then Emoticons, then All emotes), so Enter always
        // takes the item the user can see first. Nothing typed: no GIF, which would be sent at once.
        var ta2 = p.querySelector('[data-wp="input"]');
        var lq = emotesearch.value.toLowerCase();
        var gif =
          lq &&
          state.gifs.concat(state.myGifs).filter(function (g) {
            return gifPath(g) && g.name.toLowerCase().indexOf(lq) !== -1;
          })[0];
        if (gif) return sendGif(p, gif);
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
    state.gifView = O.gifSearchInto(p.querySelector('[data-wp="emotepicker"]'), function (grid) {
      grid.addEventListener('click', function (e) {
        var hit = pickedName(e, grid);
        if (hit) sendGif(p, hit.el._wpGif);
      });
    });
    p._wpDismissPicker = function (e) {
      var picker = p.querySelector('[data-wp="emotepicker"]');
      if (!picker || picker.style.display === 'none') return;
      if (picker.contains(e.target) || emotebtn.contains(e.target)) return;
      closePicker(p);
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
      chip.setAttribute('aria-pressed', v.mine ? 'true' : 'false');
      chip.setAttribute('aria-label', emoji + ' ' + v.count + (v.mine ? ', you reacted' : ''));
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
    lab.className = 'wp-quote-user wp-named';
    lab.textContent = 'Replying to ' + rt.name; // textContent — XSS-safe
    lab.style.setProperty('--wp-name', validColor(rt.color) || colorForUser(rt.user));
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
    name.className = 'wp-quote-user wp-named';
    name.textContent = displayName(rt.nick, rt.user); // textContent — XSS-safe
    name.style.setProperty('--wp-name', validColor(rt.color) || colorForUser(rt.user));
    var body = document.createElement('span');
    body.className = 'wp-quote-text';
    drawQuote(body, rt);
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
  // Emotes render inside a quote; mention names deliberately do NOT — a pill inside
  // someone else's quoted words is noise, and the row itself already carries the ping.
  // An attached GIF's is its name: only a word, whatever else goes by it.
  function drawQuote(el, rt) {
    var text = String(rt.text == null ? '' : rt.text);
    el.textContent = rt.gif ? text : ''; // textContent — XSS-safe
    if (!rt.gif) appendEmoteRun(el, text, state.emoteMap, []);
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
    if (klipyUrl(e.url)) img.referrerPolicy = 'no-referrer';
    img.src = e.url;
    img.alt = ':' + e.name + ':';
    img.title = e.name;
    if (e.srcset) img.srcset = e.srcset;
    if (e.gif) {
      img.className = 'wp-emote wp-gif';
      img.width = e.w; // (their ratio reserves its place before it has loaded)
      img.height = e.h;
    }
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
  function attachedTokens(g) {
    return gifTokens(g, BASE, own(state.goneGifs, gifKey(g)));
  }
  // An attached GIF's picture is gone (its owner removed it: the server says so, or it doesn't load): its name
  // is drawn, here and on the movie. Until the next `joined`, in case only the connection was. key: gifKey's.
  function gifGone(key) {
    if (own(state.goneGifs, key)) return;
    state.goneGifs[key] = true;
    redrawEmotes();
  }
  // What a message says, in its row, first or again. Nothing but emotes: larger; one GIF alone: large.
  function drawText(row, txt, m) {
    var tokens = m.gif ? attachedTokens(m.gif) : tokenizeEmotes(m.text, state.emoteMap),
      gif = onlyGif(tokens);
    txt.textContent = '';
    appendTokens(txt, tokens, myNames());
    row.classList.toggle('wp-msg--gif', !!gif);
    row.classList.toggle('wp-msg--jumbo', !gif && isEmoteOnly(tokens));
    if (!gif) return;
    var img = txt.querySelector('.wp-gif');
    img.style.width = gifWidth(gif.w, gif.h) + 'px';
    if (m.gif)
      img.onerror = function () {
        gifGone(gifKey(m.gif));
      };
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
    var rows = box.querySelectorAll('.wp-msg');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i],
        m = row._wpMsg;
      if (!m) continue;
      var txt = row.querySelector('.wp-text');
      if (txt) drawText(row, txt, m);
      var qb = m.replyTo && row.querySelector('.wp-quote-text');
      if (qb) drawQuote(qb, m.replyTo);
    }
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
  // ---- account pictures (Settings > You, room-home.js) ----
  // user -> picture ids from `joined` (the history's authors) and `who` (joined, present: everyone here,
  // '' when they have none). What's on screen follows: the chat's rows here, the call's name cards at
  // their next drawing (overlay-call.js).
  function notePics(m) {
    var changed = false;
    function note(user, pic) {
      if ((state.pics[user] || '') !== pic) changed = true;
      state.pics[user] = pic;
    }
    for (var u in m.pics || {}) if (own(m.pics, u)) note(u, String(m.pics[u]));
    (m.who || []).forEach(function (p) {
      note(p.user, String(p.pic || ''));
    });
    if (!changed || !state.panel) return;
    var rows = state.panel.querySelectorAll('.wp-msg');
    for (var i = 0; i < rows.length; i++)
      if (rows[i]._wpMsg) facePic(rows[i].querySelector('.wp-user'), rows[i]._wpMsg.user);
  }
  function picUrl(user) {
    var path = picPath(own(state.pics, user) ? state.pics[user] : '');
    return path ? BASE + path : '';
  }
  // the author's picture before their name `who` (none: the name alone); the one there is kept if it's still theirs
  function facePic(who, user) {
    if (!who) return; // (a follow-up in a block: no name)
    var url = picUrl(user),
      img = who.previousSibling && who.previousSibling.className === 'wp-user-pic' ? who.previousSibling : null;
    if (img && img.src === url) return;
    if (img) img.remove();
    if (url) who.parentNode.insertBefore(mkPic(url, 'wp-user-pic', document), who);
  }
  // doc: the call's video tab has a document of its own
  function mkPic(url, cls, doc) {
    var img = doc.createElement('img');
    img.className = cls;
    img.alt = '';
    img.draggable = false;
    img.addEventListener('error', function () {
      img.remove();
    });
    img.src = url;
    return img;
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
    // History replay (onJoined) scrolls and redraws the badge once after the whole backlog, so
    // no per-row layout read here.
    var atBottom = !replay && nearBottom(box);
    var dn = displayName(m.nick, m.user);
    var meta = { user: m.user, name: dn, ts: Number(m.ts) || 0, reply: !!m.replyTo };
    var grouped = shouldGroupMessage(state.lastMsgMeta, meta, GROUP_GAP_SEC);
    var names = myNames();
    var mine = !!(m.user && state.user && m.user === state.user);
    var repliedToMe = !!(m.replyTo && state.user && m.replyTo.user === state.user);
    var mention = !mine && (repliedToMe || (!m.gif && mentionsMe(m.text, names))); // (a GIF's name calls nobody)
    // First unread while the panel is closed gets a "New messages" rule above it. Never
    // during history replay — that would put the marker at the top of the whole backlog.
    if (!replay && !state.open && !state.dividerShown) {
      addDivider(box);
      grouped = false; // the first unread names its author, even mid-burst
    }
    var row = document.createElement('div');
    row.className = 'wp-msg' + (grouped ? ' wp-msg--cont' : '') + (mention ? ' wp-msg--mention' : '');
    if (m.replyTo) row.appendChild(mkQuote(m.replyTo)); // first child: its own line, above
    var who = document.createElement('span');
    who.className = 'wp-user wp-named';
    who.textContent = dn; // textContent — XSS-safe
    who.style.setProperty('--wp-name', validColor(m.color) || colorForUser(m.user)); // chosen color, else hue keyed on identity
    var txt = document.createElement('span');
    txt.className = 'wp-text';
    drawText(row, txt, m);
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
      facePic(who, m.user);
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
    if (replay) {
      O.maybeToast(m, replay);
      return;
    }
    if (atBottom) {
      box.scrollTop = box.scrollHeight;
    } else if (state.open) {
      state.newInPanel++;
      showNewbar(state.panel);
    }
    if (!chatVisible()) {
      state.unread++;
      renderBadge();
      wakeDock();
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
    var cm = prefGet('wp_chat_mode', 'sidebar'),
      vm = prefGet('wp_video_mode', 'sidebar');
    var mx = Number(prefGet('wp_cam_max', '4'));
    return {
      chatMode: cm,
      videoMode: vm,
      chat: prefGet('wp_chat', '1') !== '0',
      self: prefGet('wp_selfview', '1') !== '0',
      view: prefGet('wp_video_view', 'everyone') === 'speaker' ? 'speaker' : 'everyone',
      camMax: CAM_MAX.indexOf(mx) !== -1 ? mx : 4,
      pick: camPicks(),
      // pure call is the CALL's mode, not a per-viewer setting (10-10)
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
  // How far this viewer turned someone's picture, clockwise (0, 90, 180 or 270), by user name: for a
  // camera that is mounted sideways or upside down. Only on this viewer's screen; nothing is sent.
  function camTurns() {
    try {
      var o = JSON.parse(prefGet('wp_cam_turn', '{}'));
      return o && typeof o === 'object' ? o : {};
    } catch (e) {
      return {};
    }
  }
  function camTurn(user) {
    var v = camTurns()[user];
    return v === 90 || v === 180 || v === 270 ? v : 0;
  }
  function setCamTurn(user, deg) {
    var o = camTurns();
    if (deg) o[user] = deg;
    else delete o[user];
    prefSet('wp_cam_turn', JSON.stringify(o));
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
    p.classList.toggle('wp-dark', eff.chatFloat); // (over the video: dark on a light page too)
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
    if (chatVisible()) O.dropToasts(); // (the chat has them now)
  }
  function placeAll() {
    if (document.body.classList.contains('wp-chat-float')) placeChat();
    else unplaceChat();
    for (var k in state.boxes) if (state.boxes.hasOwnProperty(k)) state.boxes[k].place();
    O.placeStage();
    placeDock();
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
  // The room's player shortcuts (Space, arrows, f, m) and wheel volume must never see input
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
  // Default: bottom-right of the movie, above the room's control bar.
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

  // ---- control dock: settings + the call controls, always on screen and draggable ----
  // Everything you'd reach for is here whatever is showing (chat hidden, cameras only, no call):
  // ⚙ settings; Call / Join + 📹 when you're not in the call; mic, camera, hide video, chat and
  // Leave when you are; voice-only people as name chips.
  function ensureDock() {
    if (state.dock && document.body.contains(state.dock)) return state.dock;
    var d = document.createElement('div');
    d.className = 'wp-dock wp-dark';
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
      '<button type="button" class="wp-cb wp-dk-set" data-wp="settings" title="Settings" aria-label="Settings" data-wp-icon="settings"></button>' +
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
        if (changed) O.relayout();
        placeDock();
      });
    });
    document.body.appendChild(d);
    state.dock = d;
    ensureSettings();
    O.refreshDevices(); // ready before Settings first opens (enumerateDevices can be slow)
    O.wireDock();
    wireDockHide(d);
    O.renderDock(state.callSnap);
    renderSettings(); // (a reload at #settings: the sheet is up already, so its parts are drawn now)
    placeDock();
    return d;
  }
  // Kept in the area over the movie. Default: the screen edge on the sidebar's side, middle —
  // where the chat button always was.
  function placeDock() {
    var d = state.dock;
    if (!d || d.classList.contains('wp-box--drag')) return;
    var v = floatView(),
      pos = savedPos('wp_dock_pos') || [sidePref() === 'left' ? 0 : 1, 0.5];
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
    var h = host(),
      calm = false;
    try {
      calm = !!(h.infoUp && h.infoUp());
    } catch (e) {}
    return calm ? 0 : dockIdleMs();
  }
  function dockBusy() {
    var d = state.dock,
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
        state.setOpen ||
        (m && !m.hidden) ||
        (state.callSnap && state.callSnap.audioBlocked))
    );
  }
  function renderDockLook() {
    var d = state.dock;
    if (!d) return;
    var shown = !dockHideMs() || dockBusy() || state.dockHover || state.dockAwake;
    if (shown && !state.dockAwake) wakeDock(); // busy: count down again once it's done
    // Reappearing under a still-moving mouse: the click aimed at the room page beneath it
    // must not land on Leave, so for a moment only the chat button takes a click.
    if (shown && d.classList.contains('wp-dock--gone')) state.dockShownAt = Date.now();
    d.classList.toggle('wp-dock--gone', !shown);
    if (d.offsetWidth !== state.dockW) placeDock();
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

  // ---- the colors Settings > You offers (room-home.js's copy: test-room-logic checks they agree) ----
  // COLOR_NAMES' colors, once each (gray and grey are one), so each is a name /color takes.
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

  // ---- Settings: the chat's own parts of the room's Settings sheet (room-home.js) ----
  // Chat: how it sits, what shows over the video, when the dock's buttons hide. Call: how its video sits
  // and, in a call, its people and quality. Devices: microphone, camera, speaker. They are parts of the
  // sheet, under "This browser" after Downloads (window.__wpHost.settingsSlot), drawn while the sheet is
  // up (the wp-settings event), and the dock's ⚙ opens the sheet at one of them (openSettings). Your name
  // and color are the sheet's own You.
  function setPart(id, name, icon, html) {
    return (
      '<section id="wp-set-' +
      id +
      '" class="wp-set-part wp-ovset" data-jump="' +
      name +
      '" data-icon="' +
      icon +
      '" data-group="This browser" aria-labelledby="wp-set-' +
      id +
      '-h"><h3 id="wp-set-' +
      id +
      '-h">' +
      name +
      '</h3>' +
      html +
      '</section>'
    );
  }
  // A setting: its name (and at most one short line about it) at the left, its control at the right
  // (room.css .wp-set-item). `attr`: the row's own attributes.
  function setItem(name, note, control, attr) {
    return (
      '<div class="wp-set-item"' +
      (attr ? ' ' + attr : '') +
      '><span class="wp-set-name">' +
      name +
      (note ? '<small>' + note + '</small>' : '') +
      '</span>' +
      control +
      '</div>'
    );
  }
  // ...one that is on or off: all of the row is its tick's label
  function setTick(name, note, hook, attr) {
    return (
      '<label class="wp-set-item"' +
      (attr ? ' ' + attr : '') +
      '><span class="wp-set-name">' +
      name +
      (note ? '<small>' + note + '</small>' : '') +
      '</span><input type="checkbox" data-wp="' +
      hook +
      '"></label>'
    );
  }
  // ...one of a few: [value, text, tooltip] each
  function setSeg(hook, label, opts) {
    return (
      '<div class="wp-lay-seg" role="radiogroup" aria-label="' +
      label +
      '" data-wp="' +
      hook +
      '">' +
      opts
        .map(function (o) {
          return (
            '<button type="button" role="radio" data-mode="' +
            o[0] +
            '"' +
            (o[2] ? ' title="' + o[2] + '"' : '') +
            '>' +
            o[1] +
            '</button>'
          );
        })
        .join('') +
      '</div>'
    );
  }
  function ensureSettings() {
    if (state.setPanel) return state.setPanel;
    var s = document.createElement('div');
    s.className = 'wp-setpanel';
    s.setAttribute('data-wp', 'laymenu');
    var SITS = [
      ['sidebar', 'Sidebar'],
      ['float', 'Floating']
    ];
    s.innerHTML =
      setPart(
        'chat',
        'Chat',
        'chat',
        setItem(
          'Where the chat sits',
          'Drag the chat and call buttons across the screen to switch sides.',
          setSeg('setchat', 'Where the chat sits', SITS)
        ) +
          '<label class="wp-set-item wp-lay-alpha" data-wp="layalpharow"><span class="wp-set-name">Background when idle</span>' +
          '<input type="range" min="10" max="95" step="5" data-wp="layalpha" aria-label="Floating chat background opacity when idle">' +
          '<output data-wp="layalphaval"></output></label>' +
          setTick('Pop-ups for new messages', 'Over the video, while the chat is closed.', 'setfxtoast') +
          setTick('Stickers others send', 'Over the video.', 'setfxstk') +
          setItem(
            'Hide the chat and call buttons',
            'Once the mouse stops. Moving it brings them back.',
            setSeg('setdockhide', 'Hide the chat and call buttons', [
              ['0', 'Never', 'Always show the chat and call buttons'],
              ['3', 'After 3 s', 'Hide 3 s after the mouse stops'],
              ['10', 'After 10 s', 'Hide 10 s after the mouse stops']
            ])
          )
      ) +
      // in a call, its people first; then how its video sits, its quality and its photos
      setPart(
        'call',
        'Call',
        'call',
        '<div data-wp="peoplesec"><h4>People</h4><div class="wp-people" data-wp="people"></div><h4>Video</h4></div>' +
          setTick(
            'Pure call',
            'The call fills the screen for everyone in it, and the movie pauses.',
            'setpure',
            'data-wp="setpuresec"'
          ) +
          setItem('Where the video sits', '', setSeg('setvideo', 'Where the video sits', SITS)) +
          setItem(
            'Who is on screen',
            'Speaker shows whoever is talking large.',
            setSeg('setview', 'Who is on screen', [
              ['speaker', 'Speaker', 'Whoever is talking large, the others in a strip'],
              ['everyone', 'Everyone', 'A picture per person']
            ])
          ) +
          setItem(
            'Cameras shown at once',
            'With more than that, whoever talks comes in.',
            '<select class="wp-set-sel wp-set-short" data-wp="setcammax" aria-label="Cameras shown at once"></select>'
          ) +
          setTick('Show my own camera', '', 'layself') +
          '<div class="wp-call-q" data-wp="callqpanel"><h4>Quality</h4>' +
          setItem(
            'You send',
            '',
            '<span class="wp-set-two"><select class="wp-set-sel" data-wp="cap-up-v" aria-label="Video you send"></select>' +
              '<select class="wp-set-sel" data-wp="cap-up-a" aria-label="Sound you send"></select></span>'
          ) +
          setItem(
            'You receive, at most',
            '1080p needs a pure call, or your own copy playing.',
            '<span class="wp-set-two"><select class="wp-set-sel" data-wp="cap-down-v" aria-label="The most video you receive"></select>' +
              '<select class="wp-set-sel" data-wp="cap-down-a" aria-label="The most sound you receive"></select></span>'
          ) +
          setItem(
            'When the connection is tight',
            'The other gives way: cameras lose quality, or the movie may pause.',
            '<select class="wp-set-sel" data-wp="prio" aria-label="When the connection is tight">' +
              '<option value="movie">Keep the movie smooth</option><option value="cams">Keep the cameras sharp</option></select>'
          ) +
          '</div><h4>Photos</h4>' +
          setTick(
            'Allow call photos',
            "Full-quality photos from each other's cameras, once everyone in the call allows them. You see when someone takes yours.",
            'setphotos'
          ) +
          '<div class="wp-set-note" data-wp="photonote"></div>'
      ) +
      // what the call hears and sees you with, and plays through
      setPart(
        'devices',
        'Devices',
        'mic',
        setItem('Microphone', '', '<select class="wp-set-sel" data-wp="devmic" aria-label="Microphone"></select>') +
          '<div class="wp-set-note wp-set-warn" data-wp="micnote"></div>' +
          setItem(
            'Microphone level',
            '',
            '<span class="wp-set-two"><span class="wp-q-meter" title="Your microphone level"><i data-wp="callmeter"></i></span>' +
              '<button type="button" class="wp-cb wp-set-btn" data-wp="mictest">Test mic</button></span>'
          ) +
          setItem('Camera', '', '<select class="wp-set-sel" data-wp="devcam" aria-label="Camera"></select>') +
          '<div class="wp-set-note wp-set-warn" data-wp="camnote"></div>' +
          '<div data-wp="spksec">' +
          setItem(
            'Speaker',
            'For call voices only, not the movie.',
            '<span class="wp-set-two"><select class="wp-set-sel" data-wp="devspk" aria-label="Speaker"></select>' +
              '<button type="button" class="wp-cb wp-set-btn" data-wp="spktest" aria-label="Test the speaker">Test</button></span>'
          ) +
          '<div class="wp-set-note wp-set-warn" data-wp="spknote"></div></div>' +
          '<div class="wp-set-note" data-wp="devnote"></div>' +
          '<h4>How your voice sounds</h4>' +
          setTick(
            'Voice isolation',
            'Filters out background noise and keeps your mic quiet between words.',
            'setvoiceiso'
          ) +
          '<div class="wp-set-note" data-wp="voiceisonote"></div>' +
          setTick('Noise suppression', '', 'procns') +
          setTick('Echo cancellation', 'With headphones, your voice is cleaner with this off.', 'procec') +
          setTick('Automatic volume', '', 'procagc')
      );
    var slot = null;
    try {
      slot = host().settingsSlot ? host().settingsSlot() : null;
    } catch (e) {}
    if (slot) slot.appendChild(s);
    state.setPanel = s;
    // up already (a reload at #settings): its wp-settings came before this listened
    state.setOpen = document.body.classList.contains('wp-settings-open');
    window.addEventListener('wp-settings', function (e) {
      var up = !!(e.detail && e.detail.open),
        part = e.detail && e.detail.part;
      if (up === state.setOpen) {
        if (up && part && part !== 'devices' && state.micTest) {
          O.stopMicTest(); // (another part took its place: no mic held for a test no one sees)
          renderSettings();
        }
        return;
      }
      state.setOpen = up;
      if (up)
        O.refreshDevices(); // (plugged in or out since)
      else {
        O.stopMicTest(); // no mic held, or measured, for parts no one sees
        O.stopMicMeter();
      }
      renderSettings();
      renderDockLook();
    });
    try {
      if (host().settingsChanged) host().settingsChanged(); // (the jump bar, if the sheet is up)
    } catch (e) {}
    return s;
  }
  // The dock's ⚙: the sheet, at the call's part in a call (its people, its quality), else at the chat's
  function openSettings() {
    O.toggleCallMenu(false);
    if (state.tray) O.toggleTray(false);
    try {
      host().openSettings(state.callSnap && state.callSnap.inCall ? 'call' : 'chat');
    } catch (e) {}
  }
  // Mirrors the prefs into the parts whenever the layout is applied (in or out of a call), while the
  // sheet is up.
  function renderSettings() {
    var s = state.setPanel,
      btn = state.dock && state.dock.querySelector('[data-wp="settings"]');
    if (!s || !btn) return;
    btn.classList.toggle('wp-cb--on', !!state.setOpen);
    if (!state.setOpen) return;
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
              ? "Couldn't start (" + (vi.err || 'error') + '), so your normal microphone is on.'
              : '';
    s.querySelector('[data-wp="voiceisonote"]').textContent = viNote;
    s.querySelector('[data-wp="voiceisonote"]').style.display = viNote ? '' : 'none';
    // call quality needs a call: shown only while in one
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
  }

  // ---- WS lifecycle ----
  // The page's Jellyfin access token. The server asks Jellyfin whose it is, and THAT account is
  // who this socket is, whatever `user` says (review 2026-10-10: any name could be typed there).
  function accessToken() {
    try {
      return String(host().token() || '');
    } catch (e) {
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
    state.pics = dict();
    notePics(m); // (before the history's rows)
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
    state.goneGifs = dict();
    (m.goneGifs || []).forEach(function (id) {
      state.goneGifs[id] = true;
    });
    setGifs(m.gifs); // (before the history's rows)
    O.gifFilterIs((m.meta || {}).gifFilter);
    O.gifSearchIs(m.gifSearch);
    setMyGifs(m.myGifs);
    // forEach passes the index as the 2nd argument — wrap it, or every history message
    // but the first would be treated as a live arrival.
    (m.history || []).forEach(function (hm) {
      addMessage(hm, true);
    });
    box.scrollTop = box.scrollHeight; // one layout pass for the whole backlog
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
      notePics(m);
    },
    typing: function (m) {
      renderTyping(m.users || []);
    },
    emotes: function (m) {
      if (m.rev !== state.emoteRev) loadEmotes();
    },
    gifs: function (m) {
      setGifs(m.gifs);
      var who = m.user === state.user ? 'You' : displayName(m.nick, m.user);
      notice(who + (m.op === 'remove' ? ' removed the GIF ' : ' added the GIF ') + m.name, null, 'gif');
    },
    'my-gifs': function (m) {
      setMyGifs(m.gifs);
    },
    'gif-gone': function (m) {
      gifGone(m.id);
    },
    'gif-search': function (m) {
      O.gifSearchIs(m.id);
    },
    'room-meta': function (m) {
      O.gifFilterIs((m.meta || {}).gifFilter);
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
    'room-deleted': function () {
      state.authFail = 'room-deleted';
    }
  };

  function connect() {
    if (state.ws || !state.groupId) return;
    setStatus(connStatus('connecting…'));
    // a channel on the room page's own socket: one socket per tab
    var ws = host().socket();
    state.ws = ws;
    ws.onopen = function () {
      if (!state.authFail) state.backoff = 1000;
      ws.send(
        JSON.stringify({
          type: 'hello',
          groupId: state.groupId,
          user: state.user || 'guest',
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

  // ---- main poll loop ----
  // The room page's group is the party, always.
  function tick() {
    var h = host();
    currentUser()
      .then(function (name) {
        state.user = name;
        buildPanel();
        ensureButton();
        O.callBridge(); // subscribes the call UI once call.js has loaded
        refreshNowPlaying();
        if (!state.groupId) {
          state.groupId = h.group(); // the page's one room, for its life
          connect();
        }
      })
      .catch(function () {});
  }

  // A party room's map can be its own (its 7TV sets, in Settings): ?room=<id>; the server falls back to its
  // default for a room without any. Read at call time (__wpHost).
  function emotesUrl() {
    var g = '';
    try {
      g = String(host().group());
    } catch (e) {}
    var m = /^room:([a-z0-9]{6,32})$/.exec(g);
    return BASE + '/emotes.json' + (m ? '?room=' + m[1] : '');
  }
  // What names draw has changed (a new 7TV map, a GIF added or removed): the one place state.emoteMap is
  // made, and everything on screen that shows emotes follows it.
  function emotesChanged() {
    state.emoteMap = mergeEmotes(state.emotes7, state.gifs, BASE);
    redrawEmotes();
  }
  function redrawEmotes() {
    redrawMsgEmotes();
    if (O.refreshStickerFaces) O.refreshStickerFaces();
  }
  function setGifs(list) {
    state.gifs = Array.isArray(list) ? list : [];
    emotesChanged();
    gifCells();
  }
  function setMyGifs(list) {
    state.myGifs = asMine(list);
    gifCells();
  }
  // the lists in the picker and the tray, where they have been opened
  function gifCells() {
    if (state.gifSets.picker) pickerGifs(state.panel.querySelector('[data-wp="emotesearch"]').value);
    if (state.gifSets.tray) O.trayGifs();
  }
  // Fetches the 7TV pictures before anything draws them, the viewer's recent ones first. 7TV's servers can be
  // 200 ms away and a first look at an emote takes four round trips, but browsers keep a picture for a year.
  // Once the page has loaded: a picture asked for before that holds `load` back, and the tab's spinner with it.
  function warmEmotes() {
    if (document.readyState !== 'complete') return window.addEventListener('load', warmEmotes, { once: true });
    var map = state.emotes7,
      left = state.recentEmotes
        .concat(Object.keys(map))
        .filter(function (name) {
          var fresh = own(map, name) && !state.warmed[map[name].url];
          if (fresh) state.warmed[map[name].url] = true;
          return fresh;
        })
        .slice(0, WARM_MAX);
    function next() {
      if (!left.length) return;
      var e = map[left.shift()],
        img = new Image();
      img.onload = img.onerror = next;
      if (e.srcset) img.srcset = e.srcset;
      img.src = e.url;
    }
    for (var i = 0; i < WARM_AT_ONCE; i++) next();
  }
  // The server resolves 7TV sets now; the client just consumes the merged map. Config and
  // emotes are independent fetches so a slow/failed one can't hold up the other.
  function loadEmotes() {
    if (typeof fetch !== 'function') return;
    // the page's shared copy when the host offers one (window.__wpHost.config()), else our own fetch
    var h = window.__wpHost;
    var cfgP =
      h && typeof h.config === 'function'
        ? h.config()
        : fetch(BASE + '/config.json', { cache: 'no-store' }).then(function (r) {
            return r.json();
          });
    Promise.resolve(cfgP)
      .then(function (cfg) {
        if (cfg) noteBuild(cfg.build);
        if (cfg) pageReport(cfg);
        if (cfg && cfg.instanceName) {
          state.instanceName = cfg.instanceName;
          var t = state.panel && state.panel.querySelector('.wp-title');
          if (t) t.textContent = cfg.instanceName;
        }
      })
      .catch(function () {});
    // Serialize emote fetches: overlapping requests (e.g. a reconnect's `joined` rev check
    // racing an `emotes` WS frame at nearly the same moment) can resolve out of order and
    // apply the OLDER response last, regressing state.emotes7/emoteRev and misreporting a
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
        // state.emotes7 was empty, that's indistinguishable from a genuine first load, so it
        // stays silent too.
        if (state.emoteMapLoaded && Object.keys(state.emotes7).length) {
          var lines = emoteChangeLines(state.emotes7, next, 6);
          if (lines.length) notice(lines.map(sysDisplayText).join(' · ')); // one pop-up per change
        }
        state.emotes7 = next;
        state.emoteMapLoaded = true;
        emotesChanged();
        warmEmotes();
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

  // onload: the styles are in (a browser's first visit: well after the dock is up)
  function ensureStyles(onload) {
    if (document.querySelector('link[data-wp-style]')) return;
    var l = document.createElement('link');
    l.addEventListener('load', onload);
    l.rel = 'stylesheet';
    l.setAttribute('data-wp-style', '1');
    l.href = BASE + '/chat-overlay.css';
    (document.head || document.documentElement).appendChild(l);
  }

  // A sibling module served next to this file, loaded at most once per page, owning its own lifecycle.
  function loadScriptOnce(flag, file) {
    if (window[flag]) return;
    window[flag] = true;
    var s = document.createElement('script');
    s.src = BASE + '/' + file;
    s.async = true;
    (document.head || document.documentElement).appendChild(s);
  }
  // ---- a page started, and errors in this server's scripts (telemetry; 2026-11-11: a viewer's room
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
      if (host().streamOnly) so = !!host().streamOnly();
    } catch (e) {}
    return {
      type: 'page',
      ts: new Date().toISOString(),
      user: u || '',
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
          file: src || '(hidden)',
          line: line || 0,
          col: col || 0,
          count: n,
          msg: cleanErrText(msg, 200, BASE),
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

  // Voice/video call: loaded with the chat, inert until someone clicks Join — see call.js.
  function ensureCall() {
    loadScriptOnce('__wpCallLoaded', 'call.js');
  }

  // what the parts use of the core
  O.FLOAT_MARGIN = FLOAT_MARGIN;
  O.NO_DRAG = NO_DRAG;
  O.SEARCH_DEBOUNCE_MS = SEARCH_DEBOUNCE_MS;
  O.STICKER_BASE = STICKER_BASE;
  O.STICKER_BUDGET = STICKER_BUDGET;
  O.STICKER_S_STEP = STICKER_S_STEP;
  O.accessToken = accessToken;
  O.addSystemLine = addSystemLine;
  O.notice = notice;
  O.setIcon = setIcon;
  O.allGrid = allGrid;
  O.appendTokens = appendTokens;
  O.applyChatAlpha = applyChatAlpha;
  O.applyLayout = applyLayout;
  O.callButtonView = callButtonView;
  O.callRoster = callRoster;
  O.rosterStep = rosterStep;
  O.camPicks = camPicks;
  O.camTurn = camTurn;
  O.clearDivider = clearDivider;
  O.clearNewbar = clearNewbar;
  O.colorForUser = colorForUser;
  O.contain = contain;
  O.contentRect = contentRect;
  O.currentLayout = currentLayout;
  O.debounced = debounced;
  O.dict = dict;
  O.displayName = displayName;
  O.facePic = facePic;
  O.mkPic = mkPic;
  O.picUrl = picUrl;
  O.dragBox = dragBox;
  O.emoticonList = emoticonList;
  O.filterAll = filterAll;
  O.gifSets = gifSets;
  O.gifAsk = gifAsk;
  O.gifGone = gifGone;
  O.gifKey = gifKey;
  O.klipyUrl = klipyUrl;
  O.attachedTokens = attachedTokens;
  O.plainEmote = plainEmote;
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
  O.noteRecent = noteRecent;
  O.own = own;
  O.photoFileName = photoFileName;
  O.pickedName = pickedName;
  O.placeDock = placeDock;
  O.prefGet = prefGet;
  O.prefSet = prefSet;
  O.renderBadge = renderBadge;
  O.chatVisible = chatVisible;
  O.renderDockLook = renderDockLook;
  O.renderSettings = renderSettings;
  O.host = host;
  O.rotateCams = rotateCams;
  O.savePos = savePos;
  O.savedPos = savedPos;
  O.setCamPick = setCamPick;
  O.setCamTurn = setCamTurn;
  O.snapScale = snapScale;
  O.speakerCols = speakerCols;
  O.stageRects = stageRects;
  O.flyBox = flyBox;
  O.state = state;
  O.stickerBox = stickerBox;
  O.stickerCost = stickerCost;
  O.stickerFrac = stickerFrac;
  O.tileTrouble = tileTrouble;
  O.linkNote = linkNote;
  O.toastDurationMs = toastDurationMs;
  O.toastShouldShow = toastShouldShow;
  O.openSettings = openSettings;
  O.tokenizeEmotes = tokenizeEmotes;
  O.validColor = validColor;
  O.wakeChat = wakeChat;
  O.wakeDock = wakeDock;
  // the parts, in order (async = false); a part that won't load is asked for again
  var PARTS = ['call', 'stk', 'gifsearch'],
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
    ['overlay-call.js', 'overlay-stickers.js', 'overlay-gifsearch.js'].forEach(function (f, i) {
      if (partsIn[PARTS[i]]) return;
      var s = document.createElement('script');
      s.src = BASE + '/' + f;
      s.async = false;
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
    loadParts(startRest);
  }
  // the rest of start, once the parts are in
  // A burst of events (a drag-resize, a fullscreen change) runs fn at once for the first, then at most
  // once more, on the next animation frame, for any that came in between: one layout pass a frame,
  // not one an event. (The leading call keeps a single event's effect synchronous.)
  function oncePerFrame(fn) {
    var pending = false,
      again = false,
      at = 0;
    return function () {
      // (a frame that never comes, e.g. a background tab, can't swallow later events)
      if (pending && Date.now() - at < 250) {
        again = true;
        return;
      }
      pending = typeof requestAnimationFrame === 'function';
      again = false;
      at = Date.now();
      if (pending) {
        requestAnimationFrame(function () {
          pending = false;
          if (again) {
            again = false;
            fn();
          }
        });
      }
      fn();
    };
  }
  function startRest() {
    state.nick = '';
    state.color = ''; // until the server's `joined`/`profile` says
    try {
      // the copy older builds kept here (and left behind on sign-out for whoever signed in next)
      localStorage.removeItem('wp_nick');
      localStorage.removeItem('wp_color');
    } catch (e) {}
    state.recentEmotes = loadRecent();
    noticeBox(); // mounted (and so a live region) before the first notice, which a reader then announces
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
    // Everything floating keeps its corner through window resizes and fullscreen (which resizes
    // too): a changed view re-places it all.
    var onView = function () {
      state.viewSig = null;
      applyLayout();
      O.reportDisplaySize();
      O.placeFx();
      O.placeTray();
    };
    var onResize = oncePerFrame(onView);
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onResize);
    // Placed by its size, so again once it has its styles: without them the dock is as wide as the window,
    // and it stayed at the left edge, over the room's words, until a resize (2026-12-19).
    ensureStyles(onView);
    window.addEventListener('wp-callslot', function () {
      O.relayout();
    }); // the room's place for the call came or went
    window.addEventListener('wp-theme', function () {
      O.popTheme();
    }); // the room's colors changed: the video tab's too
    window.addEventListener('wp-infoview', function () {
      renderDockLook();
      O.placeFx();
    }); // its info view came or went
    tick();
  }
  window.addEventListener('DOMContentLoaded', start);
  if (document.readyState !== 'loading') start();
})();
