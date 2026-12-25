// The chat's list as data: a message, a line of the chat's own, the rule above the first unread one. Every function
// here gives a new list, in which a row that says the same is the same object: only the others are drawn again.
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

/** What a message says, drawn from the emotes and GIFs there are at the time. */
export interface Said {
  tokens: Token[];
  look: 'gif' | 'jumbo' | ''; // one GIF alone is large, nothing but emotes larger
  names: string[]; // what calls the viewer
  attached: string; // gifKey of the GIF it carries: '' for none
}
export interface Quote {
  id: string;
  name: string;
  color: string;
  said: Token[] | string; // a string: as it is
}
export interface MessageRow {
  kind: 'message';
  key: number;
  id: string; // '' for none
  msg: ChatMessage;
  meta: LineMeta;
  color: string;
  named: boolean; // else it goes on from the row above
  mention: boolean;
  time: string;
  tip: string;
  said: Said;
  quote: Quote | null;
  chips: Chip[];
  pic: string; // its author's picture, '' for none
}
/** A line of the chat's own. more: what is after its words. */
export interface SystemRow {
  kind: 'system';
  key: number;
  text: string;
  more: 'help' | 'reload' | '';
}
/** "New messages", above the first one that came while the chat was closed. */
export interface DividerRow {
  kind: 'divider';
  key: number;
}
export type Row = MessageRow | SystemRow | DividerRow;
export type Rows = readonly Row[];

/** What messages are drawn from, beside themselves. */
export interface Look extends Me {
  emotes: EmoteMap;
  gone: ReadonlySet<string>; // attached GIFs with no picture (any more), by gifKey
  pics: Record<string, string>; // user -> their picture's id
  base: string; // this server
}

const MAX_ROWS = 400; // of messages and lines

let keys = 0; // (a message needn't have an id, and one of another room's life can have the same)

/** An account's picture, '' for none. */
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
// (a GIF in a quote is its name: only a word, whatever else goes by it)
const quote = (of: Reply, look: Look): Quote => ({
  id: String(of.id),
  name: displayName(of.nick, of.user),
  color: nameColor(of),
  said: of.gif ? (of.text ?? '') : tokenizeEmotes(of.text, look.emotes)
});

/** All of a row that changes with the emotes, the GIFs and what calls the viewer. */
const read = (m: ChatMessage, look: Look): Pick<MessageRow, 'said' | 'quote' | 'mention'> => ({
  said: say(m, look),
  quote: m.replyTo ? quote(m.replyTo, look) : null,
  mention: mentions(m, look)
});

/** At most MAX_ROWS, the oldest out first: what happens in a long evening adds up. The rule isn't counted. */
function kept(rows: Rows): Rows {
  let over = rows.filter(r => r.kind !== 'divider').length - MAX_ROWS;
  return over > 0 ? rows.filter(r => r.kind === 'divider' || over-- <= 0) : rows;
}
/** first: it is the first one that came while the chat was closed, with the rule above it and its author's name. */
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
/** Without the rule: the viewer has looked, so the next one marks something new. */
export const withoutDivider = (rows: Rows): Rows => without(rows, 'divider');
export const hasDivider = (rows: Rows): boolean => rows.some(r => r.kind === 'divider');

/** The rows with each message as `change` makes it; one that comes out the same stays the row it was. */
const eachMessage = (rows: Rows, change: (m: ChatMessage) => Partial<MessageRow>): Rows =>
  keepRows(
    rows,
    rows.map(row => (row.kind === 'message' ? { ...row, ...change(row.msg) } : row))
  );
/** The emotes changed, or a GIF is gone. (A nickname changed before counts from here on, too.) */
export const redrawn = (rows: Rows, look: Look): Rows => eachMessage(rows, m => read(m, look));
/** Somebody has another picture. */
export const withPics = (rows: Rows, look: Look): Rows => eachMessage(rows, m => ({ pic: picUrl(m.user, look) }));

/** Who reacts with `emoji` to the message `id` now. */
export function withReaction(rows: Rows, id: string, emoji: string, users: string[], me: string | null): Rows {
  const row = messageOf(rows, id);
  if (!row) return rows;
  const reactions = Object.assign(dict<string[]>(), row.msg.reactions);
  if (users.length) reactions[emoji] = users;
  else delete reactions[emoji];
  const next = { ...row, msg: { ...row.msg, reactions }, chips: reactionChips(reactions, me) };
  return rows.map(r => (r === row ? next : r));
}
/** The message `id`: the last one there is of that id. */
export const messageOf = (rows: Rows, id: string): MessageRow | undefined =>
  rows
    .filter(r => r.kind === 'message')
    .filter(r => r.id === id)
    .at(-1);
