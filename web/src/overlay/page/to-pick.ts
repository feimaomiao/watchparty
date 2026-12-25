// What there is to pick (picker/model.ts): in the chat's emote picker, and in the sticker tray. chat-picker.tsx and
// stickers/tray.tsx open them, and say what a pick does.
import { createPicker } from '../../picker/model.ts';
import { toPick } from '../../picker/sections.ts';
import { state } from './core.ts';
import { gifSearch } from './gif-search.ts';

export const picker = createPicker(() => toPick(state, false), gifSearch.store, false);
export const trayPicker = createPicker(() => toPick(state, true), gifSearch.store, true);
