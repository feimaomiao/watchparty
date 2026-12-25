// What the page is drawn in: the room's theme, or on the homepage the featured room's. One being picked is shown on this
// page only, and wins until it is over. 'wp-theme' on window says that it changed: the call's video tab, a document of
// its own, takes the colors from <html> then (callview/video-tab.ts popTheme).
import type { Theme } from '../shared/protocol.gen.ts';
import { themeVars } from './math.ts';

export interface Paint {
  /** null: the default colors. */
  readonly show: (theme: Theme | null) => void;
  /** undefined: nothing is being picked any more. */
  readonly preview: (theme: Theme | null | undefined) => void;
}
export function createPaint(root: Pick<HTMLElement, 'style'>, said: () => void): Paint {
  let now: Theme | null = null,
    picking: Theme | null | undefined;
  function paint() {
    const vars = themeVars(picking === undefined ? now : picking);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    said();
  }
  return {
    show(theme) {
      now = theme;
      paint();
    },
    preview(theme) {
      picking = theme;
      paint();
    }
  };
}
