import type { Part, RoomInfo } from '../app.ts';
import { el } from '../dom.ts';
import { Info } from '../info/info-view.tsx';
import { createStage } from '../info/stage.ts';
import { createInfoView } from '../info/view.ts';
import { mount } from '../../ui/page.tsx';

export function createInfo(): Part<RoomInfo> {
  const info = createInfoView(createStage());
  return {
    on: {
      renderInfo: info.draw,
      infoState: info.drawDoing,
      infoShown: info.shown,
      infoPlayed: info.played,
      infoSlot: () => (info.slotTaken() ? el('wp-infocall') : null),
      askItem: info.ask,
      itemInfo: info.item,
      goHome: info.goHome,
      leaveHome: info.leaveHome
    },
    draw() {
      window.addEventListener('wp-overlay', info.draw);
      mount(el('wp-info-body'), <Info info={info} />);
    }
  };
}
