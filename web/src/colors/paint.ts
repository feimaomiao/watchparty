import type { Theme } from '../shared/protocol.gen.ts';
import { themeVars } from './math.ts';

export interface Paint {
  readonly show: (theme: Theme | null) => void;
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
