// What is drawn of the player and the page: the bar, what lies over the picture, and the header's search. It shows what
// the other parts say in R.shown (../shown.ts), and what is pressed calls what they put on R.
import { el } from '../dom.ts';
import { Bar } from '../bar/bar.tsx';
import { Find } from '../bar/find.tsx';
import { OverPicture } from '../bar/stage.tsx';
import { mount } from '../../ui/page.tsx';

export function drawBar(): void {
  mount(el('wp-find'), <Find />);
  mount(el('wp-over'), <OverPicture />);
  mount(el('wp-bar'), <Bar />);
}
