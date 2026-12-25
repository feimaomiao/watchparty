// The emotes used last, for the picker's "Recent" row (per browser).
import { lookUp } from '../../shared/dict.ts';
import { parseJson } from '../../shared/json.ts';
import { listOf, text } from '../../shared/shape.ts';
import { lsGet, lsSet } from '../../shared/storage.ts';
import type { Emote } from '../app.ts';
import { pushRecent } from '../emotes.ts';
import { state } from './core.ts';

const RECENT_CAP = 16;
const readRecent = listOf(text);
export function loadRecent(): string[] {
  return (readRecent(parseJson(lsGet('wp_recent_emotes'))) ?? []).filter(x => x).slice(0, RECENT_CAP);
}
// name -> its 7TV emote, or null (a GIF by that name hides it)
export function plainEmote(name: string): Emote | null {
  const e = lookUp(state.emoteMap, name);
  return e && !e.gif ? e : null;
}
export function noteRecent(name: string): void {
  if (lookUp(state.emoteMap, name)?.gif) return; // (GIFs have a section of their own)
  state.recentEmotes = pushRecent(state.recentEmotes, name, RECENT_CAP);
  lsSet('wp_recent_emotes', JSON.stringify(state.recentEmotes));
}
