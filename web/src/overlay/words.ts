// What the chat's text says, and the words around it: commands, colors, names called, links.

export function newMsgLabel(n: number): string {
  return n + ' new message' + (n === 1 ? '' : 's');
}

/** arg: what follows it, '' for nothing (which resets it). */
export interface Command {
  cmd: 'nick' | 'color' | 'help';
  arg: string;
}
export function parseCommand(text: string | null | undefined): Command | null {
  const s = text ?? '';
  let m = s.match(/^\/(nick|nickname)(?:\s+([\s\S]*))?$/i);
  if (m) return { cmd: 'nick', arg: (m[2] || '').trim() };
  m = s.match(/^\/(colou?r)(?:\s+([\s\S]*))?$/i);
  if (m) return { cmd: 'color', arg: (m[2] || '').trim() };
  m = s.match(/^\/help(?:\s+([\s\S]*))?$/i);
  if (m) return { cmd: 'help', arg: '' };
  return null;
}

// Curated CSS color names -> readable-on-dark hex. Lives only on the client; only hex
// crosses the wire, and the server checks it. room/home.ts offers these too: test-room-logic.ts compares them.
const COLOR_NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries({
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
  })
);
export function parseColor(input: string | null | undefined): string | null {
  const s = (input ?? '').trim().toLowerCase();
  if (!s) return null;
  const named = COLOR_NAMES.get(s);
  if (named) return named;
  const hex = s.charAt(0) === '#' ? s.slice(1) : s;
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return '#' + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
  }
  if (/^[0-9a-f]{6}$/.test(hex)) return '#' + hex;
  return null;
}
/** What's playing, for the episode a message is sent at. */
export interface NowPlaying {
  season?: number | null;
  episode?: number | null;
  title?: string | null;
}
export function formatEpisode(np: NowPlaying | null | undefined): string {
  if (!np) return '';
  function pad2(of: number | null | undefined): string {
    const n = Math.floor(Number(of));
    return (n < 10 ? '0' : '') + n;
  }
  const hasS = np.season != null && isFinite(Number(np.season));
  const hasE = np.episode != null && isFinite(Number(np.episode));
  const title = (np.title ?? '').trim();
  if (hasS && hasE) {
    const label = 'S' + pad2(np.season) + 'E' + pad2(np.episode);
    return title ? label + ' · ' + title : label;
  }
  return title;
}
export function typingLabel(names: string[] | null | undefined): string {
  const list = (Array.isArray(names) ? names : []).filter(function (n) {
    return n;
  });
  if (list.length === 0) return '';
  if (list.length === 1) return list[0] + ' is typing…';
  if (list.length === 2) return list[0] + ' and ' + list[1] + ' are typing…';
  return 'Several people are typing…';
}

// ASCII word characters, plus any letter that has case (é, ß, ж, ω): "Jos" must not match
// "José", and "José!" must still tint. Scripts without case (CJK) match as substrings, as before.
function isWordChar(ch: string): boolean {
  return ch !== '' && (/[0-9A-Za-z_]/.test(ch) || ch.toLowerCase() !== ch.toUpperCase());
}
// Does this message address me? Substring scan with word-boundary checks rather than a
// built regex, so a username containing regex metacharacters can't blow up or over-match.
export function mentionsMe(text: string | null | undefined, names: string[] | null | undefined): boolean {
  const s = (text ?? '').toLowerCase();
  for (const name of names ?? []) {
    const n = name.trim().toLowerCase();
    if (!n) continue;
    let from = 0,
      idx;
    while ((idx = s.indexOf(n, from)) !== -1) {
      const before = idx > 0 ? s.charAt(idx - 1) : '';
      const after = idx + n.length < s.length ? s.charAt(idx + n.length) : '';
      if (!isWordChar(before) && !isWordChar(after)) return true;
      from = idx + 1;
    }
  }
  return false;
}
// One whitespace-delimited token that names me — "@Alice", "Alice:", "alice". Used to tint
// the word itself; multi-word nicknames still light the row up via mentionsMe.
export function mentionToken(word: string | null | undefined, names: string[] | null | undefined): boolean {
  let core = (word ?? '').replace(/^[@]+/, '');
  while (core && !isWordChar(core.charAt(core.length - 1))) core = core.slice(0, -1); // "Alice:" "José!"
  core = core.toLowerCase();
  if (!core) return false;
  return (names ?? []).some(name => name.trim().toLowerCase() === core);
}

const REPLY_EXCERPT_MAX = 120; // code points, ellipsis included — mirrors the server
// Mirror of the server's reply_excerpt(). The match() splits the string into code
// POINTS (a surrogate pair counts as one), so the cap lands exactly where Python's
// len()/slice puts it and an emoji is never cut into a replacement glyph.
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
export function replyExcerpt(text: string | number | null | undefined): string {
  const s = String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cp = s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
  if (cp.length <= REPLY_EXCERPT_MAX) return s;
  return (
    cp
      .slice(0, REPLY_EXCERPT_MAX - 1)
      .join('')
      .replace(/ $/, '') + '…'
  );
}

// Split a token into leading text, an http(s) URL, and trailing punctuation; null when
// there is no link. Only ever http/https — the caller assigns the result to an <a>.href,
// so a javascript:/data: token must never survive this function.
export function splitLink(word: string | null | undefined): { pre: string; url: string; post: string } | null {
  const w = word ?? '';
  const m = /https?:\/\/[^\s]+/i.exec(w);
  if (!m) return null;
  const pre = w.slice(0, m.index);
  let url = m[0],
    post = '';
  const trail = /[.,!?;:'"“”‘’]+$/.exec(url);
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
  return { pre, url, post };
}
// The panel now draws its own hairline rules on either side of a system line, so the
// literal em-dashes the line builders wrap their text in would double up. Strip them at
// render time and leave the (heavily tested) pure builders alone.
export function sysDisplayText(text: string | null | undefined): string {
  return (text ?? '').replace(/^—\s*/, '').replace(/\s*—$/, '');
}
