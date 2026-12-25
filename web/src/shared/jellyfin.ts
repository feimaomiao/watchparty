// Jellyfin's answers, as far as our pages read them. A field we don't name is in the objects all the
// same (shape.ts), and no type has it: add it here to use it.
import { flag, listOf, number, shape, text } from './shape.ts';
import type { Shaped } from './shape.ts';

export const readMediaStream = shape(
  { Index: number, Type: text }, // 'Video' | 'Audio' | 'Subtitle' | ...
  {
    Codec: text,
    Language: text,
    Title: text,
    DisplayTitle: text,
    Channels: number,
    BitRate: number,
    VideoRangeType: text,
    IsDefault: flag,
    IsForced: flag,
    IsHearingImpaired: flag,
    IsExternal: flag,
    DeliveryUrl: text // a subtitle's, as its own file
  }
);
export type ItemStream = Shaped<typeof readMediaStream>;

export const readMediaSource = shape(
  { Id: text },
  {
    Container: text,
    Size: number,
    Bitrate: number,
    RunTimeTicks: number,
    MediaStreams: listOf(readMediaStream),
    MediaAttachments: listOf(shape({}, { MimeType: text, FileName: text, DeliveryUrl: text })), // fonts, mostly
    DefaultAudioStreamIndex: number,
    DefaultSubtitleStreamIndex: number,
    ETag: text,
    SupportsDirectPlay: flag,
    SupportsDirectStream: flag,
    TranscodingUrl: text,
    TranscodingSubProtocol: text
  }
);
export type ItemSource = Shaped<typeof readMediaSource>;

/** The answer to /Items/<id>/PlaybackInfo. */
export const readPlaybackInfo = shape({}, { MediaSources: listOf(readMediaSource), PlaySessionId: text });
export type PlaybackInfo = Shaped<typeof readPlaybackInfo>;

const readUserData = shape({}, { Played: flag, PlaybackPositionTicks: number, LastPlayedDate: text });

/** A movie, an episode, a season or a show. */
export const readItem = shape(
  { Id: text },
  {
    Name: text,
    Type: text, // 'Movie' | 'Episode' | 'Series' | ...
    IsFolder: flag,
    SeriesId: text,
    SeriesName: text,
    SeasonId: text,
    ParentIndexNumber: number, // the season
    IndexNumber: number, // the episode
    RunTimeTicks: number,
    ProductionYear: number,
    PremiereDate: text,
    EndDate: text,
    Status: text, // a show's: 'Ended' | 'Continuing'
    Overview: text,
    OfficialRating: text,
    CommunityRating: number,
    Genres: listOf(text),
    UserData: readUserData,
    MediaSources: listOf(readMediaSource),
    // its pictures' tags (room/info.ts infoArt)
    ImageTags: shape({}, { Primary: text, Thumb: text, Logo: text }),
    BackdropImageTags: listOf(text),
    ParentBackdropItemId: text,
    ParentBackdropImageTags: listOf(text),
    ParentThumbItemId: text,
    ParentThumbImageTag: text,
    ParentLogoItemId: text,
    ParentLogoImageTag: text
  }
);
export type Item = Shaped<typeof readItem>;

/** Every list Jellyfin gives: a search, a show's episodes, Next Up. */
export const readItems = shape({}, { Items: listOf(readItem) });

/** Its accounts. */
export const readUsers = listOf(shape({ Name: text }, {}));

/** The answer to /MediaSegments/<id>. */
export const readSegments = shape(
  {},
  { Items: listOf(shape({ Type: text, StartTicks: number, EndTicks: number }, {})) }
);

const audioIn = (ms: ItemSource | null | undefined): ItemStream[] =>
  (ms?.MediaStreams ?? []).filter(s => s.Type === 'Audio' && !s.IsExternal);

/**
 * The track a direct-played file sounds like, or null when that isn't known. Chrome plays an MKV's FIRST audio track
 * whatever the default flags say, but an MP4's default-flagged one (two-tone files, Chrome 154, 2026-11-10: Show A S2's
 * dual-audio MKVs, Japanese first and English flagged default, played Japanese under "English - Default"). So it's known
 * only when the two agree: one track, or none flagged.
 */
export function directSound(ms: ItemSource | null | undefined): ItemStream | null {
  const [first, ...others] = audioIn(ms);
  return first && (first.IsDefault || !others.some(s => s.IsDefault)) ? first : null;
}

/** What this browser decodes, as canPlayType says. */
export interface Can {
  hevc?: boolean;
  vp9?: boolean;
  av1?: boolean;
  mkv?: boolean;
}
export function probeCan(v: Pick<HTMLVideoElement, 'canPlayType'>): Required<Can> {
  const c = (type: string): boolean => {
    try {
      return !!v.canPlayType(type).replace(/no/, '');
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

interface Condition {
  Condition: string;
  Property: string;
  Value: string;
  IsRequired: boolean;
}

/** What Jellyfin is told of this browser, to say how it can play something. */
export interface DeviceProfile {
  MaxStreamingBitrate: number;
  MaxStaticBitrate: number;
  DirectPlayProfiles: { Container: string; Type: string; VideoCodec: string; AudioCodec: string }[];
  TranscodingProfiles: [
    {
      Container: string;
      Type: string;
      Context: string;
      Protocol: string;
      VideoCodec: string;
      AudioCodec: string;
      MaxAudioChannels: string;
    }
  ];
  ContainerProfiles: never[];
  ResponseProfiles: never[];
  CodecProfiles: { Type: string; Codec?: string; Conditions: Condition[] }[];
  SubtitleProfiles: { Format: string; Method: string }[];
}

/** A device profile from what the browser decodes. Keeps HEVC to the ranges a browser shows right. */
export function fallbackProfile(can: Can): DeviceProfile {
  const v = ['h264', ...(can.hevc ? ['hevc'] : []), ...(can.vp9 ? ['vp9'] : []), ...(can.av1 ? ['av1'] : [])].join(',');
  const a = 'aac,mp3,opus,flac',
    dp = [{ Container: 'mp4,m4v', Type: 'Video', VideoCodec: v, AudioCodec: a }];
  if (can.mkv) dp.push({ Container: 'mkv', Type: 'Video', VideoCodec: v, AudioCodec: a });
  dp.push({ Container: 'webm', Type: 'Video', VideoCodec: 'vp8,vp9,av1', AudioCodec: 'vorbis,opus' });
  return {
    MaxStreamingBitrate: 1e9,
    MaxStaticBitrate: 1e9,
    DirectPlayProfiles: dp,
    TranscodingProfiles: [
      {
        Container: 'mp4',
        Type: 'Video',
        Context: 'Streaming',
        Protocol: 'hls',
        VideoCodec: v,
        AudioCodec: 'aac',
        MaxAudioChannels: '2'
      }
    ],
    ContainerProfiles: [],
    ResponseProfiles: [],
    CodecProfiles: [
      {
        Type: 'Video',
        Codec: 'hevc',
        Conditions: [
          {
            Condition: 'EqualsAny',
            Property: 'VideoRangeType',
            IsRequired: false,
            Value: 'SDR|HDR10|HDR10Plus|HLG|DOVIWithHDR10|DOVIWithHDR10Plus|DOVIWithHLG|DOVIWithSDR|DOVIWithEL'
          }
        ]
      }
    ],
    SubtitleProfiles: [
      { Format: 'vtt', Method: 'External' },
      { Format: 'ass', Method: 'External' },
      { Format: 'ssa', Method: 'External' }
    ]
  };
}
