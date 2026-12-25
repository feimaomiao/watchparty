// A picture's file on a canvas, and the square of it that is kept.
import { PIC_PX, PIC_ZOOM, type Placing } from './picture.ts';

const LONGEST = 8192; // what a canvas can be, on a phone too
const GROUND = '#23232c'; // (a JPEG has no see-through: the faces' own ground)

function pen(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = canvas.getContext('2d');
  if (!g) throw new Error('no canvas');
  g.imageSmoothingQuality = 'high';
  return g;
}
/** At the size its closest zoom needs: a phone's 48 MP would be drawn again at every step. */
export async function openPicture(file: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file),
    img = new Image();
  try {
    await new Promise((loaded, failed) => {
      img.onload = loaded;
      img.onerror = failed;
      img.src = url;
    });
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) throw new Error('an empty picture');
    const k = Math.min(1, (PIC_PX * PIC_ZOOM) / Math.min(w, h), LONGEST / Math.max(w, h)),
      canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * k));
    canvas.height = Math.max(1, Math.round(h * k));
    const g = pen(canvas);
    g.fillStyle = GROUND;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export function drawSquare(on: HTMLCanvasElement, { src, x, y, side }: Placing<HTMLCanvasElement>): void {
  pen(on).drawImage(src, x, y, side, side, 0, 0, PIC_PX, PIC_PX);
}
export const jpegOf = (canvas: HTMLCanvasElement): Promise<Blob | null> =>
  new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.9));
