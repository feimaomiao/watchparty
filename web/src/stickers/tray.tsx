// The sticker tray (the dock's Stickers button): the picker (picker/) whose cells are dragged onto the picture, or stuck
// in its middle by a click or a key.
import { dockStore } from '../callview/dock-store.ts';
import { drawDock, toggleCallMenu } from '../callview/dock.ts';
import { state } from '../overlay/page/core.ts';
import { renderDockLook } from '../overlay/page/dock-hide.ts';
import { contain } from '../overlay/page/float.ts';
import { gifSearch } from '../overlay/page/gif-search.ts';
import { trayPicker } from '../overlay/page/to-pick.ts';
import { FLOAT_MARGIN } from '../overlay/places.ts';
import { openPicker, Picker, type PickerPlace } from '../picker/picker.tsx';
import type { What as Picked } from '../picker/sections.ts';
import { mount } from '../ui/page.tsx';
import type { What } from './board.ts';
import { dropLostDrag, startStickDrag } from './drag.ts';
import { dropSticker } from './drop.ts';
import { placeBeside } from './place-tray.ts';

/** Made at its first need. */
let tray: HTMLElement | null = null;

const dockButton = (): HTMLElement | null => state.dock?.querySelector<HTMLElement>('[data-wp="stickbtn"]') ?? null;

/** The sticker that is made of a cell. */
function stickerOf(what: Picked): What {
  if ('gif' in what) return 'kind' in what.gif ? { gif: what.gif } : { e: what.gif.name };
  return { e: 'emote' in what ? what.emote : 'emoticon' in what ? what.emoticon.char : what.glyph };
}

const HERE: PickerPlace = {
  place: 'tray',
  hand: {
    pick: what => dropSticker(stickerOf(what), 0.5, 0.5, 1, null),
    drag: (e, what, cell) => startStickDrag(e, stickerOf(what), cell),
    drawn: dropLostDrag
  },
  close() {
    toggleTray(false);
    dockButton()?.focus();
  }
};

function ensureTray(): HTMLElement {
  if (tray) return tray;
  const el = (tray = document.createElement('div'));
  el.className = 'wp-stktray wp-dark';
  el.style.display = 'none';
  contain(el, '.wp-emote-scroll');
  document.body.appendChild(el);
  mount(el, <Picker model={trayPicker} gifs={gifSearch} at={HERE} />); // (nothing in it until it opens)
  document.addEventListener('mousedown', function (e) {
    const at = e.target instanceof Node ? e.target : null;
    if (dockStore.get().tray && !state.stkDrag && !el.contains(at) && !dockButton()?.contains(at)) toggleTray(false);
  });
  return el;
}
export function toggleTray(open = !dockStore.get().tray): void {
  const el = ensureTray();
  el.style.display = open ? '' : 'none';
  drawDock({ tray: open });
  if (open) {
    toggleCallMenu(false);
    openPicker(el, trayPicker);
    placeTray();
  }
  renderDockLook();
}
export function placeTray(): void {
  const { dock } = state;
  if (!tray || !dock || !dockStore.get().tray) return;
  const { left, top } = placeBeside(
    dock.getBoundingClientRect(),
    { width: tray.offsetWidth, height: tray.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight },
    FLOAT_MARGIN
  );
  tray.style.left = left + 'px';
  tray.style.top = top + 'px';
}
