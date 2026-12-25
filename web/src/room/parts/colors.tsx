/* The room's colors: an accent and a background, everyone's in the room (its meta's `theme`). What the page is drawn in,
 * and the Colors block that picks them in Settings, This room (New room has one of its own: home/create.ts); and light
 * or dark (Settings, Appearance). Its modules are in colors/. */
import { createBlock } from '../../colors/block.ts';
import { Colors } from '../../colors/colors.tsx';
import { keptColors, themeColors } from '../../colors/math.ts';
import { createMode } from '../../colors/mode.ts';
import { Mode } from '../../colors/mode-view.tsx';
import { createPaint } from '../../colors/paint.ts';
import type { Part, RoomColors } from '../app.ts';
import { el } from '../dom.ts';
import { pref, setPref } from '../page/prefs.ts';
import { sendChange } from '../page/wire.ts';
import type { Theme } from '../../shared/protocol.gen.ts';
import { mount } from '../../ui/page.tsx';

/** They go in Settings, which home.tsx draws. */
export function createColors(): Part<RoomColors> {
  const paint = createPaint(document.documentElement, () => window.dispatchEvent(new CustomEvent('wp-theme')));

  // This room's: one block for the page's life, following what the room has. A color picked shows at once, and stays while
  // the server answers (it says nothing to one that changes nothing). One picked while the room can't be reached is not
  // kept for later: others may have picked since.
  const block = createBlock(null, paint.preview, theme => {
    const sent = sendChange({ type: 'room-meta', theme });
    if (sent) paint.show(theme);
    paint.preview(undefined);
    return sent;
  });
  function showTheme(theme: Theme | null | undefined) {
    block.set(theme ?? null);
    paint.show(theme ?? null);
  }
  const mode = createMode({ pref, setPref }, () => window.dispatchEvent(new CustomEvent('wp-mode')));
  return {
    on: {
      showTheme,
      resetTheme() {
        block.end();
        showTheme(null);
      },
      previewTheme: paint.preview,
      themeColors,
      keptColors
    },
    draw() {
      mount(el('wp-roomcolors'), <Colors block={block} />);
      window.addEventListener('wp-settings', e => {
        if (!e.detail.open || e.detail.part !== 'room') block.end();
      });
      window.addEventListener('storage', mode.read);
      mount(el('wp-mode'), <Mode mode={mode} />);
    }
  };
}
