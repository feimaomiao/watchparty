import { dict, lookUp, own } from '../shared/dict.ts';
import { flag, number, shape, text } from '../shared/shape.ts';
import type { Emote, EmoteMap, Emoticon, NamedEmote, Token } from './app.ts';
import { emoticonToken } from './emoticons.ts';
import { asGif } from './gifs.ts';

const entriesOf = (map: EmoteMap | null): [string, Emote][] => (map ? Object.entries(map) : []);
const named = ([name, e]: [string, Emote]): NamedEmote => ({ name, url: e.url, srcset: e.srcset });

const readEmote = shape({ url: text }, { srcset: text, zw: flag });
const readList = shape({}, { rev: number });
/** /emotes.json: 7TV's emotes by name, for this room. One that isn't an emote is left out. */
export function readEmotes(x: unknown): { rev: number; emotes: EmoteMap } {
  const emotes: EmoteMap = dict(),
    got = readList(x),
    all = got && 'emotes' in got ? got.emotes : null;
  if (typeof all === 'object' && all !== null)
    for (const [name, v] of Object.entries(all)) {
      const e = readEmote(v);
      if (e) emotes[name] = e;
    }
  return { rev: got?.rev ?? 0, emotes };
}

export function tokenizeEmotes(text: string | null | undefined, map: EmoteMap | null): Token[] {
  const out: Token[] = [];
  // (whitespace runs are tokens of their own)
  for (const w of (text ?? '').split(/(\s+)/)) {
    if (!w) continue;
    const e = lookUp(map, w);
    if (e) {
      const tok: Token = { type: 'emote', name: w, url: e.url, srcset: e.srcset, zw: !!e.zw };
      out.push(e.gif ? asGif(tok, e) : tok);
    } else out.push(emoticonToken(w) ?? { type: 'text', value: w }); // emote map wins; an emoticon is the fallback
  }
  return out.length ? out : [{ type: 'text', value: '' }];
}

// 7TV's emotes by name; the room's GIFs have a section of their own (picker/sections.ts)
export function filterEmotes(map: EmoteMap | null, query: string | null | undefined): NamedEmote[] {
  const q = (query ?? '').toLowerCase();
  return entriesOf(map)
    .filter(([name, e]) => !e.gif && name.toLowerCase().includes(q))
    .map(named);
}
// Old vs new emote map -> up to two system lines naming what changed. Pure: the caller
// decides whether to print (it stays silent on first load) and handles the unread badge.
export function emoteChangeLines(oldMap: EmoteMap | null, newMap: EmoteMap | null, cap?: number): string[] {
  const o = oldMap ?? dict<Emote>(),
    n = newMap ?? dict<Emote>();
  const lim = cap && cap > 0 ? cap : 6;
  // names present in b, absent from a
  const missingFrom = (a: EmoteMap, b: EmoteMap): string[] =>
    Object.keys(b)
      .filter(k => !own(a, k))
      .sort();
  function line(verb: string, names: string[]): string | null {
    if (!names.length) return null;
    const extra = names.length - lim;
    return (
      '— emotes ' + verb + ': ' + names.slice(0, lim).join(', ') + (extra > 0 ? ' (+' + extra + ' more)' : '') + ' —'
    );
  }
  const out: string[] = [];
  const added = line('added', missingFrom(o, n));
  const removed = line('removed', missingFrom(n, o));
  if (added) out.push(added);
  if (removed) out.push(removed);
  return out;
}
/** What is drawn of a message: a stack is an emote with those that lie over it. */
export type EmoteStack = { type: 'stack'; base: NamedEmote; overlays: NamedEmote[] };
export type EmoteGroup = { type: 'text'; value: string } | ({ type: 'emoji' } & Emoticon) | EmoteStack;
export function groupEmoteStacks(tokens: Token[] | null | undefined): EmoteGroup[] {
  const groups: EmoteGroup[] = [];
  let cur: EmoteStack | null = null; // the one that is open
  const list = Array.isArray(tokens) ? tokens : [];
  for (const [i, t] of list.entries()) {
    if (t.type === 'emote') {
      const pic: NamedEmote = { name: t.name, url: t.url, srcset: t.srcset };
      if (t.zw && cur) {
        cur.overlays.push(pic);
      } else {
        cur = { type: 'stack', base: t.gif ? asGif(pic, t) : pic, overlays: [] };
        groups.push(cur);
      }
    } else if (t.type === 'emoji') {
      // Its own group, and it closes any open stack: an emoji is never a stack base, and
      // falling through to the text branch below would emit an empty group (no `.value`).
      groups.push({ type: 'emoji', name: t.name, char: t.char, label: t.label });
      cur = null;
    } else {
      const next = list[i + 1];
      if (/^\s+$/.test(t.value) && cur && next?.type === 'emote' && next.zw) {
        continue; // absorb the gap before a stacking overlay
      }
      groups.push({ type: 'text', value: t.value });
      cur = null;
    }
  }
  return groups;
}
/** The word the caret is in or behind, up to the caret. */
export function currentWord(text: string, caret: number | null): { word: string; start: number; end: number } {
  const c = Math.min(text.length, Math.max(0, caret ?? text.length));
  let start = c;
  while (start > 0 && !/\s/.test(text.charAt(start - 1))) start--;
  return { word: text.slice(start, c), start, end: c };
}
// (the colon some type before an emote's name is not part of it)
export function emoteSuggestions(map: EmoteMap | null, query: string | null | undefined, limit: number): NamedEmote[] {
  const q = (query ?? '').toLowerCase().replace(/^:/, '');
  if (!map || q.length < 2) return [];
  const all = entriesOf(map).map(([name, e]) => ({ found: name.toLowerCase().indexOf(q), e: named([name, e]) }));
  return [...all.filter(x => x.found === 0), ...all.filter(x => x.found > 0)].slice(0, limit || 8).map(x => x.e);
}

// Most-recent-first, de-duplicated, capped. Persisted per-browser for the picker.
export function pushRecent(list: readonly unknown[] | null, name: string, cap: number): string[] {
  const out = (list ?? []).filter(x => typeof x === 'string').filter(x => x && x !== name);
  if (name) out.unshift(name);
  return out.slice(0, cap > 0 ? cap : 16);
}
// A message that is nothing but emotes renders them large. Capped: a wall of emotes
// stays small so it can't take over the panel. Emoticons count — a bare `<3` gets the
// same jumbo treatment a bare emote does.
export function isEmoteOnly(tokens: Token[] | null, cap = 6): boolean {
  let emotes = 0;
  for (const t of tokens ?? []) {
    if (t.type !== 'text') emotes++;
    else if (!/^\s*$/.test(t.value)) return false;
  }
  return emotes > 0 && emotes <= cap;
}
