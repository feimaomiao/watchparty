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
  readonly episodes: readonly Choice[] | null;
  readonly episode: string;
}
export interface EpisodePicker {
  readonly store: Readable<EpisodeLists>;
  readonly follow: (next: string | null | undefined, again?: boolean) => void;
  readonly pickSeason: (id: string) => void;
  readonly pickEpisode: (id: string) => void;
  readonly held: (on: boolean) => void;
}

const AGAIN_MS = 30000;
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
  where: (episode: Item) => string;
  onPick: (id: string | null) => boolean;
  first?: boolean;
}): EpisodePicker {
  const store = createStore<EpisodeLists>({ seasons: [], season: '', episodes: null, episode: '' });
  let next: string | null | undefined,
    shown: string | null | undefined,
    late = true,
    wait = 0,
    seasons: readonly Item[] | undefined,
    asked = 0,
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
    late = false;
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
