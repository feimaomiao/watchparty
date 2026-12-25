/* The room info view: what the stage shows before there's a picture. Nothing playing: the lobby, one of the
 * room's shows featured (its Jellyfin backdrop and logo, the next episode, Play for the room) with the others in a strip
 * to feature instead; no shows: how to start. An item that hasn't started here yet: its title card, with what the room
 * is doing, until its picture plays (joining a room that's well into an item shows none); one that comes on by itself
 * (the next episode) gets a short one, its words and nothing to press, which fades in over the last picture and out over
 * the next. In a call, the cameras take the right half of the lobby and of a card the room is paused on:
 * __wpHost.callSlot() is #wp-infocall then, and 'wp-callslot' on window says it changed (callview/stage.ts puts them there). */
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
