import { dict } from '../shared/dict.ts';
import { directSound } from '../shared/jellyfin.ts';
import type { ItemSource, ItemStream } from '../shared/jellyfin.ts';
import type { CopyRecord, Downloader, Sound } from './index-file.ts';
import type { Cap } from './profile.ts';

// a TranscodeReason that means the PICTURE is re-encoded (not just repackaged); over a
// Smaller cap, Jellyfin gives ContainerBitrateExceedsLimit alone
const VIDEO_REASON = /^(Video|RefFrames|Anamorphic|Interlaced|ContainerBitrate)/;

export function query(url: string | null | undefined): Record<string, string> {
  const out = dict<string>(),
    q = (url || '').split('?')[1] || '';
  q.split('&').forEach(kv => {
    if (!kv) return;
    const i = kv.indexOf('='),
      k = i < 0 ? kv : kv.slice(0, i),
      v = i < 0 ? '' : kv.slice(i + 1);
    try {
      out[decodeURIComponent(k)] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  });
  return out;
}
// set (or add) query parameters, case-insensitively on the name
export function setParams(url: string | null | undefined, params: Record<string, string>): string {
  let u = url || '';
  for (const [k, value] of Object.entries(params)) {
    const re = new RegExp('([?&])' + k + '=[^&]*', 'i'),
      v = encodeURIComponent(value);
    u = re.test(u) ? u.replace(re, '$1' + k + '=' + v) : u + (u.indexOf('?') < 0 ? '?' : '&') + k + '=' + v;
  }
  return u;
}
export function normContainer(container: string | null | undefined): string {
  const c = (container || '').toLowerCase();
  if (/mp4|m4v|mov/.test(c)) return 'mp4';
  if (/webm/.test(c) && !/mkv|matroska/.test(c)) return 'webm';
  if (/mkv|matroska/.test(c)) return 'mkv';
  return c.split(',')[0] || 'mp4';
}
type Source = Partial<ItemSource> | null | undefined;
const streamsOf = (ms: Source, type: string): ItemStream[] => (ms?.MediaStreams || []).filter(s => s.Type === type);
// What an original copy sounds like, for one made before 2026-11-10 (recorded with the default-
// flagged track): directSound(), else by its container as measured (MKV/WebM: the first; MP4: the
// default-flagged one).
export function originalSound(ms: ItemSource | null | undefined, container: string | undefined): ItemStream | null {
  const t = directSound(ms);
  if (t) return t;
  const a = streamsOf(ms, 'Audio').filter(s => !s.IsExternal),
    first = a[0] ?? null;
  return /^(mkv|webm|matroska)/i.test(container || '') ? first : (a.find(s => s.IsDefault) ?? first);
}
const soundOf = (t: ItemStream): Sound => ({
  index: t.Index,
  codec: t.Codec,
  channels: t.Channels || 2,
  lang: t.Language || ''
});
// An original copy's record says the track it sounds like (ms: the item's source, from Jellyfin).
// True if it was put right (it said another).
type Sounding = Pick<CopyRecord, 'kind' | 'msId' | 'container' | 'audio'>;
export function fixOwnSound(rec: Sounding | null | undefined, ms: ItemSource | null | undefined): boolean {
  if (!rec || rec.kind !== 'original' || !ms || String(ms.Id).toLowerCase() !== String(rec.msId).toLowerCase())
    return false;
  const t = originalSound(ms, rec.container);
  if (!t || rec.audio?.index === t.Index) return false;
  rec.audio = soundOf(t);
  return true;
}
// a media source's audio tracks: Jellyfin's index, language, label
export function audioTracks(ms: Source) {
  return streamsOf(ms, 'Audio').map(s => ({
    index: s.Index,
    lang: s.Language || '',
    title: s.DisplayTitle || s.Title || s.Language || 'Track ' + s.Index,
    codec: s.Codec || '',
    channels: s.Channels || 2,
    isDefault: !!s.IsDefault,
    external: !!s.IsExternal
  }));
}
export type AudioTrack = ReturnType<typeof audioTracks>[number];
// the track a remembered language picks (the first in it), or null
export function pickAudio(tracks: AudioTrack[], lang: string | null | undefined): number | null {
  return lang ? (tracks.find(t => !t.external && t.lang === lang)?.index ?? null) : null;
}
export function byIndex<T extends { index: number }>(tracks: T[] | null | undefined, index: number): T | null {
  return tracks?.find(t => t.index === index) ?? null;
}
// a language a show's sound can be set to: a code, not "undetermined"
export function realLang(l: string | null | undefined): l is string {
  return !!l && l !== 'und';
}

// What to download, from the server's answer to a downloadProfile() PlaybackInfo.
// {how:'original'|'convert'|'refuse', url (server path), expected (exact bytes or null),
//  estimate (bytes or null), container, audio {index, codec, channels} (the one track the copy
//  plays), reencode (picture re-encoded), cap (the Smaller cap it is re-encoded to, else null),
//  msId, sourceSize}. opt.cap: capFor()'s.
interface Refusal {
  how: 'refuse';
  msId?: string;
}
interface Fetched {
  url: string;
  estimate: number | null;
  container: string;
  audio: Sound | null;
  msId: string;
  sourceSize: number | null;
}
interface Original extends Fetched {
  how: 'original';
  expected: number | null;
  mixed: boolean;
  reencode: false;
  cap: null;
}
export interface Conversion extends Fetched {
  how: 'convert';
  expected: null;
  reencode: boolean;
  cap: Cap | null;
  dl: Downloader;
}
export type HowTo = Refusal | Original | Conversion;
export interface PlanOptions {
  runTicks?: number;
  deviceId?: string;
  playSessionId?: string;
  cap?: Cap | null;
}
export function planDownload(itemId: string, ms: ItemSource | null | undefined, opt: PlanOptions = {}): HowTo {
  if (!ms) return { how: 'refuse' };
  const audios = streamsOf(ms, 'Audio'),
    video = streamsOf(ms, 'Video')[0] ?? null;
  const secs = (opt.runTicks || ms.RunTimeTicks || 0) / 1e7;
  if (ms.SupportsDirectPlay) {
    // a file sounds like directSound()'s track, whatever the account prefers; mixed: which one isn't
    // known (its first and default-flagged tracks differ), so getPlan converts it instead
    const a = directSound(ms);
    return {
      how: 'original',
      url: '/Items/' + itemId + '/Download',
      expected: ms.Size || null,
      estimate: ms.Size || null,
      container: normContainer(ms.Container),
      audio: a ? soundOf(a) : null,
      mixed: !a && audios.some(s => !s.IsExternal),
      reencode: false,
      cap: null,
      msId: ms.Id,
      sourceSize: ms.Size || null
    };
  }
  if (!ms.TranscodingUrl || ms.TranscodingSubProtocol === 'hls' || /\.m3u8/i.test(ms.TranscodingUrl)) {
    return { how: 'refuse', msId: ms.Id };
  }
  const q = query(ms.TranscodingUrl);
  const reasons = (q.TranscodeReasons || '').split(',').filter(Boolean);
  // DV with an HDR10/SDR/HLG base layer is copied with the DV part dropped (measured: Sample Film!,
  // DOVIWithHDR10 → HEVC Main 10 PQ, -codec:v copy); only a range with no fallback re-encodes
  const fallback = /^DOVIWith/.test(video?.VideoRangeType || '');
  const reencode = reasons.some(r => VIDEO_REASON.test(r) && !(r === 'VideoRangeTypeNotSupported' && fallback));
  const cap = reencode && opt.cap ? opt.cap : null;
  let audioConv = reasons.some(r => /^Audio/.test(r));
  const ai = q.AudioStreamIndex ? +q.AudioStreamIndex : ms.DefaultAudioStreamIndex;
  const a = audios.find(s => s.Index === ai) ?? audios[0] ?? null;
  const maxCh = +(q.TranscodingMaxAudioChannels || q.MaxAudioChannels || 2);
  // capped, the sound is converted too unless Jellyfin can copy it (its codec asked for, few enough
  // channels): F1's AC3 5.1 came out AAC stereo with ContainerBitrateExceedsLimit the only reason
  if (cap && a && !audioConv) {
    audioConv =
      !(q.AudioCodec || 'aac')
        .toLowerCase()
        .split(',')
        .includes((a.Codec || '').toLowerCase()) || (a.Channels || 2) > maxCh;
  }
  const audio = a
    ? {
        index: a.Index,
        codec: audioConv ? (q.AudioCodec || 'aac').split(',')[0] : a.Codec,
        channels: audioConv ? Math.min(a.Channels || 2, maxCh) : a.Channels || 2,
        lang: a.Language || ''
      }
    : null;
  const abps = audioConv ? 128000 * (audio ? audio.channels : 2) : a?.BitRate || 256000;
  // the video stream's own bitrate, unless the file's minus its audio is lower (an mkv without
  // per-stream tags reports the whole file's bitrate on the video stream)
  const rest = (ms.Bitrate || 0) - audios.reduce((n, s) => n + (s.BitRate || 0), 0);
  let vbps = Math.min(video?.BitRate || Infinity, rest > 0 ? rest : Infinity);
  if (!isFinite(vbps)) vbps = 0;
  if (cap) vbps = Math.min(+(q.VideoBitrate || 0) || cap.bps, cap.bps); // the encoder's target
  const estimate = (reencode && !cap) || !vbps || !secs ? null : Math.round(((vbps + abps) / 8) * secs);
  const dl = { device: (opt.deviceId || 'wp') + '-wpcopy', session: opt.playSessionId || 'wpcopy' };
  const url = setParams(ms.TranscodingUrl, { DeviceId: dl.device, PlaySessionId: dl.session });
  return {
    how: 'convert',
    url: url,
    expected: null,
    estimate: estimate,
    container: 'mp4',
    audio: audio,
    reencode: reencode,
    cap: cap,
    msId: ms.Id,
    sourceSize: ms.Size || null,
    dl: dl
  };
}

// the conversion URL as the server is told it: without the token Jellyfin may have put in it
// (the server asks with the viewer's token as a header; a URL ends up in access logs)
export function slotSrc(url: string | null | undefined): string {
  return (url || '').replace(/([?&])(api_key|ApiKey)=[^&]*&?/gi, '$1').replace(/[?&]$/, '');
}
// With the server's copy cache (watchparty /copies/file), the answer may carry a file ticket: the
// server fetches this conversion from Jellyfin itself (source jellyfin, with a booking), another
// viewer's fetch of the very same one is under way (shared), or it's all there (cache) -- the
// last two need no booking at all. Without a ticket: from Jellyfin, as before.
// Each booking asks Jellyfin with a play session of its own: one with the session of a conversion just
// stopped got that dying encode's file, which ended short (2026-11-25: a second fetch came back at
// 2:56 of 1:55:28, so the server refused the movie for 10 min). The cache key leaves the session out.
export function freshSession(plan: Pick<Conversion, 'how' | 'url' | 'dl'> | HowTo | null | undefined): void {
  if (plan?.how !== 'convert') return;
  plan.dl = {
    device: plan.dl.device,
    session: 'wpcopy' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  };
  plan.url = setParams(plan.url, { PlaySessionId: plan.dl.session });
}
