import type { Duck, RoomMeta, SubStyle } from '../shared/protocol.gen.ts';
import { flag, listOf, number, shape, text } from '../shared/shape.ts';
import type { Reader, Shaped } from '../shared/shape.ts';
import { validColor } from '../shared/person.ts';
import { clamp } from './numbers.ts';
import {
  DUCK_DB,
  DUCK_DB_MAX,
  DUCK_DB_MIN,
  EMOTE_SETS_MAX,
  GIF_FILTER,
  GIF_FILTERS as FILTERS,
  SEVENTV_ID_PATTERN,
  SUB_DEFAULTS,
  SUB_FONT_NAMES
} from '../shared/limits.gen.ts';

const color: Reader<string> = x => validColor(x) || undefined;
const readSubStyle = shape({}, { font: text, size: number, color, bg: color, opacity: number, pos: number });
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

export const VOL_DEFAULT = 0.6;
export function dropPauseOn(meta: Set<'dropPause'>): boolean {
  return meta?.dropPause !== false;
}
export function duckSetting(meta: Set<'duck'>): Duck {
  const d = meta?.duck,
    db = Number.isFinite(d?.db) ? (d?.db ?? DUCK_DB) : DUCK_DB;
  return { on: d?.on !== false, db: clamp(Math.round(db), DUCK_DB_MIN, DUCK_DB_MAX) };
}
const FILTER_TEXT: Readonly<Record<(typeof FILTERS)[number], string>> = {
  high: 'For all ages (G)',
  medium: 'Mild swearing and kissing too (PG)',
  low: 'Strong swearing and innuendo too (PG-13)',
  off: 'Graphic too, but no nudity (R)'
};
export const GIF_FILTERS = FILTERS.map(value => [value, FILTER_TEXT[value]] as const);
export function gifFilter(meta: Set<'gifFilter'>): string {
  return meta?.gifFilter || GIF_FILTER;
}
export function hexRgb(hex: string): [number, number, number] {
  const at = (i: number): number => parseInt(hex.slice(i, i + 2), 16);
  return [at(1), at(3), at(5)];
}
type Font = (typeof SUB_FONT_NAMES)[number];
export const SUB_FONTS: Readonly<Record<Font, readonly [name: string, family: string, weight: string]>> = {
  sans: ['Default', '', ''],
  bold: ['Bold', '', '700'],
  wide: ['Wide', 'Verdana, "DejaVu Sans", sans-serif', ''],
  serif: ['Serif', 'Georgia, "Times New Roman", serif', ''],
  mono: ['Typewriter', '"Courier New", Courier, monospace', '700']
};
export const isFont = (f: string | undefined): f is Font => f !== undefined && Object.hasOwn(SUB_FONTS, f);
export type Look = Required<SubStyle> & { font: Font };
export const SUB_STYLE: Readonly<Look> = SUB_DEFAULTS;
export function subStyle(meta: { subStyle?: unknown } | null | undefined): Look {
  const { font, size, color, bg, opacity, pos } = { ...SUB_STYLE, ...readSubStyle(meta?.subStyle) };
  return { font: isFont(font) ? font : SUB_STYLE.font, size, color, bg, opacity, pos };
}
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
const EMOTE_SET_LINK = new RegExp(`emote-sets/(${SEVENTV_ID_PATTERN})`),
  EMOTE_SET_ID = new RegExp(`^${SEVENTV_ID_PATTERN}$`);

export function parseEmoteSets(typed: string | null | undefined): string[] {
  const ids = String(typed || '')
    .split(/[\s,]+/)
    .map(w => EMOTE_SET_LINK.exec(w)?.[1] ?? (EMOTE_SET_ID.test(w) ? w : ''));
  return [...new Set(ids.filter(Boolean))].slice(0, EMOTE_SETS_MAX);
}
