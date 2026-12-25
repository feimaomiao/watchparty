// What the chat's emote picker shows (picker/model.ts). chat-picker.tsx opens it, and says what a pick does.
import { createPicker } from '../../picker/model.ts';
import { toPick } from '../../picker/sections.ts';
import { O, state } from './core.ts';

export const picker = createPicker(() => toPick(state, false), { get: () => O.gifSearch.store.get() }, false);
