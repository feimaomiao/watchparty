// The room's page: what is wired as it starts.
import type { CopyJob } from '../../copies/app.ts';
import { BASE, R } from './core.ts';
import { el, onClick, setIcon } from '../dom.ts';
import { wireFullscreen } from './fullscreen.ts';
import { wireKeys } from './keys.ts';
import { qualityMenu } from './quality.ts';
import { say } from '../shown.ts';
import { dlText } from '../shows.ts';

export function wireUi(): void {
  wireFullscreen();
  R.applyVolume(); // (kept in this browser)
  qualityMenu();
  onClick('wp-copy', copyLink);
  R.wireShows();
  wireHome();
  setInterval(() => R.sendCopyState(), 15000); // how much of what's on this browser holds (Settings, Shows)
  wireDownload();
  wireKeys();
  // The page goes: Jellyfin hears Stopped, the transcode ends. Two listeners, of which the second does what the first didn't
  // get to: Firefox ends one script of a tab that is closing, whichever runs at that moment, and only that one (its setting
  // dom.abort_script_on_child_shutdown; 2026-12-25, Firefox 156)
  let told: Event | null = null;
  const stopped = (leaving: Event): void => {
    if (told === leaving || !R.P?.reported) return;
    void R.report('Stopped');
    told = leaving;
  };
  window.addEventListener('pagehide', stopped, true);
  window.addEventListener('pagehide', stopped);
}

function copyLink(): void {
  const link = location.origin + BASE + '/room/' + R.roomId,
    b = el('wp-copy');
  (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject(new Error('no clipboard'))).then(
    () => {
      setIcon(b, 'check');
      b.classList.add('wp-done');
      b.title = 'Copied';
      setTimeout(() => {
        setIcon(b, 'link');
        b.classList.remove('wp-done');
        b.title = "Copy this room's link";
      }, 1500);
    },
    () => void window.prompt('Room link:', link)
  );
}

// ← Room while an item is on: the room's home first (info/view.ts goHome), the picture in a small window;
// from there, or with nothing on, ← Home page: the homepage (a middle or modified click opens that as usual)
function wireHome(): void {
  el('wp-homelink').setAttribute('href', BASE + '/');
  onClick('wp-homelink', e => {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (R.goHome()) e.preventDefault();
  });
  onClick('wp-mini', () => R.leaveHome());
}

// this browser's download under way, in the bar
function wireDownload(): void {
  setInterval(() => {
    const j = window.__wpLocalCopy?.job(),
      text = dlText(j);
    const copy = j && text ? { text, title: (j.name || 'A party copy') + ' — ' + howIt(j) + ': ' + j.text } : null;
    say(R.shown.bar, { copy });
  }, 1000);
}
function howIt(j: CopyJob): string {
  if (!j.share) return 'downloading';
  return (
    'downloading alongside the stream (' + (j.mode === 'tail' ? 'it holds the rest of the episode' : 'paced') + ')'
  );
}
