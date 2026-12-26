import { host } from '../room/host.ts';
import { fallbackProfile, probeCan, readPlaybackInfo } from '../shared/jellyfin.ts';
import type { Item, ItemSource } from '../shared/jellyfin.ts';
import { emit } from './page.ts';
import { noCache } from './pieces/state.ts';
import { audioTracks, byIndex, pickAudio, planDownload } from './plan.ts';
import type { Conversion, HowTo } from './plan.ts';
import { capFor, downloadProfile } from './profile.ts';
import type { Quality } from './profile.ts';
import { langKey } from './record.ts';
import { levelPick, pref, quality, smallBps, wantWhole } from './settings.ts';
import { err, jfAuth, resolved, st } from './state.ts';

export interface Asked {
  item: Item;
  want: number | null;
  quality: Quality;
  bps: number;
  auto: boolean;
  itemId: string;
  ms0: ItemSource | undefined;
  resuming: boolean;
  lang: string;
}
export type Plan = HowTo & Asked;
export type ConversionPlan = Conversion & Asked;

export function getItem(itemId: string): Promise<Item> {
  const have = st.items[itemId];
  if (have) return resolved(have);
  return host()
    .item(itemId)
    .then(it => {
      st.items[itemId] = it;
      return it;
    });
}
// Always asked for by index: left to the server, a file could come back "plays as is" judged on the account's track
// while the browser plays directSound()'s.
export function getPlan(itemId: string, wanted?: number | null): Promise<Plan> {
  const have = st.plans[itemId],
    qual = quality();
  if (have && have.how !== 'refuse' && (wanted == null || have.want === wanted) && planCurrent(have))
    return resolved(have);
  return getItem(itemId).then(item => {
    const ms0 = item.MediaSources?.[0],
      tracks = audioTracks(ms0),
      theirs = ms0?.DefaultAudioStreamIndex,
      lang = pref(langKey(item), '');
    const want = wanted ?? pickAudio(tracks, lang) ?? (theirs != null && byIndex(tracks, theirs) ? theirs : null);
    const resuming = resumable(itemId, ms0);
    const cap = capFor(qual, ms0?.Bitrate, smallBps(itemId), resuming);
    const ask = (direct: boolean): Promise<HowTo> => {
      const body = {
        UserId: host().userId(),
        StartTimeTicks: 0,
        IsPlayback: false,
        AutoOpenLiveStream: false,
        MaxStreamingBitrate: cap ? cap.bps : 1e9,
        EnableDirectStream: false,
        SubtitleStreamIndex: -1,
        MediaSourceId: ms0?.Id,
        DeviceProfile: downloadProfile(fallbackProfile(probeCan(document.createElement('video'))), cap),
        ...(want != null && { AudioStreamIndex: want }),
        ...(!direct && { EnableDirectPlay: false })
      };
      return fetch(host().jellyfinUrl('Items/' + itemId + '/PlaybackInfo'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: jfAuth() },
        body: JSON.stringify(body)
      })
        .then((r): Promise<unknown> => {
          if (!r.ok) throw err('http' + r.status);
          return r.json();
        })
        .then(x => {
          const pi = readPlaybackInfo(x);
          if (!pi) throw err('badanswer', "Jellyfin's answer can't be read");
          const all = pi.MediaSources ?? [],
            ms = all.find(s => !ms0 || s.Id === ms0.Id) ?? all[0];
          return planDownload(itemId, ms, {
            runTicks: item.RunTimeTicks,
            deviceId: host().deviceId(),
            playSessionId: 'wpcopy' + Date.now().toString(36),
            cap: cap
          });
        });
    };
    return ask(true)
      .then(how =>
        how.how === 'original' && (how.soundUnknown || (want != null && how.audio && how.audio.index !== want))
          ? ask(false)
          : how
      )
      .then(how => {
        const plan: Plan = {
          ...how,
          item: item,
          want: want,
          quality: qual,
          bps: smallBps(itemId),
          auto: levelPick() === 'auto',
          itemId: itemId,
          ms0: ms0,
          resuming: resuming,
          lang: lang
        };
        if (planCurrent(plan)) st.plans[itemId] = plan;
        return plan;
      });
  });
}
function resumable(itemId: string, ms0: ItemSource | undefined): boolean {
  const prev = st.idx?.copies[itemId];
  return !!prev && prev.kind === 'original' && !prev.complete && !prev.stale && !!ms0 && prev.msId === ms0.Id;
}
function planCurrent(plan: Plan): boolean {
  return (
    plan.how === 'refuse' ||
    (plan.quality === quality() &&
      plan.bps === smallBps(plan.itemId) &&
      plan.resuming === resumable(plan.itemId, plan.ms0) &&
      plan.lang === pref(langKey(plan.item), ''))
  );
}
const HOW_RETRY_MS = 60000,
  howAsked = new Map<string, number>();
export function movieHow(itemId: string): '' | Plan['how'] {
  const id = String(itemId).toLowerCase(),
    p = st.plans[id];
  if (p && (p.how === 'refuse' || planCurrent(p))) return p.how;
  if (!((howAsked.get(id) ?? 0) > Date.now())) {
    howAsked.set(id, Date.now() + HOW_RETRY_MS);
    getPlan(id).then(
      () => {
        howAsked.delete(id);
        emit();
      },
      () => {}
    );
  }
  return '';
}
export function wholeOnly(itemId: string): boolean {
  const id = String(itemId).toLowerCase(),
    how = movieHow(id);
  return how === 'original' || (how === 'convert' && wantWhole(id) && noCache.has(id));
}
