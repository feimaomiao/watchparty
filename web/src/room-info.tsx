/* Party room: the room info view, what the stage shows before there's a picture. Nothing playing: the lobby, one of the
 * room's shows featured (its Jellyfin backdrop and logo, the next episode, Play for the room) with the others in a strip
 * to feature instead; no shows: how to start. An item that hasn't started here yet: its title card, with what the room
 * is doing, until its picture plays (joining a room that's well into an item shows none); one that comes on by itself
 * (the next episode) gets a short one, its words and nothing to press, which fades in over the last picture and out over
 * the next. In a call, the cameras take the right half of the lobby and of a card the room is paused on:
 * __wpHost.callSlot() is #wp-infocall then, and 'wp-callslot' on window says it changed (overlay-call.js puts them there).
 * A part of the room (room.ts says what the page does): room.html loads it after room.js, whose window.__wpRoomApp (R)
 * it shares. */
import type { RoomInfo } from './room/app.ts';
import { el } from './room/dom.ts';
import { R } from './room/info/from-room.ts';
import { Info } from './room/info/info-view.tsx';
import { createStage } from './room/info/stage.ts';
import { createInfoView } from './room/info/view.ts';
import { mount } from './ui/page.tsx';

const info = createInfoView(createStage());

window.addEventListener('wp-overlay', info.draw);
const parts: RoomInfo = {
  renderInfo: info.draw,
  infoState: info.drawDoing,
  infoShown: info.shown,
  infoPlayed: info.played,
  infoSlot: () => (info.slotTaken() ? el('wp-infocall') : null),
  askItem: info.ask,
  itemInfo: info.item,
  goHome: info.goHome,
  leaveHome: info.leaveHome
};
Object.assign(R, parts);
mount(el('wp-info-body'), <Info info={info} />);
R.ready('info');
