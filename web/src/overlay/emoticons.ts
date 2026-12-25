import type { Emoticon, Token } from './app.ts';

// Classic text emoticons render as emoji. Deliberately NOT merged into the emote map:
// entries there carry url/srcset, and a url-less one would break mkEmoteImg and the
// picker grid. The emote map is looked up FIRST (see tokenizeEmotes), so a set that
// defines an emote literally named ':)' overrides this table — that is the extension
// mechanism, and it is why the set's own `:3` / `>:3` emotes keep their 7TV images.
// Case-sensitive on purpose: ':P' and ':p' are separate keys, and lowercasing would
// collide with real emote names (the set has `xdd`).
const EMOTICONS: readonly (readonly [name: string, char: string, label: string])[] = [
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
// Picker list: matches the emoticon as typed (case-sensitive, so `:P` and `:p` stay
// distinct) or its label (case-insensitive, so "heart" finds `<3`). limit 0 = all.
export function emoticonList(query: string | null | undefined, limit: number): Emoticon[] {
  const q = query ?? '',
    ql = q.toLowerCase(),
    out = all.filter(e => !q || e.name.includes(q) || e.label.includes(ql));
  return limit > 0 ? out.slice(0, limit) : out;
}
// Autocomplete list. Only fires on a word that STARTS with emoticon punctuation, so a
// plain "D" (Don't) or "x" can never open the dropdown — `D:` and `xD` are two keystrokes
// and need no completion. An exact match is excluded: once `:)` is fully typed there is
// nothing left to complete, and an open dropdown would just cover the messages.
export function emoticonAcItems(query: string | null | undefined, limit: number): Emoticon[] {
  const q = query ?? '';
  if (!q || !':;<>='.includes(q.charAt(0))) return [];
  return all.filter(e => e.name !== q && e.name.startsWith(q)).slice(0, limit || 8);
}
