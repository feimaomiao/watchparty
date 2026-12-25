// room.html's, in its <head>: what has to be so before anything is painted, and what is asked for while the scripts load.
import { roomIdFrom } from '../room/home.ts';
import { baseOf } from './address.ts';
import { showKeptColors } from './kept-colors.ts';
import { followMode } from './mode.ts';

const base = baseOf(location.pathname),
  room = roomIdFrom(location.pathname);
window.__WATCHPARTY_BASE = base;
followMode();

// Written into the page, so that it is painted with them. ui-base.css stays the last one: chat-overlay.js puts the
// chat's before it.
for (const sheet of ['room.css', 'ui-base.css']) document.write(`<link rel="stylesheet" href="${base}/${sheet}">`);

// The chat's emote map: the room's own socket sends its history as soon as the chat joins, and the chat
// (chat-overlay.js, loaded much later) takes this request over when the URL is the one it wants (its emotesUrl; a new
// room's id isn't known yet, so it asks again then).
if (room) {
  const url = `${base}/emotes.json?room=${room}`,
    p = fetch(url);
  p.catch(() => {}); // (the chat sees a failure itself and asks again)
  window.__wpEmotesPrefetch = { url, p };
}

showKeptColors(room);

// The server's settings: room.js's boot takes this over, and hands the same answer to the chat and local-copy.js
// (window.__wpHost.config()).
window.__wpConfigP = fetch(base + '/config.json', { cache: 'no-store' }).then((r): Promise<unknown> => {
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
});
window.__wpConfigP.catch(() => {}); // (boot sees a failure itself and says so)
