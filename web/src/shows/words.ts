import type { Item } from '../shared/jellyfin.ts';
import { sizeText } from '../shared/size.ts';
import { SMALL_BPS } from '../shared/small-quality.ts';

const SMALL_SOUND_BPS = 4e5,
  WHOLE_BPS = SMALL_BPS + SMALL_SOUND_BPS;
export function wholeText(movie: Item | null | undefined): string {
  const secs = (movie?.RunTimeTicks ?? 0) / 1e7;
  return 'Whole movie' + (secs ? ` (up to ~${sizeText((secs * WHOLE_BPS) / 8)})` : '');
}
export function resultText({ Name, ProductionYear, Type }: Item): string {
  return `${Name}${ProductionYear ? `  (${ProductionYear})` : ''}${Type === 'Movie' ? ' — movie' : ''}`;
}
