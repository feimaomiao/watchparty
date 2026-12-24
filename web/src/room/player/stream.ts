// A load played from Jellyfin: the file itself, or what it converts it to, through hls.js.
import { CodedError } from '../../shared/errors.ts';
import { directSound } from '../../shared/jellyfin.ts';
import type { Player } from '../app.ts';
import { hlsRecovery, lateLoad } from '../loading.ts';
import { streamSoundOk } from '../tracks.ts';
import { loadFrom, trueTimeLoader } from '../true-time.ts';
import { directUrl, fromHere } from './asks.ts';
import type { PlayAnswer } from './asks.ts';
import { copyHere } from './copies.ts';
import { R, abs, msg } from './from-room.ts';
import { errorKind, hlsWhy, loadHls, netWait } from './hls.ts';
import type { HlsPlayer } from './hls.ts';
import { clearSrc, setSrc } from './media-src.ts';
import { failed, playDone } from './play-row.ts';

const RELOAD_WAIT_MS = 5000, // a stream given up on loads again from scratch after this
  TP_KEEP = 400, // fragments kept, of what the page measures with
  FRAGS_KEEP = 60;

export function stream(me: Player, v: HTMLVideoElement, play: PlayAnswer): void {
  const { ms } = play;
  me.stage = 'media';
  me.jf = true; // Jellyfin's own stream (not a copy): room-sync.ts may load it again (reloadAt)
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
    me.failWhy = 'no MediaSource'; // (no second try: it would go the same way)
    failed("This browser can't play a video the server has to convert.");
    return;
  }
  // a deep buffer (600 s; the byte cap above Chrome's MSE quota): a stall-proof bank, and
  // what downloads alongside the stream judge by
  const hls = (me.hls = new Hls({
    startPosition: loadFrom(me.startAt), // (the room's own jump to startAt follows: sync/player.ts apply)
    fLoader: trueTimeLoader(Hls.DefaultConfig.loader), // each piece at its real time
    maxBufferLength: 600,
    maxMaxBufferLength: 600,
    maxBufferSize: 200e6,
    backBufferLength: 90
  }));
  // how late hls.js puts the picture, the last time it timed it: 0 with the loader above
  hls.on(Hls.Events.INIT_PTS_FOUND, (_, { initPTS, timescale }) => {
    if (R.P !== me || typeof initPTS !== 'number' || !timescale || !(timescale > 0)) return;
    me.ptsShift = Math.round((-initPTS / timescale) * 1000) / 1000;
  });
  measure(me, hls, Hls.Events);
  const recovered = { net: 0, media: 0, pos: null };
  hls.on(Hls.Events.ERROR, (_, d) => {
    if (!d.fatal || R.P !== me) return;
    // the browser refused this stream's video (HEVC in fMP4): the same item again as H.264
    if (d.details === 'bufferAppendError' && !me.h264) {
      playDone('failed');
      const { noCopy, why } = me;
      R.loadItem(me.item, { ...fromHere(me), h264: true, noCopy, why, trigger: 'fallback' });
      return;
    }
    // (the playlist itself didn't come: loading on can't fetch it again, only a fresh load can)
    const act = d.details?.startsWith('manifest') ? 'fail' : hlsRecovery(recovered, errorKind(d, Hls), v.currentTime);
    // (a moment first, longer each time: 2026-11-25 Jellyfin was restarting its encode at the seek,
    // and five loads at once all failed inside it)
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
/** What came in and how fast, for the link's measure and the telemetry. */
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
// A stream that won't recover: loaded once more from scratch, as Retry would (a fallback from a copy
// asks for the copy or its pieces again: one gone is no longer offered), then the Retry message.
function giveUp(me: Player, text: string, why: string): void {
  me.failWhy = why;
  if (lateLoad(me.tries) === 'fail') {
    failed(text);
    return;
  }
  playDone('failed');
  // (after a moment: what broke it -- Jellyfin restarting an encode -- may still be going on)
  if (me.retryT) return;
  msg('Reconnecting to the stream…');
  me.retryT = setTimeout(() => {
    if (R.P !== me || R.failed) return;
    R.loadItem(me.item, {
      ...fromHere(me),
      burn: me.burn,
      noDirect: me.noDirect,
      // (a copy that failed and is still here stays out of it: it would fail again)
      noCopy: me.noCopy && !(me.why === 'copy-failed' && !copyHere(me.item)),
      why: me.why,
      trigger: 'retry',
      tries: me.tries + 1
    });
  }, RELOAD_WAIT_MS);
}
