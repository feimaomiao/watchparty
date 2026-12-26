import type { Player } from './app.ts';
import { directSound, fallbackProfile } from '../shared/jellyfin.ts';
import { parseJson } from '../shared/json.ts';
import { flag, number, shape, text } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';
import type { Can, DeviceProfile, ItemSource, ItemStream } from '../shared/jellyfin.ts';

type Source = ItemSource | null | undefined;
export type SubtitleKind = 'text' | 'ass' | 'pgs' | 'burn';

export const streamsOf = (ms: Source, type: string): ItemStream[] =>
  (ms?.MediaStreams ?? []).filter(s => s.Type === type);
const soundsOf = (ms: Source): ItemStream[] => streamsOf(ms, 'Audio').filter(s => !s.IsExternal);

export function subtitleKind(codec: string | null | undefined): SubtitleKind | null {
  const c = String(codec || '').toLowerCase();
  if (c === 'ass' || c === 'ssa') return 'ass';
  if (c === 'pgssub' || c === 'pgs' || c === 'hdmv_pgs_subtitle') return 'pgs';
  if (c === 'dvdsub' || c === 'dvd_subtitle' || c === 'vobsub' || c === 'dvbsub') return 'burn';
  if (
    c === 'subrip' ||
    c === 'srt' ||
    c === 'vtt' ||
    c === 'webvtt' ||
    c === 'mov_text' ||
    c === 'text' ||
    c === 'ttml' ||
    c === 'sub'
  )
    return 'text';
  return null;
}
export function roomProfile(can: Can, h264Only?: boolean, bps?: number): DeviceProfile {
  const p = fallbackProfile(can);
  p.MaxStreamingBitrate = p.MaxStaticBitrate = bps || 1e9;
  if (h264Only) p.TranscodingProfiles[0].VideoCodec = 'h264';
  p.SubtitleProfiles = [
    { Format: 'vtt', Method: 'External' },
    { Format: 'ass', Method: 'External' },
    { Format: 'ssa', Method: 'External' },
    { Format: 'pgssub', Method: 'External' },
    { Format: 'dvdsub', Method: 'Encode' },
    { Format: 'dvbsub', Method: 'Encode' }
  ];
  // a <video> can't switch to a file's other sound tracks: Jellyfin streams any but the first
  // (jellyfin-web's own profile has this), copying the picture (SecondaryAudioNotSupported)
  p.CodecProfiles.push({
    Type: 'VideoAudio',
    Conditions: [{ Condition: 'Equals', Property: 'IsSecondaryAudio', Value: 'false', IsRequired: false }]
  });
  return p;
}
export function duckGain(d: number, a: number): number {
  return d > 0 && a > 0 ? Math.min(1, Math.pow(10, (-Math.min(d, 1) * a) / 20)) : 1;
}
// A sound track's place among the FILE's audio streams (ffmpeg -map 0:a:<pos>), -1 for an external
// one or none: Jellyfin numbers an external subtitle first, so its Index is not ffmpeg's.
export function audioPos(ms: Source, index: number | null | undefined): number {
  let pos = 0;
  for (const s of streamsOf(ms, 'Audio')) {
    if (s.Index === index) return s.IsExternal ? -1 : pos;
    if (!s.IsExternal) pos++;
  }
  return -1;
}
export function soundOf(p: Pick<Player, 'sound' | 'audioPick' | 'ms'>): number | undefined {
  return p.sound ?? (p.audioPick != null && p.audioPick >= 0 ? p.audioPick : p.ms?.DefaultAudioStreamIndex);
}
type Sounds = Pick<DeviceProfile, 'DirectPlayProfiles'>;
const profileSounds = (p: Sounds): Set<string> =>
  new Set(p.DirectPlayProfiles.flatMap(d => d.AudioCodec.toLowerCase().split(',')).filter(Boolean));
const codecOf = (s: ItemStream): string => (s.Codec ?? '').toLowerCase();

