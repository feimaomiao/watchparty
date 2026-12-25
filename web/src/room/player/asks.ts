// What a load asks Jellyfin, for the item the room is on and for the one after it.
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
/**
 * The tracks to play it with. Sound: the one asked for if it's one of this source's (a pick carried from the
 * room's timeline), or the show's in this episode, else none: Jellyfin's own pick for the account.
 */
export function picksOf(it: Item, audio: LoadOptions['audio'], sub: LoadOptions['sub']): Picks {
  const show = it.SeriesId || it.Id,
    ms0 = it.MediaSources?.[0];
  if (audio != null && audio >= 0 && ms0 && roomSoundPick(ms0, String(audio)) === null) audio = null;
  if (audio == null && ms0) audio = roomSoundPick(ms0, pref('wp_room_audio_' + show, ''));
  return { audio, sub: sub ?? roomSubPick(ms0, pref('wp_room_sub_' + show, '')) };
}

/** How Jellyfin would play it here. */
export interface PlayAnswer {
  ms: ItemSource;
  psid: string | undefined;
  profile: DeviceProfile; // what it was asked with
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
      // reported track came back, so every pick played the one before it -- production 2026-11-10)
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
  // a direct-play <video> sounds like directSound() (shared/jellyfin.ts): any other track asked for (or the
  // account's, Jellyfin's default), a file whose track that isn't known, or a sound this
  // browser doesn't decode: ask again without direct play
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
