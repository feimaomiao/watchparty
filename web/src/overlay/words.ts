export function newMsgLabel(n: number): string {
  return n + ' new message' + (n === 1 ? '' : 's');
}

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

function isWordChar(ch: string): boolean {
  return ch !== '' && (/[0-9A-Za-z_]/.test(ch) || ch.toLowerCase() !== ch.toUpperCase());
}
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
export function mentionToken(word: string | null | undefined, names: string[] | null | undefined): boolean {
  let core = (word ?? '').replace(/^[@]+/, '');
  while (core && !isWordChar(core.charAt(core.length - 1))) core = core.slice(0, -1);
  core = core.toLowerCase();
  if (!core) return false;
  return (names ?? []).some(name => name.trim().toLowerCase() === core);
}

const REPLY_EXCERPT_MAX = 120;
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
    post = ')' + post;
    url = url.slice(0, -1);
  }
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return null;
  return { pre, url, post };
}
export function sysDisplayText(text: string | null | undefined): string {
  return (text ?? '').replace(/^—\s*/, '').replace(/\s*—$/, '');
}
