import type { EMOTICON_GLYPHS } from '../shared/limits.gen.ts';
import type { Emoticon, Token } from './app.ts';

type Glyph = (typeof EMOTICON_GLYPHS)[number];
const EMOTICONS: readonly (readonly [name: string, char: Glyph, label: string])[] = [
  [':)', '🙂', 'smile'],
  [':-)', '🙂', 'smile'],
  ['=)', '🙂', 'smile'],
  [':(', '🙁', 'frown'],
  [':-(', '🙁', 'frown'],
  [':D', '😄', 'grin'],
  [':-D', '😄', 'grin'],
  ['=D', '😄', 'grin'],
  ['xD', '😆', 'laugh'],
  ['XD', '😆', 'laugh'],
  [';)', '😉', 'wink'],
  [';-)', '😉', 'wink'],
  [':P', '😛', 'tongue'],
  [':-P', '😛', 'tongue'],
  [':p', '😛', 'tongue'],
  [';P', '😜', 'wink tongue'],
  [':O', '😮', 'surprise'],
  [':o', '😮', 'surprise'],
  [':/', '😕', 'unsure'],
  [':|', '😐', 'neutral'],
  [":'(", '😢', 'cry'],
  ['D:', '😧', 'anguish'],
  ['>:(', '😠', 'angry'],
  ['B)', '😎', 'cool'],
  ['o_O', '😳', 'confused'],
  ['O_o', '😳', 'confused'],
  ['<3', '❤️', 'heart'],
  ['</3', '💔', 'broken heart']
];
const all: readonly Emoticon[] = EMOTICONS.map(([name, char, label]) => ({ name, char, label }));
const byName: ReadonlyMap<string, Emoticon> = new Map(all.map(e => [e.name, e]));

export function emoticonToken(word: string | null | undefined): Extract<Token, { type: 'emoji' }> | null {
  const e = byName.get(word ?? '');
  return e ? { type: 'emoji', ...e } : null;
}
export function emoticonList(query: string | null | undefined, limit: number): Emoticon[] {
  const q = query ?? '',
    ql = q.toLowerCase(),
    out = all.filter(e => !q || e.name.includes(q) || e.label.includes(ql));
  return limit > 0 ? out.slice(0, limit) : out;
}
export function emoticonAcItems(query: string | null | undefined, limit: number): Emoticon[] {
  const q = query ?? '';
  if (!q || !':;<>='.includes(q.charAt(0))) return [];
  return all.filter(e => e.name !== q && e.name.startsWith(q)).slice(0, limit || 8);
}
