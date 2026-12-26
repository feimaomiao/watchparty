import type { Player } from './app.ts';
import type { ItemSource } from '../shared/jellyfin.ts';
import { soundOf, streamsOf, subtitleChoices, subtitleKind, trackName } from './tracks.ts';
import type { SubtitleKind } from './tracks.ts';

export interface Track {
  readonly index: number;
  readonly name: string;
}
export interface Tracks {
  readonly item: string | null;
  readonly sounds: readonly Track[];
  readonly sound: number | null;
  readonly subs: readonly (Track & { readonly kind: SubtitleKind | null })[];
  readonly sub: number;
}
export const NO_TRACKS: Readonly<Tracks> = { item: null, sounds: [], sound: null, subs: [], sub: -1 };

type On = Pick<Player, 'item' | 'loading' | 'ms' | 'sound' | 'audioPick' | 'subPick' | 'subNow'>;
const kindOf = (ms: ItemSource, index: number): SubtitleKind | null =>
  subtitleKind(streamsOf(ms, 'Subtitle').find(s => s.Index === index)?.Codec);

export function tracksOf(p: On | null, was: Tracks): Tracks {
  if (!p) return NO_TRACKS;
  const { item, ms } = p;
  if (ms && !p.loading) {
    const { offered, chosen } = subtitleChoices(ms, p.subNow ?? p.subPick);
    return {
      item,
      sounds: streamsOf(ms, 'Audio').map(s => ({ index: s.Index, name: trackName(s) })),
      sound: soundOf(p) ?? null,
      subs: offered.map(({ index, name }) => ({ index, name, kind: kindOf(ms, index) })),
      sub: chosen
    };
  }
  if (was.item !== item) return { ...NO_TRACKS, item };
  const has = (of: readonly Track[], pick: number | null | undefined): pick is number => of.some(t => t.index === pick);
  return {
    ...was,
    sound: has(was.sounds, p.audioPick) ? p.audioPick : was.sound,
    sub: has(was.subs, p.subPick) ? p.subPick : was.sub
  };
}
export const kindOn = ({ subs, sub }: Tracks): SubtitleKind | null => subs.find(s => s.index === sub)?.kind ?? null;
