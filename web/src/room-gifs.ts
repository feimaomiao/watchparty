// GIFs people add: the room's (Settings, This room) and the viewer's own (Settings, You: on the homepage too). The one
// form that adds one (the chat's picker shows it too, through window.__wpHost.gifForm) and the one list, for either
// set (gifs/). The lists come from the room's socket (room.js: `joined`, `gifs`, `my-gifs`), and on the homepage, which
// has none, from GET /profile (room-home.tsx) and the answers here. Drawing them in the chat and over the movie is
// chat-overlay.js's. A part of room.js: room.html loads it after room-home.js.
import { gifForm } from './gifs/form.ts';
import { gifList } from './gifs/list.ts';
import { mine, theRooms } from './gifs/sets.ts';
import { roomApp } from './room/app.ts';

const R = roomApp(),
  ROOM = theRooms(R),
  MINE = mine(R);

R.renderGifs = gifList(ROOM);
R.renderMyGifs = gifList(MINE);
R.gifForm = (box, own, done) => (own ? gifForm(box, MINE, done) : gifForm(box, ROOM, done));
R.ready('gifs');
