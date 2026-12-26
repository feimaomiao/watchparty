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
      setSub(subtitlesOf(me).chosen);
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
function refused(me: Player, code: number | undefined): void {
  if (me.copy) {
    if (code === MediaError.MEDIA_ERR_DECODE) window.__wpLocalCopy?.copyBad(me.item);
    playDone('failed');
    const noCopy = !copyGone(me);
    R.loadAgain(me, { kind: 'fallback', noCopy, why: 'copy-failed', tries: me.tries });
    return;
  }
  if (me.method === 'DirectPlay' && !me.noDirect) {
    playDone('failed');
    R.loadAgain(me, { kind: 'fallback', noDirect: true });
    return;
  }
  failed('Playback failed (error ' + code + ').');
}
