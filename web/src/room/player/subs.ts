// The subtitle that is on, drawn here: text by this page, ASS by libass, pictures by libpgs. One Jellyfin draws into
// the picture is another load.
import type { Player } from '../app.ts';
import { el } from '../dom.ts';
import { AFRESH } from '../loading.ts';
import { subtitlePath } from '../jellyfin-address.ts';
import { cuesAt, parseVtt } from '../subtitles.ts';
import type { Cue } from '../subtitles.ts';
import { streamsOf, subtitleKind } from '../tracks.ts';
import { R } from '../page/core.ts';
import { msg } from '../page/stage.ts';
import { withKey } from '../page/jellyfin.ts';
import { subChanged } from './menus.ts';
import { here, loadOctopus, loadPgs } from './renderers.ts';
import { scheduleSync, subOffset, syncFmt } from './sub-timing.ts';

const FAILED = 'These subtitles failed to load.',
  // Jellyfin reads the whole film for the first of its subtitles: 18 s for an episode, 11 minutes for a 20 GB one
  LATE = 'Getting the subtitles ready. The first time, this can take a few minutes.',
  LATE_MS = 2000;

export function dropSubs(p: Player): void {
  for (const r of [p.octo, p.pgs])
    try {
      r?.dispose();
    } catch {}
  p.octo = null;
  p.pgs = null;
  p.cues = null;
  el('wp-textsubs').textContent = '';
}
let turn = 0; // counts setSub()s: what an earlier one still loads is for nothing, even for the same subtitle
/** Puts a subtitle on, by its index; -1: none. */
export function setSub(index: number): void {
  const p = R.P,
    ms = p?.ms;
  if (!p || !ms) return;
  dropSubs(p);
  if (R.shown.stage.get().said?.text === FAILED) msg(''); // (it was the last one's)
  const mine = ++turn,
    isOn = (): boolean => R.P === p && turn === mine,
    failed = (): void => {
      if (isOn()) msg(FAILED);
    };
  p.subNow = index;
  subChanged(p, index);
  const s = streamsOf(ms, 'Subtitle').find(x => x.Index === index),
    kind = s ? subtitleKind(s.Codec) : null;
  scheduleSync(p, s ? index : null, kind);
  // one drawn into the picture comes and goes with a load
  const burn = kind === 'burn' ? index : undefined;
  if ((p.burn ?? undefined) !== burn) {
    R.loadAgain(p, { ...AFRESH, sub: index, burn, trigger: 'track' });
    return;
  }
  if (!s || !kind || kind === 'burn') return;
  // the room's synced copy of this subtitle (a fix that changes speed: subsync.py), else Jellyfin's
  const sf = R.subfiles[p.item],
    synced = sf && sf.sub === index && sf.fmt === syncFmt(kind) ? here('subsync/file/' + sf.key + '.' + sf.fmt) : null,
    url = synced ?? withKey(s.DeliveryUrl ?? subtitlePath(p.item, ms.Id, index, kind)),
    late = setTimeout(() => {
      if (isOn()) R.notice(LATE, 'subtitles');
    }, LATE_MS);
  const shown =
    kind === 'text'
      ? showText(p, url, isOn)
      : kind === 'ass'
        ? showAss(p, index, url, !!synced, isOn, failed)
        : showPgs(p, url, isOn);
  shown.catch(failed).finally(() => clearTimeout(late));
}
type IsOn = () => boolean; // it is still the subtitle that is on

// -- text --
async function getText(url: string, headers?: Record<string, string>): Promise<string> {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error('subs ' + r.status);
  return r.text();
}
async function showText(p: Player, url: string, isOn: IsOn): Promise<void> {
  const cues = parseVtt(await getText(url));
  if (!isOn()) return;
  p.cues = cues;
  startText();
}
// A text track's lines, drawn each frame -- only while one is loaded (startText; dropSubs clears the
// line), and looked up again only when the time moved or the offset changed (not while paused)
const drawn: { on: boolean; cues: Cue[] | null; t: number } = { on: false, cues: null, t: NaN };
function drawText(): void {
  const p = R.P;
  if (!p?.cues || !p.v) {
    drawn.on = false;
    drawn.cues = null;
    return;
  }
  const t = p.v.currentTime + subOffset();
  if (p.cues !== drawn.cues || t !== drawn.t) {
    drawn.cues = p.cues;
    drawn.t = t;
    const s = cuesAt(p.cues, t),
      line = el('wp-textsubs');
    if (line.textContent !== s) line.textContent = s;
  }
  requestAnimationFrame(drawText);
}
function startText(): void {
  if (drawn.on) return;
  drawn.on = true;
  requestAnimationFrame(drawText);
}

// -- ASS --
// Its text comes from our server (subsync.py /subs: Jellyfin's, gzipped; or a synced copy), kept for
// the last few tracks: Jellyfin sends Stream.ass whole, uncompressed and uncached, and Show A S2's are
// 17 MB (2026-11-10: they showed up late, refetched on every load). null when it can't be had: the
// caller falls back to Jellyfin's URL.
const ASS_KEEP = 3;
let assKept: { url: string; text: Promise<string | null> }[] = [];
function assText(url: string): Promise<string | null> {
  const was = assKept.find(k => k.url === url);
  if (was) return was.text;
  const text = getText(url, { 'X-WP-Token': R.A?.token ?? '' }).catch(() => {
    assKept = assKept.filter(k => k.url !== url); // (not kept: asked again next time)
    return null;
  });
  assKept = [{ url, text }, ...assKept].slice(0, ASS_KEEP);
  return text;
}
async function showAss(
  p: Player,
  index: number,
  url: string,
  synced: boolean,
  isOn: IsOn,
  failed: () => void
): Promise<void> {
  const { ms, v } = p,
    ours = synced ? url : here('subs/' + p.item + '/' + ms?.Id + '/' + index + '.ass');
  const [Octopus, text] = await Promise.all([loadOctopus(), assText(ours)]);
  if (!isOn() || !v) return;
  const fonts = (ms?.MediaAttachments ?? []).flatMap(a =>
    a.DeliveryUrl && /font|ttf|otf/i.test((a.MimeType || '') + (a.FileName || '')) ? [withKey(a.DeliveryUrl)] : []
  );
  const worker = here('subtitles-octopus-worker.js');
  p.octo = new Octopus({
    video: v,
    fonts,
    fallbackFont: here('libass-default.woff2'),
    workerUrl: worker,
    legacyWorkerUrl: worker,
    timeOffset: subOffset(), // (now: it may have changed while the file loaded)
    ...(text === null ? { subUrl: url } : { subContent: text }), // (ours failed: Jellyfin's, whole)
    onError: failed,
    // libass hears the time only from the video's timeupdate / seeking / playing: turned on while
    // the room is paused, it drew nothing until someone played or seeked. Told once it's up.
    onReady: () => {
      if (R.P === p && p.octo && v.paused) p.octo.setCurrentTime(v.currentTime + p.octo.timeOffset);
    }
  });
}

// -- pictures --
async function showPgs(p: Player, url: string, isOn: IsOn): Promise<void> {
  const Pgs = await loadPgs();
  if (!isOn() || !p.v) return;
  p.pgs = new Pgs({
    video: p.v,
    subUrl: url,
    workerUrl: here('libpgs.worker.js'),
    timeOffset: subOffset(),
    aspectRatio: 'contain'
  });
  await p.pgs.ready;
}
