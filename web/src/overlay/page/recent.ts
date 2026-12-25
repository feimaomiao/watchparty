// The emotes used last, for the picker's "Recent" row (per browser).
import { lookUp } from '../../shared/dict.ts';
import { parseJson } from '../../shared/json.ts';
import { listOf, text } from '../../shared/shape.ts';
import { lsGet, lsSet } from '../../shared/storage.ts';
import { pushRecent } from '../emotes.ts';
import { state } from './core.ts';

const RECENT_CAP = 16;
const readRecent = listOf(text);
export function loadRecent(): string[] {
  return (readRecent(parseJson(lsGet('wp_recent_emotes'))) ?? []).filter(x => x).slice(0, RECENT_CAP);
}
export function noteRecent(name: string): void {
  if (lookUp(state.emoteMap, name)?.gif) return; // (GIFs have a section of their own)
  state.recentEmotes = pushRecent(state.recentEmotes, name, RECENT_CAP);
  lsSet('wp_recent_emotes', JSON.stringify(state.recentEmotes));
}
