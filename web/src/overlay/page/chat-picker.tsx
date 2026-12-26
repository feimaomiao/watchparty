import { leaveForm, openPicker, Picker, type PickerPlace } from '../../picker/picker.tsx';
import type { What } from '../../picker/sections.ts';
import { host } from '../../room/host.ts';
import { useStore } from '../../ui/use-store.ts';
import { chat, show } from './chat.ts';
import { sendGif } from './compose.ts';
import { state } from './core.ts';
import { get, isElement } from './find.ts';
import { gifSearch } from './gif-search.ts';
import { focusBox, insertText } from './input.ts';
import { noteRecent } from './recent.ts';
import { hideAc } from './suggest.ts';
import { picker } from './to-pick.ts';

const close = (): void => show({ picker: false });

function pick(what: What): void {
  if ('gif' in what) {
    sendGif(what.gif);
    picker.go('list');
    return;
  }
  if ('emote' in what) noteRecent(what.emote);
  insertText(('emote' in what ? what.emote : 'emoticon' in what ? what.emoticon.name : what.glyph) + ' ');
}
function add(mine: boolean): void {
  if (!state.panel) return;
  const node = get(state.panel, 'emotepicker');
  picker.go('form');
  host().gifForm(get(node, 'gifform'), mine, () => leaveForm(node, picker));
}
const HERE: PickerPlace = {
  place: 'chat',
  hand: { pick, add },
  enter() {
    const what = picker.first();
    if (!what) return;
    pick(what);
    close();
  },
  close() {
    close();
    focusBox();
  }
};

export function ChatPicker() {
  return useStore(picker.store, s => s.opened) && <Picker model={picker} gifs={gifSearch} at={HERE} />;
}
export function togglePicker(panel: HTMLElement): void {
  if (chat.get().picker) return close();
  hideAc();
  show({ picker: true });
  openPicker(get(panel, 'emotepicker'), picker);
}
export function wirePicker(panel: HTMLElement): void {
  panel.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229 || !chat.get().picker) return;
    e.preventDefault();
    close();
  });
  document.addEventListener('mousedown', function (e) {
    const at = isElement(e.target) ? e.target : null;
    if (chat.get().picker && !get(panel, 'emotepicker').contains(at) && !get(panel, 'emotebtn').contains(at)) close();
  });
}
