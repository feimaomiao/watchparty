/* The room's colors: an accent and a background, everyone's in the room (its meta's `theme`). What the page is drawn in,
 * and the Colors block that picks them in Settings, This room (New room has one of its own); and light or dark (Settings,
 * Appearance). A part of room.ts: room.html loads it after room-home.js. Its modules are in colors/.
 */
import { createBlock } from './colors/block.ts';
import { Colors } from './colors/colors.tsx';
import { keptColors, leastUsedAccent, themeColors, themeWith } from './colors/math.ts';
import { createMode } from './colors/mode.ts';
import { Mode } from './colors/mode-view.tsx';
import { createPaint } from './colors/paint.ts';
import { roomApp } from './room/app.ts';
import { el } from './room/dom.ts';
import type { Theme } from './shared/protocol.gen.ts';
import { mount } from './ui/page.tsx';

const R = roomApp();
const paint = createPaint(document.documentElement, () => window.dispatchEvent(new CustomEvent('wp-theme')));

// This room's: one block for the page's life, following what the room has. A color picked shows at once, and stays while
// the server answers (it says nothing to one that changes nothing). One picked while the room can't be reached is not
// kept for later: others may have picked since.
const block = createBlock(null, paint.preview, theme => {
  const sent = R.sendChange({ type: 'room-meta', theme });
  if (sent) paint.show(theme);
  paint.preview(undefined);
  return sent;
});
mount(el('wp-roomcolors'), <Colors block={block} />);
window.addEventListener('wp-settings', e => {
  if (!e.detail.open || e.detail.part !== 'room') block.end();
});
function showTheme(theme: Theme | null | undefined) {
  block.set(theme ?? null);
  paint.show(theme ?? null);
}

const mode = createMode(R, () => window.dispatchEvent(new CustomEvent('wp-mode')));
window.addEventListener('storage', mode.read);
mount(el('wp-mode'), <Mode mode={mode} />);

/** A block of its own for New room, until that is a view too (room-home.js): its node, for the form to put in. */
function colorsBlock(
  theme: Theme | null,
  onPreview: (theme: Theme | null | undefined) => void,
  onPick: (theme: Theme | null) => void
) {
  const its = createBlock(theme, onPreview, picked => {
      onPick(picked);
      return true;
    }),
    node = document.createElement('div');
  mount(node, <Colors block={its} />);
  return { el: node, end: its.end, get: () => its.store.get().theme };
}

Object.assign(R, {
  colorsBlock,
  themeWith,
  leastUsedAccent,
  showTheme,
  /** The default colors, whatever was shown or being picked (the sign-in). */
  resetTheme() {
    block.end();
    showTheme(null);
  },
  previewTheme: paint.preview,
  themeColors,
  keptColors
});
R.ready('colors');
