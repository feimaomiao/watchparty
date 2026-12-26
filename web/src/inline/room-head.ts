import { roomIdFrom } from '../room/home.ts';
import { baseOf } from './address.ts';
import { showKeptColors } from './kept-colors.ts';
import { followMode } from './mode.ts';

const base = baseOf(location.pathname),
  room = roomIdFrom(location.pathname);
window.__WATCHPARTY_BASE = base;
followMode();

// Written into the page, so that it is painted with them.
for (const sheet of ['room.css', 'ui-base.css']) document.write(`<link rel="stylesheet" href="${base}/${sheet}">`);

if (room) {
  const url = `${base}/emotes.json?room=${room}`,
    p = fetch(url);
  p.catch(() => {});
  window.__wpEmotesPrefetch = { url, p };
}

showKeptColors(room);

window.__wpConfigP = fetch(base + '/config.json', { cache: 'no-store' }).then((r): Promise<unknown> => {
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
});
window.__wpConfigP.catch(() => {});