// Jellyfin has offered direct play of a file whose sound the profile doesn't list (E-AC3 in MKV: picture, no sound).
export function directSoundOk(ms: Source, profile: Sounds): boolean {
  if (!soundsOf(ms).length) return true;
  const t = directSound(ms);
  return !!t && profileSounds(profile).has(codecOf(t));
}
export function streamSoundOk(ms: ItemSource, profile: Sounds): boolean {
  const url = ms.TranscodingUrl ?? '',
    codecs = /[?&]AudioCodec=([^&]*)/i.exec(url)?.[1];
  if (codecs === undefined) return true;
  const list = decodeURIComponent(codecs).toLowerCase().split(',').filter(Boolean);
  const index = /[?&]AudioStreamIndex=(\d+)/i.exec(url)?.[1],
    a = soundsOf(ms),
    t = index !== undefined ? a.find(s => s.Index === +index) : (a.find(s => s.IsDefault) ?? a[0]);
  if (!t) return true;
  const src = codecOf(t),
    out = src && list.includes(src) ? src : list[0];
  return !out || profileSounds(profile).has(out);
}
type SavedSound = { index: number } | { language: string };
const readSavedSound = (saved: string): SavedSound => (/^\d+$/.test(saved) ? { index: +saved } : { language: saved });
export function roomSoundPick(ms: Source, saved: string | null | undefined): number | null {
  if (!saved) return null;
  const want = readSavedSound(saved);
  return (
    soundsOf(ms).find(s => ('index' in want ? s.Index === want.index : s.Language === want.language))?.Index ?? null
  );
}
export function roomSoundSave(ms: Source, index: number): string {
  const t = streamsOf(ms, 'Audio').find(s => s.Index === index);
  return t?.Language && t.Language !== 'und' ? t.Language : String(index);
}
const readSubLike = shape({}, { l: text, x: flag, h: flag, f: flag, t: text, i: number });
export function roomSubSave(ms: Source, index: number): string {
  const t = streamsOf(ms, 'Subtitle').find(s => s.Index === index);
  if (!t?.Language || t.Language === 'und') return String(index);
  return JSON.stringify({
    l: t.Language,
    x: !!t.IsExternal,
    h: !!t.IsHearingImpaired,
    f: !!t.IsForced,
    t: t.Title ?? '',
    i: index
  });
}
type SavedSub = 'off' | { index: number } | { like: Shaped<typeof readSubLike> };
function readSavedSub(saved: string): SavedSub {
  if (saved === '-1') return 'off';
  const like = readSubLike(parseJson(saved));
  return like ? { like } : { index: +saved };
}
export function roomSubPick(ms: Source, saved: string | null | undefined): number | null {
  if (!saved) return null;
  const want = readSavedSub(saved),
    a = streamsOf(ms, 'Subtitle');
  if (want === 'off') return -1;
  if ('index' in want) return a.some(s => s.Index === want.index) ? want.index : null;
  const w = want.like;
  let best: number | null = null,
    most = -1;
  for (const s of a) {
    if (s.Language !== w.l) continue;
    const n =
      (!!s.IsForced === w.f ? 16 : 0) +
      (w.t && s.Title === w.t ? 8 : 0) +
      (!!s.IsExternal === w.x ? 4 : 0) +
      (!!s.IsHearingImpaired === w.h ? 2 : 0) +
      (s.Index === w.i ? 1 : 0);
    if (n > most) {
      most = n;
      best = s.Index;
    }
  }
  return best;
}
// Jellyfin lists downloaded subtitles first and makes one the default; they are matched by name and can be another
// episode's.
export function ownSub<I extends number | null | undefined>(ms: Source, index: I): I | number {
  const a = streamsOf(ms, 'Subtitle'),
    t = a.find(s => s.Index === index);
  if (!t?.IsExternal) return index;
  const own = a.find(s => {
    const k = subtitleKind(s.Codec);
    return (
      !s.IsExternal &&
      !s.IsForced &&
      !/\b(signs?|songs?|forced)\b/i.test(s.Title ?? '') &&
      s.Language === t.Language &&
      (k === 'text' || k === 'ass')
    );
  });
  return own ? own.Index : index;
}
export const trackName = (s: ItemStream): string => s.DisplayTitle || s.Language || 'Track ' + s.Index;

export interface SubtitleChoices {
  offered: { index: number; name: string }[];
  chosen: number;
}
export function subtitleChoices(ms: Source, pick: number | null | undefined): SubtitleChoices {
  const offered = [{ index: -1, name: 'Off' }],
    subs = streamsOf(ms, 'Subtitle');
  for (const s of subs) {
    const kind = subtitleKind(s.Codec);
    if (kind) offered.push({ index: s.Index, name: trackName(s) + (kind === 'burn' ? ' (burned in)' : '') });
  }
  const chosen = [pick, ownSub(ms, ms?.DefaultSubtitleStreamIndex)].find(i => offered.some(o => o.index === i));
  return { offered, chosen: chosen ?? -1 };
}
