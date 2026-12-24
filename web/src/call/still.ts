// One lit, settled frame of the camera, as a JPEG: a call photo.
import type { CallCore } from './app.ts';
import type { Looking, Size } from './picture.ts';

export interface Still {
  blob: Blob;
  w: number;
  h: number;
}
export type Shot = Still & {
  dark: boolean; // the camera never gave a lit frame in time
};

function delay(ms: number): Promise<void> {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

// One frame of the track -> JPEG, the first one stillPick takes (want: the size the camera was
// just raised to, if it was). ImageCapture where there is one (Chrome); else an offscreen
// <video> (WebKit), kept inside a .wp-float so movieVideo() never mistakes it for the movie.
// A dark ImageCapture result gets one more try through the <video> (grabFrame itself may be what
// hands back black), and the brighter of the two is kept.
export function grabStill(
  { STILL, stillPick }: Pick<CallCore, 'STILL' | 'stillPick'>,
  vt: MediaStreamTrack,
  want: Size | null
): Promise<Shot> {
  let pick: Looking | null = null;
  const lastLuma = () => pick?.luma ?? null;
  const take = function (h: number, src: CanvasImageSource) {
    const r = stillPick(pick, !want || h >= want.h * 0.95, frameLuma(src), Date.now());
    pick = r.st;
    return r.take;
  };
  const done = function (still: Still): Shot {
    const luma = lastLuma();
    return { ...still, dark: luma !== null && luma < STILL.black };
  };
  const viaVideo = function (): Promise<Shot> {
    const box = document.createElement('div');
    box.className = 'wp-float';
    box.style.cssText =
      'position:fixed;left:-10000px;top:0;width:4px;height:4px;overflow:hidden;opacity:0;pointer-events:none';
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.autoplay = true;
    box.appendChild(v);
    document.body.appendChild(box);
    v.srcObject = new MediaStream([vt]);
    v.play().then(null, function () {});
    const t0 = Date.now();
    pick = null;
    const wait = function (): Promise<void> {
      if (v.videoWidth > 0 && take(v.videoHeight, v)) return Promise.resolve();
      if (!(v.videoWidth > 0) && Date.now() - t0 > STILL.maxMs) return Promise.reject(new Error('no frame'));
      return delay(80).then(wait);
    };
    return wait()
      .then(function () {
        return encodeStill(v, v.videoWidth, v.videoHeight);
      })
      .then(
        function (still) {
          box.remove();
          return done(still);
        },
        function (e: unknown) {
          box.remove();
          throw e;
        }
      );
  };
  const ic = imageCapture(vt);
  if (!ic) return viaVideo();
  const once = function (): Promise<Shot> {
    return ic.grabFrame().then(function (bmp) {
      if (!take(bmp.height, bmp)) {
        bmp.close();
        return delay(80).then(once);
      }
      return encodeStill(bmp, bmp.width, bmp.height).then(function (still) {
        bmp.close();
        return done(still);
      });
    });
  };
  return once().then(function (shot) {
    if (!shot.dark) return shot;
    const luma = lastLuma() ?? 0;
    return viaVideo().then(
      function (v) {
        return !v.dark || (lastLuma() ?? 0) > luma ? v : shot;
      },
      function () {
        return shot;
      }
    );
  }, viaVideo);
}
function imageCapture(vt: MediaStreamTrack): ImageCapture | null {
  if (typeof ImageCapture !== 'function') return null;
  try {
    const ic = new ImageCapture(vt);
    return 'grabFrame' in ic ? ic : null;
  } catch {
    return null;
  }
}

// Mean brightness (0..255) of a frame, from a 32x18 copy; null if it can't be read.
let lumaCanvas: HTMLCanvasElement | null = null;
function frameLuma(src: CanvasImageSource): number | null {
  try {
    if (!lumaCanvas) {
      lumaCanvas = document.createElement('canvas');
      lumaCanvas.width = 32;
      lumaCanvas.height = 18;
    }
    const g = lumaCanvas.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(src, 0, 0, 32, 18);
    const d = g.getImageData(0, 0, 32, 18).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4)
      sum += 0.2126 * (d[i] ?? 0) + 0.7152 * (d[i + 1] ?? 0) + 0.0722 * (d[i + 2] ?? 0);
    return sum / (d.length / 4);
  } catch {
    return null;
  }
}
function encodeStill(src: CanvasImageSource, w: number, h: number): Promise<Still> {
  return new Promise(function (resolve, reject) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (!g) throw new Error('no canvas');
    g.drawImage(src, 0, 0, w, h);
    c.toBlob(
      function (blob) {
        if (blob) resolve({ blob, w, h });
        else reject(new Error('encode'));
      },
      'image/jpeg',
      0.92
    );
  });
}
