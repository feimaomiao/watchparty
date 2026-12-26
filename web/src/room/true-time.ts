// Jellyfin starts a mid-movie encode on the keyframe before the piece asked for (-noaccurate_seek), so a piece holds an
// earlier moment than its place in the playlist says, by another amount after every restart. hls.js times a stream
// by the first piece it loads, and again by any piece 3 s or more off. The pieces say their real time (-copyts).
function mp4Boxes(dv: DataView, s: number, e: number, fn: (type: string, start: number, end: number) => void) {
  while (s + 8 <= e) {
    const sz = dv.getUint32(s);
    if (sz < 8 || s + sz > e) return;
    fn(String.fromCharCode(dv.getUint8(s + 4), dv.getUint8(s + 5), dv.getUint8(s + 6), dv.getUint8(s + 7)), s, s + sz);
    s += sz;
  }
}
export type Tracks = Map<number, number>;

export function pieceTracks(buf: ArrayBuffer): Tracks | null {
  const out: Tracks = new Map();
  try {
    const dv = new DataView(buf);
    mp4Boxes(dv, 0, dv.byteLength, function (t, s, e) {
      if (t !== 'moov') return;
      mp4Boxes(dv, s + 8, e, function (t2, s2, e2) {
        if (t2 !== 'trak') return;
        let id = 0,
          scale = 0;
        mp4Boxes(dv, s2 + 8, e2, function (t3, s3, e3) {
          if (t3 === 'tkhd') id = dv.getUint32(s3 + (dv.getUint8(s3 + 8) === 1 ? 28 : 20));
          if (t3 !== 'mdia') return;
          mp4Boxes(dv, s3 + 8, e3, function (t4, s4) {
            if (t4 === 'mdhd') scale = dv.getUint32(s4 + (dv.getUint8(s4 + 8) === 1 ? 28 : 20));
          });
        });
        if (!id || !scale) return;
        out.set(id, scale);
      });
    });
  } catch {
    return null;
  }
  return out.size ? out : null;
}
export function pieceTime(buf: ArrayBuffer, tracks: Tracks): number | null {
  let first: number | null = null;
  try {
    const dv = new DataView(buf);
    mp4Boxes(dv, 0, dv.byteLength, function (t, s, e) {
      if (t !== 'moof') return;
      mp4Boxes(dv, s + 8, e, function (t2, s2, e2) {
        if (t2 !== 'traf') return;
        let scale: number | undefined,
          at: number | null = null;
        mp4Boxes(dv, s2 + 8, e2, function (t3, s3) {
          if (t3 === 'tfhd') scale = tracks.get(dv.getUint32(s3 + 12));
          else if (t3 === 'tfdt')
            at =
              dv.getUint8(s3 + 8) === 1
                ? dv.getInt32(s3 + 12) * 4294967296 + dv.getUint32(s3 + 16) // (signed: AAC begins a frame before 0)
                : dv.getUint32(s3 + 12);
        });
        if (!scale || at == null) return;
        first = Math.min(first ?? Infinity, at / scale);
      });
    });
  } catch {
    return null;
  }
  return first;
}
// Jellyfin 12.0 to 12.4 cut the sound they convert at 0.5 s past the piece an encode begins with, the picture at its
// start: a load in that half second finds no sound there.
const LATE_SOUND_S = 1;
export const loadFrom = (at: number): number => Math.max(0, at - LATE_SOUND_S);

const PIECE_OFF_MAX_S = 30;
export function pieceStart(time: number | null, base: number, place: number): number | null {
  if (time == null || !isFinite(time) || !isFinite(place)) return null;
  const at = Math.max(0, time - (base || 0));
  return Math.abs(at - place) <= PIECE_OFF_MAX_S ? at : null;
}

interface Frag {
  sn: number | 'initSegment';
  playlistOffset: number;
  setStart(at: number): void;
}
interface Callbacks {
  onSuccess(res: { data: unknown }, stats: unknown, context: unknown, network: unknown): void;
}
interface Loader {
  load: (context: { frag?: Frag | null }, config: unknown, callbacks: Callbacks) => void;
}
export type LoaderClass = new (config: unknown) => Loader;

export function trueTimeLoader(Base: LoaderClass): LoaderClass {
  let tracks: Tracks | null = null,
    base = 0;
  function place(frag: Frag | null | undefined, data: unknown) {
    if (!frag || !(data instanceof ArrayBuffer)) return;
    if (frag.sn === 'initSegment') {
      tracks = pieceTracks(data);
      return;
    }
    if (!tracks) return;
    const time = pieceTime(data, tracks);
    if (frag.playlistOffset === 0) {
      if (time != null) base = Math.max(0, time);
      return;
    }
    const at = pieceStart(time, base, frag.playlistOffset);
    if (at != null) frag.setStart(at);
  }
  return class extends Base {
    constructor(config: unknown) {
      super(config);
      const load = this.load;
      this.load = (ctx, conf, cbs) =>
        load.call(this, ctx, conf, {
          ...cbs,
          onSuccess(res, stats, c, net) {
            try {
              place(ctx.frag, res.data);
            } catch {}
            cbs.onSuccess(res, stats, c, net);
          }
        });
    }
  };
}
