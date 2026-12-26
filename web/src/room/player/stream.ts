import { CodedError } from '../../shared/errors.ts';
import { directSound } from '../../shared/jellyfin.ts';
import type { Player } from '../app.ts';
import { hlsRecovery, lateLoad } from '../loading.ts';
import { streamSoundOk } from '../tracks.ts';
import { loadFrom, trueTimeLoader } from '../true-time.ts';
import { directUrl } from './asks.ts';
import type { PlayAnswer } from './asks.ts';
import { copyHere } from './copies.ts';
import { R } from '../page/core.ts';
import { abs } from '../page/jellyfin.ts';
import { msg } from '../page/stage.ts';
import { errorKind, hlsWhy, loadHls, netWait } from './hls.ts';
import type { HlsPlayer } from './hls.ts';
import { clearSrc, setSrc } from './media-src.ts';
import { failed, playDone } from './play-row.ts';

const RELOAD_WAIT_MS = 5000,
  TP_KEEP = 400,
  FRAGS_KEEP = 60;

export function stream(me: Player, v: HTMLVideoElement, play: PlayAnswer): void {
  const { ms } = play;
  me.stage = 'media';
  me.jf = true;
  if (ms.SupportsDirectPlay && !play.noDirect && me.burn == null) {
    me.kind = 'file';
    me.method = 'DirectPlay';
    me.sound = directSound(ms)?.Index ?? null;
    setSrc(me, v, directUrl(me.item, play), true);
    return;
  }
  const url = ms.TranscodingUrl;
  if (!url) throw new CodedError('nosource', 'Jellyfin offered no way to play it in this browser');
  if (!streamSoundOk(ms, play.profile))
    throw new CodedError('nosound', "Jellyfin would send its sound in a format this browser can't play");
  clearSrc(me, v);
  me.kind = 'hls';
  me.method = ms.SupportsDirectStream ? 'DirectStream' : 'Transcode';
  const heard = /[?&]AudioStreamIndex=(\d+)/i.exec(url);
  me.sound = heard ? +(heard[1] ?? NaN) : (ms.DefaultAudioStreamIndex ?? null);
  void converted(me, v, abs(url));
}
async function converted(me: Player, v: HTMLVideoElement, url: string): Promise<void> {
  const Hls = await loadHls().catch(() => null);
  if (R.P !== me) return;
  if (!Hls) {
    giveUp(me, "Part of the player didn't load.", 'hls.min.js');
    return;
  }
  if (!Hls.isSupported()) {
    me.failWhy = 'no MediaSource';
    failed("This browser can't play a video the server has to convert.");
    return;
  }
  // (maxBufferSize is above Chrome's MSE quota)
  const hls = (me.hls = new Hls({
    startPosition: loadFrom(me.startAt),
    fLoader: trueTimeLoader(Hls.DefaultConfig.loader),
    maxBufferLength: 600,
    maxMaxBufferLength: 600,
    maxBufferSize: 200e6,
    backBufferLength: 90
  }));
  hls.on(Hls.Events.INIT_PTS_FOUND, (_, { initPTS, timescale }) => {
    if (R.P !== me || typeof initPTS !== 'number' || !timescale || !(timescale > 0)) return;
    me.ptsShift = Math.round((-initPTS / timescale) * 1000) / 1000;
  });
  measure(me, hls, Hls.Events);
  const recovered = { net: 0, media: 0, pos: null };
  hls.on(Hls.Events.ERROR, (_, d) => {
    if (!d.fatal || R.P !== me) return;
    // bufferAppendError: the browser refused this stream's video (HEVC in fMP4)
    if (d.details === 'bufferAppendError' && !me.h264) {
      playDone('failed');
      R.loadAgain(me, { h264: true, trigger: 'fallback', tries: 0 });
      return;
    }
    // (hls.js can't fetch a playlist again by loading on: only a fresh load can)
    const act = d.details?.startsWith('manifest') ? 'fail' : hlsRecovery(recovered, errorKind(d, Hls), v.currentTime);
    // (Jellyfin can still be restarting its encode after a seek)
    if (act === 'net')
      setTimeout(() => {
        if (R.P === me) hls.startLoad();
      }, netWait(recovered.net));
    else if (act === 'media') hls.recoverMediaError();
    else giveUp(me, 'Playback failed (' + d.details + ').', hlsWhy(d));
  });
  hls.loadSource(url);
  hls.attachMedia(v);
}
function measure(me: Player, hls: HlsPlayer, on: NonNullable<Window['Hls']>['Events']): void {
  const abr: NonNullable<Player['abr']> = (me.abr = { tp: [], frags: [] });
  hls.on(on.FRAG_LOADED, (_, { frag: { stats } }) => {
    const s = (stats.loading.end - stats.loading.start) / 1000,
      bytes = stats.loaded || stats.total;
    if (!(s > 0 && bytes > 0)) return;
    abr.tp.push({ t: Date.now() / 1000, bps: (bytes * 8) / s, shared: !!window.__wpLcShare?.() });
    if (abr.tp.length > TP_KEEP) abr.tp.shift();
  });
  hls.on(on.FRAG_BUFFERED, (_, { frag }) => {
    abr.frags.push({ bytes: frag.stats.total, dur: frag.duration, at: Date.now() });
    if (abr.frags.length > FRAGS_KEEP) abr.frags.shift();
  });
}
function giveUp(me: Player, text: string, why: string): void {
  me.failWhy = why;
  if (lateLoad(me.tries) === 'fail') {
    failed(text);
    return;
  }
  playDone('failed');
  if (me.retryT) return;
  msg('Reconnecting to the stream…');
  me.retryT = setTimeout(() => {
    if (R.P !== me || R.failed) return;
    R.loadAgain(me, {
      noCopy: me.noCopy && !(me.why === 'copy-failed' && !copyHere(me.item)),
      trigger: 'retry',
      tries: me.tries + 1
    });
  }, RELOAD_WAIT_MS);
}
