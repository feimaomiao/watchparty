// "Play something…": what the search in the room's header finds. (bar/find.tsx draws it.)
import { readItems } from '../../shared/jellyfin.ts';
import { createSearch } from '../../shows/search.ts';
import { R } from './core.ts';
import { jf } from './jellyfin.ts';

export const search = createSearch({
  async find(term) {
    const found = await jf(
      '/Items?userId=' +
        R.A?.user +
        '&searchTerm=' +
        encodeURIComponent(term) +
        '&IncludeItemTypes=Series,Movie,Episode&Recursive=true&Limit=12' +
        '&Fields=ProductionYear'
    );
    return readItems(found)?.Items ?? [];
  }
});
