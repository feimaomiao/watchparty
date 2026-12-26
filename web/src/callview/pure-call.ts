import { moviePlaying } from '../overlay/call.ts';
import { state } from '../overlay/page/core.ts';
import { host } from '../room/host.ts';
import { movieVideo } from '../shared/movie-video.ts';

export function setPureCall(on: boolean): void {
  const c = window.__wpCall;
  if (!c?.setRoomPure || !state.callSnap?.inCall) return;
  const paused = on ? pauseForPure() : false;
  c.setRoomPure(on, paused);
  c.reportEvent?.({ ev: 'pure', detail: (on ? 'on' : 'off') + (paused ? ' paused' : '') });
}
function pauseForPure(): boolean {
  if (!moviePlaying(movieVideo())) return false;
  const fs = document.fullscreenElement;
  if (fs && fs !== document.documentElement) document.exitFullscreen().then(null, () => {});
  try {
    host().pause();
  } catch {}
  return true;
}
