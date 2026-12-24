// The episode a show is at, in two lists: its season, and that season's episodes.
import type { Item } from '../shared/jellyfin.ts';
import { createStore, type Readable } from '../ui/store.ts';
import type { Library } from './library.ts';

export interface Choice {
  readonly id: string;
  readonly text: string;
}
export interface EpisodeLists {
  readonly seasons: readonly Choice[];
  readonly season: string;
  /** null: on their way. */
  readonly episodes: readonly Choice[] | null;
  /** '': none of them, so the list says to choose one. */
  readonly episode: string;
}
export interface EpisodePicker {
  readonly store: Readable<EpisodeLists>;
  /**
   * The episode the show has now. Lists in use catch up once they are left. `again`: what they say of each episode
   * (watched, where it was left) may have changed too.
   */
  readonly follow: (next: string | null | undefined, again?: boolean) => void;
  readonly pickSeason: (id: string) => void;
  readonly pickEpisode: (id: string) => void;
  /** The keyboard came into one of the lists, or left it: one may be open. */
  readonly held: (on: boolean) => void;
}

const AGAIN_MS = 30000; // after Jellyfin failed to say
const played = (e: Item) => !!e.UserData?.Played;
const unwatched = (all: readonly Item[]): string | null => (all.find(e => !played(e)) ?? all[0])?.Id ?? null;

export function createEpisodePicker({
  series,
  library,
  where,
  onPick,
  first
}: {
  series: string;
  library: Pick<Library, 'seasons' | 'episodes' | 'seasonOf'>;
  /** What to say after an episode's name: where it was left. */
  where: (episode: Item) => string;
  /**
   * The viewer chose one; a season stands for its first one not watched yet (null: it has none). `false`: that couldn't
   * be done, and the lists go back.
   */
  onPick: (id: string | null) => boolean;
  /** A show with no episode takes its first one not watched yet, instead of asking to choose one. */
  first?: boolean;
}): EpisodePicker {
  const store = createStore<EpisodeLists>({ seasons: [], season: '', episodes: null, episode: '' });
  let next: string | null | undefined, // the episode the show has,
    shown: string | null | undefined, // and the one the lists are at
    late = true, // the lists are behind,
    wait = 0, // and are not asked for before then
    seasons: readonly Item[] | undefined,
    asked = 0, // (a slower older answer never paints over a newer one)
    holds = false;
  const inUse = () => holds && store.get().episodes !== null;

  const choices = (
    all: readonly Item[],
    at: string | null | undefined
  ): Pick<EpisodeLists, 'episodes' | 'episode'> => ({
    episodes: all.map(e => ({
      id: e.Id,
      text: `E${e.IndexNumber || '?'} ${e.Name ?? ''}${played(e) ? ' ✓' : ''}${where(e)}`
    })),
    episode: all.find(e => e.Id === at)?.Id ?? ''
  });
  function failed(my: number) {
    if (my !== asked) return;
    late = true;
    wait = Date.now() + AGAIN_MS;
  }
  function pick(id: string | null) {
    shown = id;
    late = onPick(id) === false;
  }
  async function load() {
    const my = ++asked,
      want = next;
    late = false;
    try {
      // (the seasons and the episode's own season at once; then that season's episodes)
      const [all, its] = await Promise.all([
        seasons ?? library.seasons(series),
        want ? library.seasonOf(want).catch(() => undefined) : undefined
      ]);
      seasons = all;
      const season = its ?? all[0]?.Id;
      if (!season) return;
      const episodes = await library.episodes(series, season);
      if (my !== asked) return;
      if (inUse()) {
        late = true;
        return;
      }
      const at = want || (first ? unwatched(episodes) : null);
      store.set({
        seasons: all.map(s => ({ id: s.Id, text: s.Name || `Season ${s.IndexNumber ?? '?'}` })),
        season,
        ...choices(episodes, at)
      });
      if (at && at !== want) pick(at);
      else shown = at;
    } catch {
      failed(my);
    }
  }
  async function toSeason(season: string) {
    const my = ++asked;
    late = false; // (or the next follow() would put the old season back before the answer is in)
    store.set({ season, episodes: null, episode: '' });
    try {
      const episodes = await library.episodes(series, season);
      if (my !== asked) return;
      const at = unwatched(episodes);
      store.set(choices(episodes, at));
      pick(at);
    } catch {
      failed(my);
    }
  }
  return {
    store,
    follow(now, again) {
      if (now !== next) {
        next = now;
        late = next !== shown;
        wait = 0;
      }
      if (again) {
        late = true;
        wait = 0;
      }
      if (late && Date.now() >= wait && !inUse()) void load();
    },
    pickSeason: season => void toSeason(season),
    pickEpisode(id) {
      store.set({ episode: id });
      pick(id);
    },
    held(on) {
      holds = on;
      if (!on && late) void load();
    }
  };
}
