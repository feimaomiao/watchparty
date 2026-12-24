import type { DeviceProfile } from '../shared/jellyfin.ts';

// Smaller: the cap (the whole file's bitrate: Jellyfin keeps 384k of it for sound, so 5e6 is
// 4.6 Mbps of picture) and the width. A file under SMALL_MIN_OVER x the cap comes down as is:
// re-encoding it would save under a quarter (the 5.7 Mbps H.264 episodes) and cost quality.
export const SMALL_BPS = 5e6,
  SMALL_WIDTH = 1920,
  SMALL_MIN_OVER = 1.33;

/** The bitrate a copy is held to, and the picture's width at it. */
export interface Cap {
  bps: number;
  width: number;
}
/** What was picked: 'auto', 0 (the original) or a level, bits/s. */
export type Level = 'auto' | number;
export type Quality = 'small' | 'full';

// fallbackProfile's device profile with its HLS target swapped for a progressive mp4 (same codecs),
// so the server answers "direct play" or gives a single-file conversion URL.
// Context must stay Streaming: PlaybackInfo ignores Static transcoding profiles.
// cap {bps, width} (capFor): Smaller; a codec profile with no codec applies the width to every
// codec (production 2026-10-18: MaxWidth=1920 on the conversion URL, 4K sources included)
export function downloadProfile(profile: DeviceProfile, cap?: Cap | null): DeviceProfile {
  const p = { ...profile },
    src = p.TranscodingProfiles[0];
  p.TranscodingProfiles = [
    {
      Container: 'mp4',
      Type: 'Video',
      Context: 'Streaming',
      Protocol: 'http',
      VideoCodec: src.VideoCodec,
      AudioCodec: src.AudioCodec,
      MaxAudioChannels: src.MaxAudioChannels
    }
  ];
  p.MaxStreamingBitrate = p.MaxStaticBitrate = cap ? cap.bps : 1e9; // 1e9: never shrink the picture for bitrate
  if (cap)
    p.CodecProfiles = p.CodecProfiles.concat([
      {
        Type: 'Video',
        Conditions: [{ Condition: 'LessThanEqual', Property: 'Width', Value: String(cap.width), IsRequired: false }]
      }
    ]);
  return p;
}
// the cap for a download at this quality ('small' | 'full'), or null: none for the original
// quality, nor for a file (sourceBps: its whole bitrate, 0 = unknown) already near the cap, nor
// when resuming (a stopped original of it is kept: a capped plan would start over without it)
export function capFor(quality: Quality, sourceBps: number | undefined, bps: number, resuming: boolean): Cap | null {
  if (quality !== 'small' || resuming || (sourceBps && sourceBps <= bps * SMALL_MIN_OVER)) return null;
  return { bps: bps, width: levelWidth(bps) };
}
// the picture's width at a level: 1080p from 4 Mbps (SMALL_WIDTH), 720p below (a 2-3 Mbps 1080p looks
// worse than a 720p at the same rate), the source's own from 20 Mbps (a 4K movie stays 4K)
export function levelWidth(bps: number): number {
  return bps >= 20e6 ? 3840 : bps >= 4e6 ? SMALL_WIDTH : 1280;
}
// wp_lc_quality (a room setting) -> 'auto' (the default), 0 (the original) or a level, bits/s. Before
// 2026-12-11 'small' (Smaller: 5 Mbps, then the default; now Auto, which is 5 Mbps on a link that
// carries it) and 'full' (the original).
export function qualityPref(v: string): Level {
  if (v === 'full' || v === '0') return 0;
  const n = +v;
  return n >= 1e5 ? n : 'auto';
}
