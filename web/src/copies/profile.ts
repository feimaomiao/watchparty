import type { DeviceProfile } from '../shared/jellyfin.ts';

// Jellyfin keeps 384k of the whole-file cap for sound, so 5e6 is 4.6 Mbps of picture.
export const SMALL_BPS = 5e6,
  SMALL_WIDTH = 1920,
  SMALL_MIN_OVER = 1.33;

export interface Cap {
  bps: number;
  width: number;
}
export type Level = 'auto' | number;
export type Quality = 'small' | 'full';

// Context must stay Streaming: PlaybackInfo ignores Static transcoding profiles.
// A codec profile with no codec applies the width to every codec.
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
  p.MaxStreamingBitrate = p.MaxStaticBitrate = cap ? cap.bps : 1e9;
  if (cap)
    p.CodecProfiles = p.CodecProfiles.concat([
      {
        Type: 'Video',
        Conditions: [{ Condition: 'LessThanEqual', Property: 'Width', Value: String(cap.width), IsRequired: false }]
      }
    ]);
  return p;
}
export function capFor(quality: Quality, sourceBps: number | undefined, bps: number, resuming: boolean): Cap | null {
  if (quality !== 'small' || resuming || (sourceBps && sourceBps <= bps * SMALL_MIN_OVER)) return null;
  return { bps: bps, width: levelWidth(bps) };
}
export function levelWidth(bps: number): number {
  return bps >= 20e6 ? 3840 : bps >= 4e6 ? SMALL_WIDTH : 1280;
}
export function qualityPref(v: string): Level {
  if (v === 'full' || v === '0') return 0;
  const n = +v;
  return n >= 1e5 ? n : 'auto';
}
