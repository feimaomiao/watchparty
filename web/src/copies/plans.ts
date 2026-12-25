import { host } from '../room/host.ts';
import { fallbackProfile, readPlaybackInfo } from '../shared/jellyfin.ts';
import type { Can, Item, ItemSource } from '../shared/jellyfin.ts';
import { emit } from './page.ts';
import { noCache } from './pieces/state.ts';
import { audioTracks, byIndex, pickAudio, planDownload } from './plan.ts';
import type { Conversion, HowTo } from './plan.ts';
import { capFor, downloadProfile } from './profile.ts';
import type { Quality } from './profile.ts';
import { langKey } from './record.ts';
import { levelPick, pref, quality, smallBps, wantWhole } from './settings.ts';
import { err, jfAuth, resolved, st } from './state.ts';

/** What a plan was made of: when one of these has changed since, it's made again. */
export interface Asked {
  item: Item;
  want: number | null; // the sound track, Jellyfin's index
  quality: Quality;
  bps: number;
  auto: boolean; // the level is Auto's pick
  itemId: string;
  ms0: ItemSource | undefined;
  resuming: boolean;
  lang: string;
}
export type Plan = HowTo & Asked;
/** One the server's slot can be booked for. */
export type ConversionPlan = Conversion & Asked;

// what this browser decodes (fallbackProfile's can)
function probeCan(): Can {
  const v = document.createElement('video'),
    c = (t: string) => {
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
// The plan for this browser. want = the audio track (Jellyfin index) the copy should carry; else
// the series' remembered language; else the server's own pick for this account (its language
// preference or remembered choice: the item's DefaultAudioStreamIndex). Always asked for by
// index: left to the server, a file could come back "plays as is" judged on the account's track
// while the browser plays directSound()'s. A file that would come down as is but sounds like another
// track, or whose sound isn't known (plan.mixed: Show A S2's dual-audio MKVs), is converted instead (the
// picture copied: DirectPlayError only, measured 2026-11-10), so the copy holds the wanted track.
// At the Smaller quality the request carries capFor()'s cap.
export function getPlan(itemId: string, wanted?: number | null): Promise<Plan> {
  const have = st.plans[itemId],
    qual = quality();
  // (the same test the dialog applies: a cached plan it rejects here would ask again forever)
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
        DeviceProfile: downloadProfile(fallbackProfile(probeCan()), cap),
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
        how.how === 'original' && (how.mixed || (want != null && how.audio && how.audio.index !== want))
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
        if (planCurrent(plan)) st.plans[itemId] = plan; // (not one the quality changed under)
        return plan;
      });
  });
}
// a stopped original of this item, same source: it resumes, whatever the quality
function resumable(itemId: string, ms0: ItemSource | undefined): boolean {
  const prev = st.idx?.copies[itemId];
  return !!prev && prev.kind === 'original' && !prev.complete && !prev.stale && !!ms0 && prev.msId === ms0.Id;
}
// (lang: the show's sound it was planned with -- changed since, it plans again in the new one)
function planCurrent(plan: Plan): boolean {
  return (
    plan.how === 'refuse' ||
    (plan.quality === quality() &&
      plan.bps === smallBps(plan.itemId) &&
      plan.resuming === resumable(plan.itemId, plan.ms0) &&
      plan.lang === pref(langKey(plan.item), ''))
  );
}
// How a listed movie comes: 'convert' (in pieces), 'original' (it plays as it is, so there's nothing
// to cut: whole), 'refuse'; '' until its plan is known (asked for here; again after a failure).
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
// it can't come in pieces, so it comes as one file: it plays as it is, or (all of it wanted) the server
// has no room to keep its conversion
export function wholeOnly(itemId: string): boolean {
  const id = String(itemId).toLowerCase(),
    how = movieHow(id);
  return how === 'original' || (how === 'convert' && wantWhole(id) && noCache.has(id));
}
