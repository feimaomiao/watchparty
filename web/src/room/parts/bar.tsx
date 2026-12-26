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
