// What there is to pick (picker/model.ts): in the chat's emote picker, and in the sticker tray. chat-picker.tsx and
// stickers/tray.tsx open them, and say what a pick does.
import { createPicker } from '../../picker/model.ts';
import type { ToPick } from '../../picker/sections.ts';
import { BASE, state } from './core.ts';
import { gifSearch } from './gif-search.ts';

/** reactions: the room's are to be picked too. */
const toPick = (reactions: boolean): ToPick => ({
  map: state.emoteMap,
  gifs: state.gifs,
  mine: state.myGifs,
  recent: state.recentEmotes,
  reactions: reactions ? state.reactionSet : [],
  base: BASE
});
export const picker = createPicker(() => toPick(false), gifSearch.store, false);
export const trayPicker = createPicker(() => toPick(true), gifSearch.store, true);
