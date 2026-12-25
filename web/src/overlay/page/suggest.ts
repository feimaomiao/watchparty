// The list over the box: emotes and emoticons for the word being typed.
import { currentWord, emoteSuggestions } from '../emotes.ts';
import { emoticonAcItems } from '../emoticons.ts';
import { chat, show } from './chat.ts';
import { state } from './core.ts';
import { noteRecent } from './recent.ts';

const NONE: { items: []; at: number } = { items: [], at: -1 };

export const suggesting = (): boolean => chat.get().suggested.items.length > 0;
export function hideAc(): void {
  if (suggesting()) show({ suggested: NONE });
}
export function suggestFor(text: string, caret: number): void {
  const { word } = currentWord(text, caret);
  // Emoticons complete from ONE character (`:` offers `:)`, `:D`, …) — emoticonAcItems
  // only accepts a punctuation-led word, so this can't fire on ordinary prose.
  const faces = emoticonAcItems(word, 8),
    items = [...faces, ...emoteSuggestions(state.emoteMap, word, 8 - faces.length)];
  if (items.length) show({ suggested: { items, at: 0 }, picker: false });
  else hideAc();
}
export function moveAc(by: 1 | -1): void {
  const { items, at } = chat.get().suggested;
  if (items.length) show({ suggested: { items, at: (at + by + items.length) % items.length } });
}
/** The text with the suggestion at `at` (the marked one) for its word, and where the caret goes then. */
export function takeAc(text: string, caret: number, at = chat.get().suggested.at): { text: string; caret: number } {
  const it = chat.get().suggested.items[at];
  hideAc();
  if (!it) return { text, caret };
  const { start, end } = currentWord(text, caret),
    put = it.name + ' ';
  if (!('char' in it)) noteRecent(it.name); // "Recent" resolves names against the emote map
  return { text: text.slice(0, start) + put + text.slice(end), caret: start + put.length };
}
