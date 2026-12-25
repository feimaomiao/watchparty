/* Party room: what is drawn of the player and the page: the bar, what lies over the picture, and the header's search. It
 * shows what the other parts say in R.shown (room/shown.ts), and what is pressed calls what they put on R.
 * A part of the room (room.ts says what the page does): room.html loads it right after room.js, whose
 * window.__wpRoomApp (R) it shares, so that the bar is there as soon as it can be. */
import { el } from './room/dom.ts';
import { Bar } from './room/bar/bar.tsx';
import { Find } from './room/bar/find.tsx';
import { R } from './room/bar/from-room.ts';
import { OverPicture } from './room/bar/stage.tsx';
import { mount } from './ui/page.tsx';

mount(el('wp-find'), <Find />);
mount(el('wp-over'), <OverPicture />);
mount(el('wp-bar'), <Bar />);
R.ready('bar');
