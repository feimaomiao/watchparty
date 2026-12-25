// GIFs people add: the room's (Settings, This room) and the viewer's own (Settings, You: on the homepage too). The one
// form that adds one (the chat's picker shows it too, through window.__wpHost.gifForm) and the one list, for either
// set (gifs/). The lists come from the room's socket (room.js: `joined`, `gifs`, `my-gifs`), and on the homepage, which
// has none, from GET /profile (room-home.tsx) and the answers here. Drawing them in the chat and over the movie is
// chat-overlay.js's. A part of room.js: room.html loads it after room-home.js.
import { openGifForm } from './gifs/gif-form.tsx';
import { GifList } from './gifs/gif-list.tsx';
import { createList } from './gifs/list.ts';
import { mine, theRooms, type GifSet } from './gifs/sets.ts';
import { roomApp } from './room/app.ts';
import { el } from './room/dom.ts';
import type { OwnGif } from './shared/protocol.gen.ts';
import { mount } from './ui/page.tsx';

const R = roomApp(),
  ROOM = theRooms(R),
  MINE = mine(R);

function listOf<G extends OwnGif>(set: GifSet<G>) {
  const list = createList(set, text => window.confirm(text));
  mount(el(set.box), <GifList set={set} list={list} />);
  return list.draw;
}
R.renderGifs = listOf(ROOM);
R.renderMyGifs = listOf(MINE);
R.gifForm = (box, own, done) => (own ? openGifForm(box, MINE, done) : openGifForm(box, ROOM, done));
R.ready('gifs');
