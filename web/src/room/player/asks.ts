import { CodedError } from '../../shared/errors.ts';
import { directSound, probeCan, readPlaybackInfo } from '../../shared/jellyfin.ts';
import type { DeviceProfile, Item, ItemSource } from '../../shared/jellyfin.ts';
import type { LoadOptions } from '../app.ts';
import { withoutSubtitle } from '../jellyfin-address.ts';
import { directSoundOk, roomProfile, roomSoundPick, roomSubPick } from '../tracks.ts';
import { R } from '../page/core.ts';
import { deviceId, jf } from '../page/jellyfin.ts';
import { pref } from '../page/prefs.ts';

export interface Picks {
  audio: LoadOptions['audio'];
  sub: LoadOptions['sub'];
}
export function picksOf(it: Item, audio: LoadOptions['audio'], sub: LoadOptions['sub']): Picks {
  const show = it.SeriesId || it.Id,
    ms0 = it.MediaSources?.[0];
  if (audio != null && audio >= 0 && ms0 && roomSoundPick(ms0, String(audio)) === null) audio = null;
  if (audio == null && ms0) audio = roomSoundPick(ms0, pref('wp_room_audio_' + show, ''));
  return { audio, sub: sub ?? roomSubPick(ms0, pref('wp_room_sub_' + show, '')) };
}

export interface PlayAnswer {
  ms: ItemSource;
  psid: string | undefined;
  profile: DeviceProfile;
  noDirect: boolean;
}
export async function playInfo(
  id: string,
  it: Item,
  o: LoadOptions,
  bitrate: number,
  v: HTMLVideoElement
): Promise<PlayAnswer> {
  const ms0 = it.MediaSources?.[0],
    profile = roomProfile(probeCan(v), !!o.h264, bitrate),
    audio = o.audio != null && o.audio >= 0 ? o.audio : undefined;
  const ask = async (noDirect: boolean): Promise<PlayAnswer> => {
    const body = {
      UserId: R.A?.user,
      DeviceProfile: profile,
      MaxStreamingBitrate: bitrate,
      AutoOpenLiveStream: true,
      EnableDirectPlay: !noDirect,
      EnableDirectStream: true,
      EnableTranscoding: true,
      // (Jellyfin 10.11 applies the two tracks only with MediaSourceId: without it, the account's last
      // reported track comes back)
      MediaSourceId: ms0?.Id || undefined,
      AudioStreamIndex: audio,
      SubtitleStreamIndex: o.burn ?? undefined
    };
    const pi = readPlaybackInfo(await jf('/Items/' + id + '/PlaybackInfo', { method: 'POST', body })),
      ms = pi?.MediaSources?.[0];
    if (!ms) throw new CodedError('nosource', 'no way to play this item');
    if (ms.TranscodingUrl && o.burn == null) ms.TranscodingUrl = withoutSubtitle(ms.TranscodingUrl);
    return { ms, psid: pi?.PlaySessionId, profile, noDirect };
  };
  const got = await ask(!!o.noDirect);
  const want = audio ?? got.ms.DefaultAudioStreamIndex,
    plays = directSound(got.ms),
    another = want !== undefined && !!plays && want !== plays.Index;
  if (got.ms.SupportsDirectPlay && !got.noDirect && (!directSoundOk(got.ms, profile) || another)) return ask(true);
  return got;
}
export function directUrl(id: string, { ms, psid }: Pick<PlayAnswer, 'ms' | 'psid'>): string {
  return (
    R.JF +
    '/Videos/' +
    id +
    '/stream?static=true&mediaSourceId=' +
    encodeURIComponent(ms.Id) +
    '&deviceId=' +
    encodeURIComponent(deviceId()) +
    '&ApiKey=' +
    R.A?.token +
    '&PlaySessionId=' +
    encodeURIComponent(psid ?? '') +
    (ms.ETag ? '&Tag=' + ms.ETag : '')
  );
}
