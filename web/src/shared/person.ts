// How a person is shown: their name, their color, their picture.

/** #rrggbb as it is, '' for anything else. */
export function validColor(s: unknown): string {
  return typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s) ? s : '';
}

export function displayName(nick: string | null | undefined, user: string | null | undefined): string {
  return (nick ?? '').trim() || (user ?? '');
}

/** The color of someone who picked none: a hue from their account name. */
export function colorForUser(name: string | null | undefined): string {
  let h = 0;
  const s = name || '';
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return `hsl(${h}, 70%, 66%)`;
}

/** An account picture's address on this server (rooms.py picture_get), from its id; '' for none. */
export function picPath(id: string | null | undefined): string {
  return id && /^[0-9a-f]{32}$/.test(id) ? `/pictures/${id}.jpg` : '';
}

/**
 * A name as typed -> as the server will keep it (wire.py _clean_field): no control characters, trimmed, 64 code
 * points at most (counted as the server counts: an emoji is never cut in half).
 */
export function cleanNick(s: string | number | null | undefined): string {
  const plain = String(s || '').replace(/[\x00-\x1f\x7f]/g, '');
  return Array.from(plain.trim()).slice(0, 64).join('');
}
