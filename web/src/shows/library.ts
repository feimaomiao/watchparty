// What a list of shows asks Jellyfin.
import { readItems, type Item } from '../shared/jellyfin.ts';

export interface Library {
  /** Shows and movies by their name, the best ten. */
  readonly find: (term: string) => Promise<readonly Item[]>;
  /** The episode this viewer would watch next: their Next Up, else the show's first; null: it has none. */
  readonly nextUp: (series: string) => Promise<string | null>;
  readonly seasons: (series: string) => Promise<readonly Item[]>;
  readonly episodes: (series: string, season: string) => Promise<readonly Item[]>;
  /** The season an episode is in, when Jellyfin says. */
  readonly seasonOf: (episode: string) => Promise<string | undefined>;
}

/** What of the room's own it asks with: R, or a few of its members. */
export interface Asks {
  readonly A: { readonly user?: string } | null;
  readonly jf: (path: string) => Promise<unknown>;
  readonly item: (id: string) => Promise<Item>;
}

export function libraryOf(R: Asks): Library {
  const list = async (path: string): Promise<readonly Item[]> => readItems(await R.jf(path))?.Items ?? [];
  const me = () => 'userId=' + R.A?.user;
  return {
    find: term =>
      list(
        `/Items?${me()}&searchTerm=${encodeURIComponent(term)}` +
          '&IncludeItemTypes=Series,Movie&Recursive=true&Limit=10&Fields=ProductionYear'
      ),
    async nextUp(series) {
      const [up] = await list(`/Shows/NextUp?${me()}&seriesId=${series}&limit=1`);
      if (up) return up.Id;
      const [first] = await list(`/Shows/${series}/Episodes?${me()}&limit=1&fields=`);
      return first?.Id ?? null;
    },
    seasons: series => list(`/Shows/${series}/Seasons?${me()}`),
    episodes: (series, season) => list(`/Shows/${series}/Episodes?${me()}&seasonId=${season}&fields=`),
    seasonOf: async episode => (await R.item(episode)).SeasonId
  };
}
