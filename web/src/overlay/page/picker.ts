// The chat's emote picker (picker/), in its place in the form (form.tsx), which is opened by chat.picker: what a pick does
// here.
import { host } from '../../room/host.ts';
import { leaveForm, openPicker, showPicker } from '../../picker/picker.tsx';
import type { What } from '../../picker/sections.ts';
import { chat, show } from './chat.ts';
import { sendGif } from './compose.ts';
import { O } from './core.ts';
import { get, isElement, typed } from './find.ts';
import { insertText } from './input.ts';
import { noteRecent } from './recent.ts';
import { hideAc } from './suggest.ts';
import { picker } from './to-pick.ts';

let drawn = false; // at its first opening

const close = (): void => show({ picker: false });

function pick(what: What): void {
  if ('gif' in what) {
    sendGif(what.gif);
    picker.search(false);
    return;
  }
  // (Recent has pictures only: it finds a name in the emote map, and an emoticon is in none)
  if ('emote' in what) noteRecent(what.emote);
  insertText(('emote' in what ? what.emote : 'emoticon' in what ? what.emoticon.name : what.glyph) + ' ');
}

function drawPicker(panel: HTMLElement): void {
  if (drawn) return;
  drawn = true;
  const node = get(panel, 'emotepicker');
  showPicker(node, picker, O.gifSearch, {
    place: 'chat',
    hand: {
      pick,
      // The form takes the picker's place until it's saved or given up. A click elsewhere only hides both, and what was
      // filled in stays.
      add(mine) {
        picker.add(true);
        host().gifForm(get(node, 'gifform'), mine, () => leaveForm(node, picker));
      }
    },
    enter() {
      const what = picker.first();
      if (!what) return;
      pick(what);
      close();
    },
    close() {
      close();
      typed(panel).focus();
    }
  });
}
export function togglePicker(panel: HTMLElement): void {
  if (chat.get().picker) return close();
  drawPicker(panel);
  hideAc();
  show({ picker: true });
  openPicker(get(panel, 'emotepicker'), picker);
}
/** What else closes it: a press outside, and Escape in the panel, as a picked emote leaves the focus in the message. */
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
