// The camera's size, for the links and for call photos, and which of its frames becomes a photo.

// The camera's capture height: 720p, raised to 1080p while some link is being sent 'full' and
// dropped back CAPTURE_HOLD_MS after the last one (a pure-call viewer resizing a window or
// rotating speakers doesn't make the camera flap). fullAt = when a link last wanted 'full'.
const CAPTURE_HOLD_MS = 30000;
// ...and while call photos are on for everyone (2026-10-13): a photo is then a frame the camera
// already delivers -- no restart, so no black frames to wait out and no flash when it goes back.
// Every link still gets its own tier (encodingFor scales down from the camera's height), so only
// this machine pays for it -- not while its movie is under pressure. A camera that goes beyond
// 1080p is still raised for the photo itself (capturePhoto).
export function holdForPhotos(photos: boolean, members: Shooter[], pressure: number): boolean {
  return photos && photosAllOn(members) && !(pressure > 0);
}
export function captureTarget(
  anyFull: boolean,
  fullAt: number | null,
  now: number
): { h: number; fullAt: number | null } {
  if (anyFull) return { h: 1080, fullAt: now };
  return { h: now - (fullAt ?? -Infinity) < CAPTURE_HOLD_MS ? 1080 : 720, fullAt: fullAt ?? null };
}

// A photo's size: the biggest picture the camera offers at the stream's CURRENT aspect ratio
// (so the call's picture doesn't flip to 4:3 for a moment), at most max (4K). null when the
// camera can't do meaningfully better than what it's already sending (or doesn't say).
// cur = track.getSettings(); caps = track.getCapabilities().
export interface Size {
  w: number;
  h: number;
}
type Current = Pick<MediaTrackSettings, 'width' | 'height'> | null;
type Offers = Pick<MediaTrackCapabilities, 'width' | 'height'> | null;
export function photoSize(cur: Current, caps: Offers, max: Size): Size | null {
  const width = cur?.width ?? 0,
    height = cur?.height ?? 0,
    cw = caps?.width?.max ?? 0,
    ch = caps?.height?.max ?? 0;
  if (!(width > 0) || !(height > 0) || !(cw > 0) || !(ch > 0)) return null;
  const aspect = width / height;
  let h = Math.min(ch, max.h, cw / aspect, max.w / aspect);
  h = Math.floor(h / 2) * 2;
  const w = Math.floor((h * aspect) / 2) * 2;
  if (h <= height * 1.05) return null;
  return { w, h };
}
// Whether a camera asked for 1080p (want) isn't there, though it could be. Chrome says yes to a new
// size and leaves the camera as it was while another page has it too, and goes on leaving it so once
// that page lets go, until it is asked again (checked 2026-12-23). So it is: CAPTURE_AGAIN_MS after
// each ask that changed nothing, then no more (a camera may have its reasons, and each ask can
// restart it). cur, caps: as photoSize.
export const CAPTURE_AGAIN_MS: readonly number[] = [2000, 4000, 8000, 16000, 32000];
export function captureShort(want: number, cur: Current, caps: Offers): boolean {
  if (want < 1080 || !cur || Math.min(cur.width ?? 0, cur.height ?? 0) >= 1080) return false;
  return !!photoSize(cur, caps, { w: 1920, h: 1920 });
}
// Which frame becomes the photo (2026-10-12: photos came out all black). A camera restarted at
// a bigger size first sends black frames, then dark ones while its exposure settles, and the
// first frame of the new size used to be taken. Now: a frame of about the wanted size (sized)
// that isn't black, once its brightness has settled (within STILL.steady of the frame before)
// or STILL.settleMs after the size arrived; past STILL.maxMs, whatever the camera gives.
// luma: the frame's mean brightness 0..255, null where it can't be measured (taken as fine).
export const STILL = { black: 12, steady: 0.08, settleMs: 1500, maxMs: 4000 } as const;
export interface Looking {
  t0: number; // when the looking began
  sizedAt: number | null; // when a frame of the wanted size first came
  luma: number | null; // the last frame's
}
export function stillPick(
  was: Looking | null,
  sized: boolean,
  luma: number | null,
  now: number
): { st: Looking; take: boolean } {
  const st = was ?? { t0: now, sizedAt: null, luma: null };
  const sizedAt = st.sizedAt ?? (sized ? now : null);
  let take = now - st.t0 >= STILL.maxMs;
  if (!take && sized) {
    if (luma === null) take = true;
    else if (luma >= STILL.black) {
      take =
        (st.luma !== null && Math.abs(luma - st.luma) <= Math.max(3, STILL.steady * st.luma)) ||
        now - (sizedAt ?? now) >= STILL.settleMs;
    }
  }
  return { st: { t0: st.t0, sizedAt, luma }, take };
}

// Everyone in the call (at least two people, grace included) has call photos on.
interface Shooter {
  photos?: boolean;
}
export function photosAllOn(members: Shooter[] | null | undefined): boolean {
  return !!members && members.length >= 2 && members.every(m => m.photos === true);
}
