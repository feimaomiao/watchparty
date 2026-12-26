// GIFs people add: the room's (Settings, This room) and the viewer's own (Settings, You: on the homepage too). The one
// form that adds one (the chat's picker shows it too, through window.__wpHost.gifForm) and the one list, for either
// set (gifs/). The lists come from the room's socket (page/heard.ts: `joined`, `gifs`, `my-gifs`), and on the homepage, which
// has none, from GET /profile (home.tsx) and the answers here. Drawing them in the chat and over the movie is
// chat-overlay.js's.
import { openGifForm } from '../../gifs/gif-form.tsx';
import { GifList } from '../../gifs/gif-list.tsx';
import { createList } from '../../gifs/list.ts';
import { mine, theRooms, type GifSet } from '../../gifs/sets.ts';
import type { Part, RoomGifs, RoomHome, RoomState } from '../app.ts';
import { el } from '../dom.ts';
import type { OwnGif } from '../../shared/protocol.gen.ts';
import type { Ask } from '../../ui/ask.ts';
import { mount } from '../../ui/page.tsx';

function listOf<G extends OwnGif>(set: GifSet<G>, sure: Ask['sure']) {
  const list = createList(set, sure);
  return { list, draw: () => void mount(el(set.box), <GifList set={set} list={list} />) };
}

/** `room`: R, as far as it goes without this part. Its lists go in Settings, which home.tsx draws. */
export function createGifs(room: RoomState & Pick<RoomHome, 'roomsApi' | 'sure'>): Part<RoomGifs> {
  const ROOM = theRooms(room),
    MINE = mine(room),
    rooms = listOf(ROOM, room.sure),
    own = listOf(MINE, room.sure);
  return {
    on: {
      renderGifs: rooms.list.draw,
      renderMyGifs: own.list.draw,
      gifForm: (box, isMine, done) => (isMine ? openGifForm(box, MINE, done) : openGifForm(box, ROOM, done))
    },
    draw() {
      rooms.draw();
      own.draw();
    }
  };
}
