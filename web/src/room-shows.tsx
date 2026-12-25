/* Party room: the room's shows and movies. What every browser downloads ahead of them (the next episodes of each show,
 * whole, and the start of each movie, in pieces: local-copy-roll.js) goes on whether or not anybody looks at the list,
 * which is a part of Settings.
 * A part of the room (room.ts says what the page does): room.html loads it after room.js, whose
 * window.__wpRoomApp (R) it shares. */
import type { RoomShows } from './room/app.ts';
import { el, onClick } from './room/dom.ts';
import { feedCopies, sendCopyState } from './room/shows/feed.ts';
import { R } from './room/shows/from-room.ts';
import { acts, follow, parts, view } from './room/shows/part.ts';
import { Shows } from './room/shows/shows-view.tsx';
import { mount } from './ui/page.tsx';

const shared: RoomShows = {
  ...parts,
  feedCopies,
  sendCopyState,
  wireShows() {
    onClick('wp-showsbtn', () => R.openSettings('shows'));
    mount(el('wp-showsview'), <Shows view={view} acts={acts} />);
    follow();
  }
};
Object.assign(R, shared);
R.ready('shows');
