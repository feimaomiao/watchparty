// Watch party overlay: GIF search on KLIPY, for the emote picker and the sticker tray (gif-search/).
// A part of chat-overlay.js, which loads it beside itself before it starts.
import { createSearch } from './gif-search/search.ts';
import { gifSearchInto } from './gif-search/view.ts';
import { overlayApp } from './overlay/app.ts';

const O = overlayApp();
const gifs = createSearch(
  () =>
    fetch(`${window.__wpBase}/rooms/${(O.state.groupId ?? '').replace(/^room:/, '')}/gif-search`, {
      method: 'POST',
      headers: { 'X-Jellyfin-Token': O.accessToken() },
      cache: 'no-store'
    }),
  (...asked) => fetch(...asked)
);

O.gifSearchInto = (box, wire) => gifSearchInto(gifs, box, wire, () => O.dropLostDrag());
O.gifSearchIs = gifs.keyIs;
O.gifFilterIs = gifs.filterIs;
O.ready('gifsearch');
