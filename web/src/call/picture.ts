const CAPTURE_HOLD_MS = 30000;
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
// Chrome says yes to a new size and leaves the camera as it was while another page has it too, and until it is
// asked again after that page lets go (checked 2026-12-23).
export const CAPTURE_AGAIN_MS: readonly number[] = [2000, 4000, 8000, 16000, 32000];
export function captureShort(want: number, cur: Current, caps: Offers): boolean {
  if (want < 1080 || !cur || Math.min(cur.width ?? 0, cur.height ?? 0) >= 1080) return false;
  return !!photoSize(cur, caps, { w: 1920, h: 1920 });
}
// A camera restarted at a bigger size first sends black frames, then dark ones while its exposure settles.
export const STILL = { black: 12, steady: 0.08, settleMs: 1500, maxMs: 4000 } as const;
export interface Looking {
  t0: number;
  sizedAt: number | null;
  luma: number | null;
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

interface Shooter {
  photos?: boolean;
}
export function photosAllOn(members: Shooter[] | null | undefined): boolean {
  return !!members && members.length >= 2 && members.every(m => m.photos === true);
}
