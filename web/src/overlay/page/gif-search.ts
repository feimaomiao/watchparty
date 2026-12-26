import { createSearch } from '../../gif-search/search.ts';
import { host } from '../../room/host.ts';
import { BASE, accessToken } from './core.ts';

export const gifSearch = createSearch(
  () =>
    fetch(
      `${BASE}/rooms/${host()
        .group()
        .replace(/^room:/, '')}/gif-search`,
      {
        method: 'POST',
        headers: { 'X-Jellyfin-Token': accessToken() },
        cache: 'no-store'
      }
    ),
  (...asked) => fetch(...asked)
);
