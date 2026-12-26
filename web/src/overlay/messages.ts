// The chat's messages as data: what a line says and whether it goes on from the one before it, its reactions, the
// reply being written. Nothing here knows the page.
import { lookUp } from '../shared/dict.ts';
import { colorForUser, displayName, validColor } from '../shared/person.ts';
import type { HistoryWire } from '../shared/protocol.gen.ts';
import { mentionsMe } from './words.ts';

/** A message, live or from the history. */
export type ChatMessage = HistoryWire;

/** Who is looking. names: what calls them (their account's name, and their nickname). */
export interface Me {
  user: string | null;
  names: string[];
}

/** What the next line needs to know of the last one. */
export interface LineMeta {
  user: string;
  name: string;
  ts: number;
  reply?: boolean;
}
/** A message's line, but for its words (drawn from the emotes there are at the time). */
export interface Line {
  meta: LineMeta;
  color: string;
  grouped: boolean; // goes on from the line before: no name
  time: string; // on this viewer's clock, '' for none
  tip: string; // what was playing, or the time to the second
}

const GROUP_GAP_SEC = 300; // same author inside 5 min renders as one block

export function messageLine(m: ChatMessage, last: LineMeta | null): Line {
  const meta = { user: m.user, name: displayName(m.nick, m.user), ts: Number(m.ts) || 0, reply: !!m.replyTo };
  const at = m.ts ? new Date(m.ts * 1000) : null;
  return {
    meta,
    color: nameColor(m),
    grouped: shouldGroupMessage(last, meta, GROUP_GAP_SEC),
    time: at?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) ?? '',
    tip: m.item || (at?.toLocaleTimeString() ?? '') // SxxExx · title
  };
}
/** It calls the viewer, or answers them. (A GIF's name calls nobody.) */
export function mentions(m: ChatMessage, me: Me): boolean {
  if (m.user && m.user === me.user) return false;
  return (!!me.user && m.replyTo?.user === me.user) || (!m.gif && mentionsMe(m.text, me.names));
}
/** The color somebody chose, else one of their account's name. */
export const nameColor = (of: { user: string; color?: string }): string =>
  validColor(of.color) || colorForUser(of.user);

/** The message being answered. name: its author's, as shown. */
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

/** A message's reactions: emoji -> who. */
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

/** The chat button's number, '' for none. */
export const unreadBadge = (n: number): string => (n > 99 ? '99+' : n > 0 ? String(n) : '');

// Consecutive messages from one author inside the gap render as a single block (the
// follow-ups drop the name). A changed display name breaks the run, so a mid-burst
// /nickname is still visible.
export function shouldGroupMessage(prev: LineMeta | null, cur: LineMeta | null, gapSec: number): boolean {
  if (!prev || !cur) return false;
  if (cur.reply) return false; // a reply must show its author above the quote
  if (!prev.user || prev.user !== cur.user) return false;
  if (prev.name !== cur.name) return false;
  return cur.ts >= prev.ts && cur.ts - prev.ts <= gapSec; // out-of-order → don't group
}
