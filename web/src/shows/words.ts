// How a list of shows says what it holds.
import type { Item } from '../shared/jellyfin.ts';

export function sizeText(bytes: number | null | undefined): string {
  const n = bytes ?? 0;
  return n >= 1e9 ? (n / 1073741824).toFixed(1) + ' GB' : Math.round(n / 1048576) + ' MB';
}
const WHOLE_BPS = 5.4e6; // the Smaller quality with its sound (a room's default)
/** "Whole movie", with the most it takes once its length is known. */
export function wholeText(movie: Item | null | undefined): string {
  const secs = (movie?.RunTimeTicks ?? 0) / 1e7;
  return 'Whole movie' + (secs ? ` (up to ~${sizeText((secs * WHOLE_BPS) / 8)})` : '');
}
/** A search's result, as its button says it. */
export function resultText({ Name, ProductionYear, Type }: Item): string {
  return `${Name}${ProductionYear ? `  (${ProductionYear})` : ''}${Type === 'Movie' ? ' — movie' : ''}`;
}
