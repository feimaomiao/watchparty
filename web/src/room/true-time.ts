// -- a Jellyfin stream on the item's own time (2026-12-15) --
// Jellyfin starts a mid-movie encode on the keyframe before the piece asked for (-noaccurate_seek),
// so a piece holds an earlier moment than its place in the playlist says (by 0 to ~10 s), and by
// another amount after every restart (a jump out of what it has encoded). hls.js times a stream by
// the first piece it loads, set at that piece's playlist place, and again by any piece 3 s or more
// off: the picture and sound ran late (1 to 8 s, the subtitles on time), and pieces of two encodes
// left holes between them. Its pieces do say their real time (-copyts), so the loader reads it and
// puts each piece there before hls.js times it: nothing is ever off.
function mp4Boxes(dv: DataView, s: number, e: number, fn: (type: string, start: number, end: number) => void) {
  while (s + 8 <= e) {
    const sz = dv.getUint32(s);
    if (sz < 8 || s + sz > e) return;
    fn(String.fromCharCode(dv.getUint8(s + 4), dv.getUint8(s + 5), dv.getUint8(s + 6), dv.getUint8(s + 7)), s, s + sz);
    s += sz;
  }
}
/** By a track's id: its clock, units per second. */
export type Tracks = Map<number, number>;

// an fMP4 stream's init -> its tracks; null: not one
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
// when a piece begins, s, by its own clock: the first tfdt of its sound or its picture, whichever is
// earlier (what hls.js times by). null: can't tell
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
// Where a stream loads from, to play from `at`. Jellyfin 12.0 to 12.4 cut the sound they convert at 0.5 s past
// the piece an encode begins with, the picture at its start (no -noaccurate_seek: 10.11 has it, 12.5 again): a load
// in that half second found no sound there, asked for the piece before, which is another encode, and stood in
// the hole between them for good (2026-12-24). From a second earlier the piece before comes first, where it is needed,
// and the rest out of its encode.
const LATE_SOUND_S = 1;
export const loadFrom = (at: number): number => Math.max(0, at - LATE_SOUND_S);

// Where a piece goes on the item's time. time: its own (pieceTime); base: the item's own start (the
// first piece's time, when that one was loaded: some files don't begin at 0); place: the playlist's.
// null: leave it to hls.js (no time read, or one too far off to be the keyframe before).
const PIECE_OFF_MAX_S = 30;
export function pieceStart(time: number | null, base: number, place: number): number | null {
  if (time == null || !isFinite(time) || !isFinite(place)) return null;
  const at = Math.max(0, time - (base || 0));
  return Math.abs(at - place) <= PIECE_OFF_MAX_S ? at : null;
}

// hls.js's loader, as far as this needs it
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

// hls.js's own loader (an fLoader for one stream), with each piece put at its real time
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
      return; // the item's first piece is at 0 whatever its clock says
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
            } catch {} // (as hls.js would have it)
            cbs.onSuccess(res, stats, c, net);
          }
        });
    }
  };
}
