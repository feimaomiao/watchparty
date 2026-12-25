// What the <video> says while its load is the room's player.
import type { Player } from '../app.ts';
import { toggleFullscreen } from './bar.ts';
import { copyGone } from './copies.ts';
import { dropFrame } from './frame.ts';
import { R } from '../page/core.ts';
import { msg } from '../page/stage.ts';
import { loadTook } from './load-time.ts';
import { subtitlesOf } from './menus.ts';
import { failed, playDone } from './play-row.ts';
import { reportPlaying } from './session.ts';
import { setSub } from './subs.ts';

const STALL_MS = 1000;
let waitTimer: number | undefined;

export function wireVideo(me: Player, v: HTMLVideoElement): void {
  const isOn = (): boolean => R.P === me;
  v.addEventListener('loadedmetadata', () => {
    if (!isOn()) return;
    const first = !me.meta; // (hls.recoverMediaError() fires it again: keep the subtitles and the message)
    me.meta = true;
    if (first) {
      msg('');
      setSub(subtitlesOf(me).chosen); // (may load it again, with a subtitle burned in)
    }
    reportPlaying(me);
    R.apply();
  });
  v.addEventListener('seeked', () => {
    R.seeking = false;
    R.checkReady();
  });
  v.addEventListener('playing', () => {
    if (!isOn()) return;
    dropFrame();
    R.infoPlayed();
  });
  v.addEventListener('canplay', () => R.checkReady());
  v.addEventListener('canplay', () => {
    if (!isOn()) return;
    playDone('ok');
    loadTook(me);
    if (!v.seeking) dropFrame();
  });
  v.addEventListener('progress', () => R.checkReady());
  // a stall that lasts: the room waits for us (for however long: nobody is left behind)
  v.addEventListener('waiting', () => {
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => R.sayStalled(v), STALL_MS);
  });
  v.addEventListener('ended', () => {
    if (isOn()) R.sendEnded();
  });
  v.addEventListener('error', () => {
    if (isOn() && !me.hls) refused(me, v.error?.code);
  });
  v.addEventListener('click', e => R.togglePlay(e));
  v.addEventListener('dblclick', toggleFullscreen);
}
/** The file it plays by itself won't load, or won't go on. */
function refused(me: Player, code: number | undefined): void {
  // a whole copy that won't play: the same place, streamed (a decode error: the file itself is
  // bad, so it's not offered again; anything else may pass, and the next load tries it)
  if (me.copy) {
    if (code === MediaError.MEDIA_ERR_DECODE) window.__wpLocalCopy?.copyBad(me.item);
    playDone('failed');
    // (deleted here meanwhile: the movie's pieces, if it has any, before a stream)
    const noCopy = !copyGone(me);
    R.loadAgain(me, { noCopy, why: 'copy-failed', trigger: 'fallback' });
    return;
  }
  // a file played directly that won't load (refused cross-origin, a format it can't take): once more as a stream
  if (me.method === 'DirectPlay' && !me.noDirect) {
    playDone('failed');
    R.loadAgain(me, { noDirect: true, trigger: 'fallback', tries: 0 });
    return;
  }
  failed('Playback failed (error ' + code + ').');
}
