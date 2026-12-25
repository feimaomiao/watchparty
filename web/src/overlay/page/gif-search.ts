// The search on KLIPY (gif-search/): one, for the chat's emote picker and the sticker tray.
import { createSearch } from '../../gif-search/search.ts';
import { BASE, accessToken, state } from './core.ts';

export const gifSearch = createSearch(
  () =>
    fetch(`${BASE}/rooms/${(state.groupId ?? '').replace(/^room:/, '')}/gif-search`, {
      method: 'POST',
      headers: { 'X-Jellyfin-Token': accessToken() },
      cache: 'no-store'
    }),
  (...asked) => fetch(...asked)
);
