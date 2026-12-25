// The Colors block, in Settings (This room) and in New room: the theme it has, and the color being picked in it. Each
// color is put into the theme as it is by then, so two people changing one each keep both, unless they do it at the same
// instant.
import type { Theme } from '../shared/protocol.gen.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { accentOf, rgbHex, sameTheme, themeColors, themeWith } from './math.ts';

export type Key = keyof Theme;
export interface BlockState {
  readonly theme: Theme | null;
  /** The field whose color is being picked, and the color it is at. */
  readonly picking: { readonly key: Key; readonly hex: string } | null;
  /** What the two fields were given: what a browser's picker starts from. Any other color in one is the viewer's. */
  readonly given: { readonly accent: string; readonly bg: string };
}
export interface Block {
  readonly store: Readable<BlockState>;
  /** What the room has now: somebody else may have changed it. */
  readonly set: (theme: Theme | null) => void;
  /** Gives up a color being picked, for when the block goes out of sight. */
  readonly end: () => void;
  readonly drag: (key: Key, hex: string) => void;
  /** '': none, the default. */
  readonly pick: (key: Key, hex: string) => void;
  /** A field's picker closed at a color. */
  readonly close: (key: Key, hex: string) => void;
  /** The keyboard came into a field, whose picker may be open, or left it. */
  readonly enter: (key: Key) => void;
  readonly leave: (key: Key) => void;
}

const LEFT_MS = 250; // a picker closed by a click elsewhere: its `change` may come after the field was left

/** The theme with the color being picked in it. */
export const shownTheme = ({ theme, picking }: BlockState): Theme | null =>
  picking ? themeWith(theme, picking.key, picking.hex) : theme;

/** (the background's picker starts from the dark page's: that is what a pick is held to) */
const colorsOf = (theme: Theme | null): BlockState['given'] => ({
  accent: accentOf(theme),
  bg: theme?.bg || rgbHex(themeColors(theme).base)
});

export function createBlock(
  theme: Theme | null,
  /** While a color is being picked; undefined: that ended without one. */
  onPreview: (theme: Theme | null | undefined) => void,
  /** One is picked. `false`: that couldn't be done, and the block keeps the theme it had. */
  onPick: (theme: Theme | null) => boolean
): Block {
  const store = createStore<BlockState>({ theme, picking: null, given: colorsOf(theme) });
  let entered: Key | null = null,
    leaving: ReturnType<typeof setTimeout> | undefined;

  /** `force`: a field in use follows too: its color is picked, or given up. */
  function show(change: Partial<BlockState>, force?: boolean) {
    const now = { ...store.get(), ...change },
      t = shownTheme(now),
      fresh = colorsOf(t),
      inUse = (key: Key) => !force && (key === now.picking?.key || key === entered);
    store.set({
      ...change,
      given: { accent: inUse('accent') ? now.given.accent : fresh.accent, bg: inUse('bg') ? now.given.bg : fresh.bg }
    });
    if (now.picking) onPreview(t);
  }
  function end() {
    clearTimeout(leaving);
    const was = store.get().picking;
    show({ picking: null }, true);
    if (was) onPreview(undefined);
  }
  function pick(key: Key, hex: string) {
    const had = store.get().theme,
      next = themeWith(had, key, hex);
    if (sameTheme(next, had)) return end();
    clearTimeout(leaving);
    show({ picking: null, theme: onPick(next) ? next : had }, true);
  }
  return {
    store,
    end,
    pick,
    set: t => show({ theme: t }),
    drag(key, hex) {
      clearTimeout(leaving);
      show({ picking: { key, hex } });
    },
    close(key, hex) {
      if (hex === store.get().given[key]) end();
      else pick(key, hex);
    },
    enter(key) {
      entered = key;
    },
    leave(key) {
      entered = null;
      if (store.get().picking?.key !== key) return show({}); // (what changed while it was in use)
      clearTimeout(leaving);
      leaving = setTimeout(end, LEFT_MS);
    }
  };
}
