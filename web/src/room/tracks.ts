// An item's tracks and what this browser makes of them: which sound and subtitle a show's pick means in this episode,
// and what Jellyfin is told it can play.
import type { Player } from './app.ts';
import { directSound, fallbackProfile } from '../shared/jellyfin.ts';
import { parseJson } from '../shared/json.ts';
import { flag, number, shape, text } from '../shared/shape.ts';
import type { Can, DeviceProfile, ItemSource, ItemStream } from '../shared/jellyfin.ts';

type Source = ItemSource | null | undefined;
export type SubtitleKind = 'text' | 'ass' | 'pgs' | 'burn';

export const streamsOf = (ms: Source, type: string): ItemStream[] =>
  (ms?.MediaStreams ?? []).filter(s => s.Type === type);
/** The sound tracks inside the file itself. */
const soundsOf = (ms: Source): ItemStream[] => streamsOf(ms, 'Audio').filter(s => !s.IsExternal);

// How a subtitle stream is drawn: 'text' (VTT from Jellyfin), 'ass', 'pgs', 'burn' (Jellyfin draws
// it into the picture), or null (not a subtitle we know).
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
// What this browser can decode, per canPlayType (local-copy.js's, with the <video> passed in).
export function probeCan(v: Pick<HTMLVideoElement, 'canPlayType'>): Required<Can> {
  const c = function (t: string) {
    try {
      return !!v.canPlayType(t).replace(/no/, '');
    } catch {
      return false;
    }
  };
  return {
    hevc: c('video/mp4; codecs="hvc1.1.6.L120.90"'),
    vp9: c('video/webm; codecs="vp9"'),
    av1: c('video/mp4; codecs="av01.0.08M.08"'),
    mkv: c('video/x-matroska') || c('video/mkv')
  };
}
// The room's profile: subtitles the way this page draws them (§6.4), and H.264 only in HLS after
// the browser refused an HEVC stream (bufferAppendError).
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
// How far down the call's depth 0..1 takes the movie, linear in dB: a gain, never above 1.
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
/** The track a player sounds like (`sound`, set where its media is chosen), else the one asked for. */
export function soundOf(p: Pick<Player, 'sound' | 'audioPick' | 'ms'>): number | undefined {
  return p.sound ?? (p.audioPick != null && p.audioPick >= 0 ? p.audioPick : p.ms?.DefaultAudioStreamIndex);
}
type Sounds = Pick<DeviceProfile, 'DirectPlayProfiles'>;
/** The sound codecs a browser plays, by its profile. */
const profileSounds = (p: Sounds): Set<string> =>
  new Set(p.DirectPlayProfiles.flatMap(d => d.AudioCodec.toLowerCase().split(',')).filter(Boolean));
const codecOf = (s: ItemStream): string => (s.Codec ?? '').toLowerCase();

// Whether Jellyfin's offer will sound here. It has offered direct play of a file whose sound the
// profile doesn't list (production 2026-10-31: an E-AC3 MKV, picture and no sound), so the
// room checks: a direct-play <video> plays directSound()'s track (null: not known, so not direct); a
// stream copies the source's sound when its TranscodingUrl's AudioCodec lists that codec, else
// makes the first one listed.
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
// The track (Jellyfin index) a show's saved sound picks in this episode's source, or null. Saved is
// a language (wp_room_audio_<show>), or a track's index from before 2026-11-10 (or a track with no
// language): an index counts only if it's a sound track here, since a show's episodes number their
// tracks differently (Show A: S1 English 2 + Japanese 3, S2 Japanese 1 + English 2, S3 Japanese 1).
export function roomSoundPick(ms: Source, saved: string | null | undefined): number | null {
  if (!saved) return null;
  const byIndex = /^\d+$/.test(saved);
  return soundsOf(ms).find(s => (byIndex ? s.Index === +saved : s.Language === saved))?.Index ?? null;
}
// what a pick of this track saves for the show: its language, else its index
export function roomSoundSave(ms: Source, index: number): string {
  const t = streamsOf(ms, 'Audio').find(s => s.Index === index);
  return t?.Language && t.Language !== 'und' ? t.Language : String(index);
}
// A show's subtitle pick, kept as what the track is: episodes number their tracks differently, and a
// downloaded file comes before the file's own (a multi-part series: the own English track is 3, 4 or 5, and
// 4 is German in the next episode). Saved: '-1' (off), JSON {l, x, h, f, t, i}, or a bare index
// (before 2026-12-17, or a track with no language).
const readSubPick = shape({}, { l: text, x: flag, h: flag, f: flag, t: text, i: number });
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
// -> the track's index in this source, -1 (off), or null (nothing saved, or no track in that language:
// Jellyfin's default). The nearest track in the language; of equals, the same index, else the first.
export function roomSubPick(ms: Source, saved: string | null | undefined): number | null {
  if (!saved) return null;
  if (saved === '-1') return -1;
  const w = readSubPick(parseJson(saved)),
    a = streamsOf(ms, 'Subtitle');
  if (!w) return a.some(s => s.Index === +saved) ? +saved : null;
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
// A track nobody here picked (Jellyfin's default, the first listed) -> the file's own text track in its
// language when that one is a download, which was matched by name and can be another episode's: Jellyfin
// lists downloads first and makes one the default. Not a picture track: some have to be burned in.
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

/** What the Subtitles list offers for a source, Off (-1) first, and which it is on. */
export interface SubtitleChoices {
  offered: { index: number; name: string }[];
  chosen: number; // (not among them: the source's default is of a kind this page can't show)
}
/** pick: the subtitle that is on or asked for; none, or none of this source's: the source's default. */
export function subtitleChoices(ms: Source, pick: number | null | undefined): SubtitleChoices {
  const offered = [{ index: -1, name: 'Off' }],
    subs = streamsOf(ms, 'Subtitle');
  for (const s of subs) {
    const kind = subtitleKind(s.Codec);
    if (kind) offered.push({ index: s.Index, name: trackName(s) + (kind === 'burn' ? ' (burned in)' : '') });
  }
  const has = pick != null && (pick === -1 || subs.some(s => s.Index === pick));
  return { offered, chosen: has ? pick : (ownSub(ms, ms?.DefaultSubtitleStreamIndex) ?? -1) };
}
