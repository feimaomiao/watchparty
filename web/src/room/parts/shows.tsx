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
