import type { Theme } from '../shared/protocol.gen.ts';
import { createStore, type Readable } from '../ui/store.ts';
import { accentOf, rgbHex, sameTheme, themeColors, themeWith } from './math.ts';

export type Key = keyof Theme;
export interface BlockState {
  readonly theme: Theme | null;
  readonly picking: { readonly key: Key; readonly hex: string } | null;
  readonly given: { readonly accent: string; readonly bg: string };
}
export interface Block {
  readonly store: Readable<BlockState>;
  readonly set: (theme: Theme | null) => void;
  readonly end: () => void;
  readonly drag: (key: Key, hex: string) => void;
  readonly pick: (key: Key, hex: string) => void;
  readonly close: (key: Key, hex: string) => void;
  readonly enter: (key: Key) => void;
  readonly leave: (key: Key) => void;
}

const LEFT_MS = 250; // a picker closed by a click elsewhere: its `change` may come after the field was left

export const shownTheme = ({ theme, picking }: BlockState): Theme | null =>
  picking ? themeWith(theme, picking.key, picking.hex) : theme;

const colorsOf = (theme: Theme | null): BlockState['given'] => ({
  accent: accentOf(theme),
  bg: theme?.bg || rgbHex(themeColors(theme).base)
});

export function createBlock(
  theme: Theme | null,
  onPreview: (theme: Theme | null | undefined) => void,
  onPick: (theme: Theme | null) => boolean
): Block {
  const store = createStore<BlockState>({ theme, picking: null, given: colorsOf(theme) });
  let entered: Key | null = null,
    leaving: ReturnType<typeof setTimeout> | undefined;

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
      if (store.get().picking?.key !== key) return show({});
      clearTimeout(leaving);
      leaving = setTimeout(end, LEFT_MS);
    }
  };
}
