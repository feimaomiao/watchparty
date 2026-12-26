import { dict, lookUp } from '../shared/dict.ts';
import { displayName, picPath } from '../shared/person.ts';
import type { Attached, Reply } from '../shared/protocol.gen.ts';
import { keepRows } from '../ui/store.ts';
import type { EmoteMap, Token } from './app.ts';
import { isEmoteOnly, tokenizeEmotes } from './emotes.ts';
import { gifKey, gifTokens, onlyGif } from './gifs.ts';
import { mentions, messageLine, nameColor, reactionChips } from './messages.ts';
import type { ChatMessage, Chip, LineMeta, Me } from './messages.ts';
import { sysDisplayText } from './words.ts';

export interface Said {
  tokens: Token[];
  look: 'gif' | 'jumbo' | '';
  names: string[];
  attached: string;
}
export interface Quote {
  id: string;
  name: string;
  color: string;
  said: Token[] | string;
}
export interface MessageRow {
  kind: 'message';
  key: number;
  id: string;
  msg: ChatMessage;
  meta: LineMeta;
  color: string;
  named: boolean;
  mention: boolean;
  time: string;
  tip: string;
  said: Said;
  quote: Quote | null;
  chips: Chip[];
  pic: string;
}
export interface SystemRow {
  kind: 'system';
  key: number;
  text: string;
  more: 'help' | 'reload' | '';
}
export interface DividerRow {
  kind: 'divider';
  key: number;
}
export type Row = MessageRow | SystemRow | DividerRow;
export type Rows = readonly Row[];

export interface Look extends Me {
  emotes: EmoteMap;
  gone: ReadonlySet<string>;
  pics: Record<string, string>;
  base: string;
}

const MAX_ROWS = 400;

let keys = 0;

export function picUrl(user: string, { pics, base }: Pick<Look, 'pics' | 'base'>): string {
  const path = picPath(lookUp(pics, user));
  return path && base + path;
}
const attachedTokens = (gif: Attached, { base, gone }: Look): Token[] => gifTokens(gif, base, gone.has(gifKey(gif)));

function say(m: ChatMessage, look: Look): Said {
  const tokens = m.gif ? attachedTokens(m.gif, look) : tokenizeEmotes(m.text, look.emotes);
  return {
    tokens,
    look: onlyGif(tokens) ? 'gif' : isEmoteOnly(tokens) ? 'jumbo' : '',
    names: look.names,
    attached: m.gif ? gifKey(m.gif) : ''
  };
}
const quote = (of: Reply, look: Look): Quote => ({
  id: String(of.id),
  name: displayName(of.nick, of.user),
  color: nameColor(of),
  said: of.gif ? (of.text ?? '') : tokenizeEmotes(of.text, look.emotes)
});

const read = (m: ChatMessage, look: Look): Pick<MessageRow, 'said' | 'quote' | 'mention'> => ({
  said: say(m, look),
  quote: m.replyTo ? quote(m.replyTo, look) : null,
  mention: mentions(m, look)
});

function kept(rows: Rows): Rows {
  let over = rows.filter(r => r.kind !== 'divider').length - MAX_ROWS;
  return over > 0 ? rows.filter(r => r.kind === 'divider' || over-- <= 0) : rows;
}
export function withMessage(rows: Rows, m: ChatMessage, look: Look, first = false): Rows {
  const last = rows.at(-1),
    { meta, color, grouped, time, tip } = messageLine(m, last?.kind === 'message' ? last.meta : null);
  const row: MessageRow = {
    kind: 'message',
    key: ++keys,
    id: m.id == null ? '' : String(m.id),
    msg: m,
    meta,
    color,
    named: first || !grouped,
    time,
    tip,
    ...read(m, look),
    chips: reactionChips(m.reactions ?? dict(), look.user),
    pic: picUrl(m.user, look)
  };
  return kept(first ? [...rows, { kind: 'divider', key: ++keys }, row] : [...rows, row]);
}
export const withLine = (rows: Rows, text: string, more: SystemRow['more'] = ''): Rows =>
  kept([...rows, { kind: 'system', key: ++keys, text: sysDisplayText(text), more }]);

const without = (rows: Rows, kind: Row['kind']): Rows =>
  rows.some(r => r.kind === kind) ? rows.filter(r => r.kind !== kind) : rows;
export const withoutDivider = (rows: Rows): Rows => without(rows, 'divider');
export const hasDivider = (rows: Rows): boolean => rows.some(r => r.kind === 'divider');

const eachMessage = (rows: Rows, change: (m: ChatMessage) => Partial<MessageRow>): Rows =>
  keepRows(
    rows,
    rows.map(row => (row.kind === 'message' ? { ...row, ...change(row.msg) } : row))
  );
export const redrawn = (rows: Rows, look: Look): Rows => eachMessage(rows, m => read(m, look));
export const withPics = (rows: Rows, look: Look): Rows => eachMessage(rows, m => ({ pic: picUrl(m.user, look) }));

export function withReaction(rows: Rows, id: string, emoji: string, users: string[], me: string | null): Rows {
  const row = messageOf(rows, id);
  if (!row) return rows;
  const reactions = Object.assign(dict<string[]>(), row.msg.reactions);
  if (users.length) reactions[emoji] = users;
  else delete reactions[emoji];
  const next = { ...row, msg: { ...row.msg, reactions }, chips: reactionChips(reactions, me) };
  return rows.map(r => (r === row ? next : r));
}
export const messageOf = (rows: Rows, id: string): MessageRow | undefined =>
  rows
    .filter(r => r.kind === 'message')
    .filter(r => r.id === id)
    .at(-1);
