// An account picture being placed: a file the viewer picks, moved and zoomed in a circle, then saved as the small square
// that shows. The file itself never leaves the browser (nor where a phone's photo was taken, which is written in it).
import { clamp } from '../room/numbers.ts';
import { createStore, type Readable } from '../ui/store.ts';

export const PIC_PX = 256; // (the biggest face there is, a call's voice card, is 128 px on a 2x screen)
export const PIC_ZOOM = 4;

/** The part of `src` that shows: its square, in the picture's own pixels. */
export interface Placing<Src> {
  readonly src: Src;
  readonly zoom: number;
  readonly x: number;
  readonly y: number;
  readonly side: number;
}
export interface PictureState<Src> {
  readonly placing: Placing<Src> | null;
  /** On its way to the server. */
  readonly busy: boolean;
}
export interface PicturePlacer<Src> {
  readonly store: Readable<PictureState<Src>>;
  readonly pick: (file: Blob) => Promise<void>;
  /** How far the picture moves, in the circle's widths. */
  readonly move: (dx: number, dy: number) => void;
  readonly zoom: (to: number) => void;
  readonly drop: () => void;
  /** Saves the square, as a JPEG; null: no picture again. */
  readonly save: (jpeg: Blob | null) => Promise<void>;
}

/** The square of a w x h picture around (x, y), 1/zoom of its short side, kept inside it. */
export function cropSquare(
  w: number,
  h: number,
  zoom: number,
  x: number,
  y: number
): Record<'x' | 'y' | 'side', number> {
  const side = Math.min(w, h) / Math.max(1, zoom || 1),
    half = side / 2;
  return { x: clamp(x, half, w - half) - half, y: clamp(y, half, h - half) - half, side };
}

export function createPlacer<Src extends { readonly width: number; readonly height: number }>({
  open,
  send,
  say
}: {
  open: (file: Blob) => Promise<Src>;
  send: (jpeg: Blob | null) => Promise<boolean>;
  say: (note: string) => void;
}): PicturePlacer<Src> {
  const store = createStore<PictureState<Src>>({ placing: null, busy: false });
  let picks = 0; // the last file picked wins, however slowly an earlier one opens

  function place(src: Src, zoom: number, midX: number, midY: number) {
    const { x, y, side } = cropSquare(src.width, src.height, zoom, midX, midY);
    store.set({ placing: { src, zoom, x, y, side } });
  }
  function drop() {
    picks++;
    store.set({ placing: null });
  }
  return {
    store,
    drop,
    async pick(file) {
      const my = ++picks;
      try {
        const src = await open(file);
        if (my !== picks) return;
        say('');
        place(src, 1, src.width / 2, src.height / 2);
      } catch {
        if (my === picks) say("This browser can't open that file as a picture. Try a JPEG or a PNG.");
      }
    },
    move(dx, dy) {
      const p = store.get().placing;
      if (p) place(p.src, p.zoom, p.x + p.side * (0.5 - dx), p.y + p.side * (0.5 - dy));
    },
    zoom(to) {
      const p = store.get().placing;
      if (p) place(p.src, clamp(to, 1, PIC_ZOOM), p.x + p.side / 2, p.y + p.side / 2);
    },
    async save(jpeg) {
      if (store.get().busy) return;
      store.set({ busy: true });
      const saved = await send(jpeg);
      store.set({ busy: false });
      if (saved) drop();
    }
  };
}
