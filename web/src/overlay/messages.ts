import { lookUp } from '../shared/dict.ts';
import { colorForUser, displayName, validColor } from '../shared/person.ts';
import type { HistoryWire } from '../shared/protocol.gen.ts';
import { mentionsMe } from './words.ts';

export type ChatMessage = HistoryWire;

export interface Me {
  user: string | null;
  names: string[];
}

export interface LineMeta {
  user: string;
  name: string;
  ts: number;
  reply?: boolean;
}
export interface Line {
  meta: LineMeta;
  color: string;
  grouped: boolean;
  time: string;
  tip: string;
}

const GROUP_GAP_SEC = 300;

export function messageLine(m: ChatMessage, last: LineMeta | null): Line {
  const meta = { user: m.user, name: displayName(m.nick, m.user), ts: Number(m.ts) || 0, reply: !!m.replyTo };
  const at = m.ts ? new Date(m.ts * 1000) : null;
  return {
    meta,
    color: nameColor(m),
    grouped: shouldGroupMessage(last, meta, GROUP_GAP_SEC),
    time: at?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) ?? '',
    tip: m.item || (at?.toLocaleTimeString() ?? '')
  };
}
export function mentions(m: ChatMessage, me: Me): boolean {
  if (m.user && m.user === me.user) return false;
  return (!!me.user && m.replyTo?.user === me.user) || (!m.gif && mentionsMe(m.text, me.names));
}
export const nameColor = (of: { user: string; color?: string }): string =>
  validColor(of.color) || colorForUser(of.user);

export interface ReplyTo {
  id: string;
  user: string;
  nick: string;
  color: string;
  text: string;
  name: string;
}
export const replyTo = (m: ChatMessage, name: string): ReplyTo => ({
  id: String(m.id),
  user: m.user,
  nick: m.nick || '',
  color: m.color || '',
  text: m.text || '',
  name
});

export type Reactions = Record<string, string[]>;
export interface Chip {
  emoji: string;
  count: number;
  mine: boolean;
}
export function reactionChips(reactions: Reactions, me: string | null): Chip[] {
  return Object.keys(reactions)
    .map(emoji => ({ emoji, ...reactionView(lookUp(reactions, emoji), me) }))
    .filter(c => c.count > 0);
}
export function reactionView(users: string[] | null | undefined, me: string | null): { count: number; mine: boolean } {
  const list = users ?? [];
  return { count: list.length, mine: me !== null && list.includes(me) };
}

export const unreadBadge = (n: number): string => (n > 99 ? '99+' : n > 0 ? String(n) : '');

export function shouldGroupMessage(prev: LineMeta | null, cur: LineMeta | null, gapSec: number): boolean {
  if (!prev || !cur) return false;
  if (cur.reply) return false;
  if (!prev.user || prev.user !== cur.user) return false;
  if (prev.name !== cur.name) return false;
  return cur.ts >= prev.ts && cur.ts - prev.ts <= gapSec;
}
