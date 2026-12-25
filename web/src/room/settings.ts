// The room's settings (Settings, This room), as a page reads them.
import type { Duck, RoomMeta, SubStyle } from '../shared/protocol.gen.ts';
import { flag, listOf, number, shape, text } from '../shared/shape.ts';
import type { Reader, Shaped } from '../shared/shape.ts';
import { validColor } from '../shared/person.ts';
import { clamp } from './numbers.ts';

const color: Reader<string> = x => validColor(x) || undefined;
const readSubStyle = shape({}, { font: text, size: number, color, bg: color, opacity: number, pos: number });
/**
 * The settings as they came: of a server newer or older than this page too, so what isn't of its kind is as if nobody
 * had set it. `access` and `gifFilter` stay any text: a filter this page has no name for still goes to the search.
 */
const readMeta = shape(
  {},
  {
    name: text,
    by: text,
    created: number,
    access: text,
    allowed: listOf(text),
    dropPause: flag,
    duck: shape({}, { on: flag, db: number }),
    emoteSets: listOf(text),
    gifFilter: text,
    subStyle: readSubStyle,
    theme: shape({}, { accent: color, bg: color })
  }
);
export type Meta = Shaped<typeof readMeta>;
export const readRoomMeta = (x: unknown): Meta => readMeta(x) ?? {};
type Set<K extends keyof RoomMeta> = Pick<Meta, K> | null | undefined;

const DUCK_DB = 12,
  DUCK_DB_MIN = 3,
  DUCK_DB_MAX = 30; // how far the movie drops while your partner talks (party.py's)
// party.py stores only what differs from these defaults.
export function dropPauseOn(meta: Set<'dropPause'>): boolean {
  return meta?.dropPause !== false;
}
export function duckSetting(meta: Set<'duck'>): Duck {
  const d = meta?.duck,
    db = Number.isFinite(d?.db) ? (d?.db ?? DUCK_DB) : DUCK_DB;
  return { on: d?.on !== false, db: clamp(Math.round(db), DUCK_DB_MIN, DUCK_DB_MAX) };
}
// KLIPY's own filter on the room's GIF searches (party.py GIF_FILTERS), strictest first: [its name for one,
// what it lets through, by its docs: each takes what the one before does, and more].
export const GIF_FILTERS = [
  ['high', 'For all ages (G)'],
  ['medium', 'Mild swearing and kissing too (PG)'],
  ['low', 'Strong swearing and innuendo too (PG-13)'],
  ['off', 'Graphic too, but no nudity (R)']
] as const;
const GIF_FILTER = 'medium';
export function gifFilter(meta: Set<'gifFilter'>): string {
  return meta?.gifFilter || GIF_FILTER;
}
// #rrggbb as [r, g, b]
export function hexRgb(hex: string): [number, number, number] {
  const at = (i: number): number => parseInt(hex.slice(i, i + 2), 16);
  return [at(1), at(3), at(5)];
}
// How text subtitles look in the room (party.py clean_sub_style: the same names, limits and defaults,
// and only what differs from them is stored). A font is [its name here, font-family, font-weight]:
// ones a Mac and a PC already have.
export const SUB_FONTS = {
  sans: ['Default', '', ''],
  bold: ['Bold', '', '700'],
  wide: ['Wide', 'Verdana, "DejaVu Sans", sans-serif', ''],
  serif: ['Serif', 'Georgia, "Times New Roman", serif', ''],
  mono: ['Typewriter', '"Courier New", Courier, monospace', '700']
} as const;
type Font = keyof typeof SUB_FONTS;
export const isFont = (f: string | undefined): f is Font => f !== undefined && Object.hasOwn(SUB_FONTS, f);
export type Look = Required<SubStyle> & { font: Font };
export const SUB_STYLE: Readonly<Look> = {
  font: 'sans',
  size: 100,
  color: '#ffffff',
  bg: '#000000',
  opacity: 0,
  pos: 6
};
export function subStyle(meta: { subStyle?: unknown } | null | undefined): Look {
  const { font, size, color, bg, opacity, pos } = { ...SUB_STYLE, ...readSubStyle(meta?.subStyle) };
  return { font: isFont(font) ? font : SUB_STYLE.font, size, color, bg, opacity, pos };
}
// That style as room.css's --wp-sub-* ('' = the look without one). The text's edge is dark round light
// text and light round dark text, so it reads on any picture.
export function subStyleVars(s: Look) {
  const [r, g, b] = hexRgb(s.color),
    [, font, weight] = SUB_FONTS[s.font];
  return {
    font,
    weight,
    size: s.size / 100,
    pos: s.pos + '%',
    color: s.color,
    edge: 0.299 * r + 0.587 * g + 0.114 * b < 110 ? '#fff' : '#000',
    bg: 'rgba(' + hexRgb(s.bg).join(', ') + ', ' + s.opacity / 100 + ')'
  };
}
// The room's "7TV emote sets" box -> set ids (party.py clean_emote_sets keeps the same ones): ids or
// 7tv.app links, split on spaces and commas, no repeats, at most 5. [] = the server's own sets.
export function parseEmoteSets(typed: string | null | undefined): string[] {
  const ids = String(typed || '')
    .split(/[\s,]+/)
    .map(w => /emote-sets\/([0-9A-Za-z]{1,40})/.exec(w)?.[1] ?? (/^[0-9A-Za-z]{1,40}$/.test(w) ? w : ''));
  return [...new Set(ids.filter(Boolean))].slice(0, 5);
}
