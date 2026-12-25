import { host } from '../../room/host.ts';
import { readConfig } from '../../shared/config.ts';
import { lookUp } from '../../shared/dict.ts';
import type { Gif, OwnGif } from '../../shared/protocol.gen.ts';
import { emoteChangeLines, readEmotes } from '../emotes.ts';
import { asMine, mergeEmotes } from '../gifs.ts';
import { BASE, O, state } from './core.ts';
import { input } from './find.ts';
import { noteBuild } from './lines.ts';
import { notice } from './notices.ts';
import { pickerGifs } from './picker.ts';
import { redrawEmotes } from './rows.ts';
import { pageReport } from './telemetry.ts';
import { sysDisplayText } from '../words.ts';

const WARM_MAX = 300; // 7TV pictures fetched ahead (warmEmotes): ~40 KB each, so ~12 MB, once per browser
const WARM_AT_ONCE = 3; // (a few: the movie may be starting on the same connection)

// A party room's map can be its own (its 7TV sets, in Settings): ?room=<id>; the server falls back to its
// default for a room without any. Read at call time (__wpHost).
function emotesUrl(): string {
  const group = host().group();
  return BASE + '/emotes.json?room=' + group.replace(/^room:/, '');
}
// What names draw has changed (a new 7TV map, a GIF added or removed): the one place state.emoteMap is
// made, and everything on screen that shows emotes follows it.
function emotesChanged(): void {
  state.emoteMap = mergeEmotes(state.emotes7, state.gifs, BASE);
  redrawEmotes();
}
export function setGifs(list: Gif[] | undefined): void {
  state.gifs = list ?? [];
  emotesChanged();
  gifCells();
}
export function setMyGifs(list: OwnGif[] | undefined): void {
  state.myGifs = asMine(list);
  gifCells();
}
// the lists in the picker and the tray, where they have been opened
function gifCells(): void {
  if (state.panel && state.gifSets.has('picker')) pickerGifs(input(state.panel, 'emotesearch').value);
  if (state.gifSets.has('tray')) O.trayGifs();
}
// Fetches the 7TV pictures before anything draws them, the viewer's recent ones first. 7TV's servers can be
// 200 ms away and a first look at an emote takes four round trips, but browsers keep a picture for a year.
// Once the page has loaded: a picture asked for before that holds `load` back, and the tab's spinner with it.
function warmEmotes(): void {
  if (document.readyState !== 'complete') {
    window.addEventListener('load', warmEmotes, { once: true });
    return;
  }
  const map = state.emotes7,
    left = state.recentEmotes
      .concat(Object.keys(map))
      .filter(function (name) {
        const e = lookUp(map, name);
        if (!e || state.warmed.has(e.url)) return false;
        state.warmed.add(e.url);
        return true;
      })
      .slice(0, WARM_MAX);
  function next(): void {
    const e = lookUp(map, left.shift() ?? '');
    if (!e) return;
    const img = new Image();
    img.onload = img.onerror = next;
    if (e.srcset) img.srcset = e.srcset;
    img.src = e.url;
  }
  for (let i = 0; i < WARM_AT_ONCE; i++) next();
}
// The server resolves 7TV sets now; the client just consumes the merged map. Config and
// emotes are independent fetches so a slow/failed one can't hold up the other.
export function loadEmotes(): void {
  host()
    .config()
    .then(function (x) {
      const cfg = readConfig(x);
      if (!cfg) return;
      noteBuild(cfg.build);
      pageReport(cfg);
      if (!cfg.instanceName) return;
      state.instanceName = cfg.instanceName;
      const t = state.panel?.querySelector('.wp-title');
      if (t) t.textContent = cfg.instanceName;
    })
    .catch(function () {});
  // Serialize emote fetches: overlapping requests (e.g. a reconnect's `joined` rev check
  // racing an `emotes` WS frame at nearly the same moment) can resolve out of order and
  // apply the OLDER response last, regressing state.emotes7/emoteRev and misreporting a
  // real addition as "removed". A call that lands while one is already in flight just flags
  // emotePending and returns — no second concurrent fetch — and the settle handler below
  // re-runs loadEmotes() once (after clearing the in-flight flag) so the coalesced update
  // isn't lost.
  if (state.emoteFetching) {
    state.emotePending = true;
    return;
  }
  state.emoteFetching = true;
  // room.html starts this same fetch as the page loads (window.__wpEmotesPrefetch), well before
  // this script runs: the first load takes it over. Once only: anything later wants a newer map.
  const url = emotesUrl(),
    pre = window.__wpEmotesPrefetch;
  window.__wpEmotesPrefetch = null;
  // (resolved first: at the server's root room.html's base is '' and this one is absolute)
  let first: Promise<Response> | undefined;
  try {
    if (pre && new URL(pre.url, location.href).href === new URL(url, location.href).href) first = pre.p;
  } catch {}
  void (first?.catch(() => fetch(url)) ?? fetch(url))
    .then((r): Promise<unknown> => {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    })
    .then(function (d) {
      const { rev, emotes: next } = readEmotes(d);
      state.emoteRev = rev;
      // Silent on first load — otherwise every viewer is told "1500 emotes added". This also
      // covers the empty -> full transition after a cold start or a 7TV outage: as long as
      // state.emotes7 was empty, that's indistinguishable from a genuine first load, so it
      // stays silent too.
      if (state.emoteMapLoaded && Object.keys(state.emotes7).length) {
        const lines = emoteChangeLines(state.emotes7, next, 6);
        if (lines.length) notice(lines.map(sysDisplayText).join(' · ')); // one pop-up per change
      }
      state.emotes7 = next;
      state.emoteMapLoaded = true;
      emotesChanged();
      warmEmotes();
    })
    .catch(function () {})
    .then(function () {
      // keep whatever map we already have on failure; clear the guard BEFORE the re-entrant
      // call below, or it immediately bounces off its own just-set flag and the update is lost
      state.emoteFetching = false;
      if (state.emotePending) {
        state.emotePending = false;
        loadEmotes();
      }
    });
}
