import { NICK_MAX } from './limits.gen.ts';

export function validColor(s: unknown): string {
  return typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s) ? s : '';
}

export function displayName(nick: string | null | undefined, user: string | null | undefined): string {
  return (nick ?? '').trim() || (user ?? '');
}

export function colorForUser(name: string | null | undefined): string {
  let h = 0;
  const s = name || '';
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return `hsl(${h}, 70%, 66%)`;
}

export function picPath(id: string | null | undefined): string {
  return id && /^[0-9a-f]{32}$/.test(id) ? `/pictures/${id}.jpg` : '';
}

export function cleanNick(s: string | number | null | undefined): string {
  const plain = String(s || '').replace(/[\x00-\x1f\x7f]/g, '');
  return Array.from(plain.trim()).slice(0, NICK_MAX).join('');
}
