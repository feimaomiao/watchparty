// The sticker tray (the dock's Stickers button): the picker (picker/) whose cells are dragged onto the picture, or stuck
// in its middle by a click or a key.
import { createPicker, type PickerModel } from '../picker/model.ts';
import { openPicker, showPicker } from '../picker/picker.tsx';
import { toPick, type What as Picked } from '../picker/sections.ts';
import type { What } from './board.ts';
import { dropLostDrag, startStickDrag } from './drag.ts';
import { dropSticker } from './drop.ts';
import { O, state } from './from-overlay.ts';
import { placeBeside } from './place-tray.ts';

/** The tray, made at its first need. */
let tray: { el: HTMLElement; model: PickerModel } | null = null;

const dockButton = (): HTMLElement | null => state.dock?.querySelector<HTMLElement>('[data-wp="stickbtn"]') ?? null;

/** The sticker that is made of a cell. */
function stickerOf(what: Picked): What {
  if ('gif' in what) return 'kind' in what.gif ? { gif: what.gif } : { e: what.gif.name };
  return { e: 'emote' in what ? what.emote : 'emoticon' in what ? what.emoticon.char : what.glyph };
}

function ensureTray(): { el: HTMLElement; model: PickerModel } {
  if (tray) return tray;
  const el = document.createElement('div'),
    model = createPicker(() => toPick(state, true), O.gifSearch.store, true);
  el.className = 'wp-stktray wp-dark';
  el.style.display = 'none';
  O.contain(el, '.wp-emote-scroll');
  document.body.appendChild(el);
  state.tray = el;
  showPicker(el, model, O.gifSearch, {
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
  });
  document.addEventListener('mousedown', function (e) {
    const at = e.target instanceof Node ? e.target : null;
    if (el.style.display !== 'none' && !state.stkDrag && !el.contains(at) && !dockButton()?.contains(at))
      toggleTray(false);
  });
  return (tray = { el, model });
}
export function toggleTray(force?: boolean): void {
  const { el, model } = ensureTray(),
    open = force ?? el.style.display === 'none',
    b = dockButton();
  el.style.display = open ? '' : 'none';
  b?.setAttribute('aria-expanded', open ? 'true' : 'false');
  b?.classList.toggle('wp-cb--on', open);
  if (open) {
    O.toggleCallMenu(false);
    openPicker(el, model);
    placeTray();
  }
  O.renderDockLook();
}
export function placeTray(): void {
  const { tray: el, dock } = state;
  if (!el || !dock || el.style.display === 'none') return;
  const { left, top } = placeBeside(
    dock.getBoundingClientRect(),
    { width: el.offsetWidth, height: el.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight },
    O.FLOAT_MARGIN
  );
  el.style.left = left + 'px';
  el.style.top = top + 'px';
}
export function trayChanged(): void {
  tray?.model.look();
}
