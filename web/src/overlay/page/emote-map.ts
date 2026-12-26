import { host } from '../../room/host.ts';
import { readConfig } from '../../shared/config.ts';
import { lookUp } from '../../shared/dict.ts';
import type { Gif, OwnGif } from '../../shared/protocol.gen.ts';
import { emoteChangeLines, readEmotes } from '../emotes.ts';
import { asMine, mergeEmotes } from '../gifs.ts';
import { sysDisplayText } from '../words.ts';
import { show } from './chat.ts';
import { BASE, state } from './core.ts';
import { noteBuild } from './lines.ts';
import { notice } from './notices.ts';
import { redrawEmotes } from './rows.ts';
import { pageReport } from './telemetry.ts';
import { picker, trayPicker } from './to-pick.ts';

const WARM_MAX = 300;
const WARM_AT_ONCE = 3;

function emotesUrl(): string {
  const group = host().group();
  return BASE + '/emotes.json?room=' + group.replace(/^room:/, '');
}
function emotesChanged(): void {
  state.emoteMap = mergeEmotes(state.emotes7, state.gifs, BASE);
  redrawEmotes();
  toPickChanged();
}
function toPickChanged(): void {
  picker.look();
  trayPicker.look();
}
export function setGifs(list: Gif[] | undefined): void {
  state.gifs = list ?? [];
  emotesChanged();
}
export function setMyGifs(list: OwnGif[] | undefined): void {
  state.myGifs = asMine(list);
  toPickChanged();
}
// (a picture asked for before the page has loaded holds `load` back, and the tab's spinner with it)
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
export function loadEmotes(): void {
  host()
    .config()
    .then(function (x) {
      const cfg = readConfig(x);
      if (!cfg) return;
      noteBuild(cfg.build);
      pageReport(cfg);
      if (cfg.instanceName) show({ title: cfg.instanceName });
    })
    .catch(function () {});
  if (state.emoteFetching) {
    state.emotePending = true;
    return;
  }
  state.emoteFetching = true;
  const url = emotesUrl(),
    pre = window.__wpEmotesPrefetch;
  window.__wpEmotesPrefetch = null;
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
      if (state.emoteMapLoaded && Object.keys(state.emotes7).length) {
        const lines = emoteChangeLines(state.emotes7, next, 6);
        if (lines.length) notice(lines.map(sysDisplayText).join(' · '));
      }
      state.emotes7 = next;
      state.emoteMapLoaded = true;
      emotesChanged();
      warmEmotes();
    })
    .catch(function () {})
    .then(function () {
      state.emoteFetching = false;
      if (state.emotePending) {
        state.emotePending = false;
        loadEmotes();
      }
    });
}
