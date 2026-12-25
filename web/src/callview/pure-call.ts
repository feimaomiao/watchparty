// ---- pure call on/off (dock ⛶ or Settings; spec 2026-10-10 §2) ----
// It's the whole call's mode: the switch goes to the server, and everyone's stage follows the
// call-state that comes back. On while something plays: this page pauses the room's playback
// (through its timeline, so everyone stays in step) and leaves a player fullscreen that would hide
// the stage. Off never resumes the movie.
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
