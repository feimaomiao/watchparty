// The room's shows and movies. What every browser downloads ahead of them (the next episodes of each show, whole, and the
// start of each movie, in pieces: local-copy-roll.js) goes on whether or not anybody looks at the list, which is a part of
// Settings.
import type { RoomShows } from '../app.ts';
import { el, onClick } from '../dom.ts';
import { feedCopies, sendCopyState } from '../shows/feed.ts';
import { R } from '../page/core.ts';
import { acts, follow, parts, view } from '../shows/part.ts';
import { Shows } from '../shows/shows-view.tsx';
import { mount } from '../../ui/page.tsx';

export const shows: RoomShows = {
  ...parts,
  feedCopies,
  sendCopyState,
  wireShows() {
    onClick('wp-showsbtn', () => R.openSettings('shows'));
    mount(el('wp-showsview'), <Shows view={view} acts={acts} />);
    follow();
  }
};
