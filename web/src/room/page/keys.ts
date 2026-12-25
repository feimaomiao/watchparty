// The keyboard, for the player.
import { R } from './core.ts';
import { isField } from '../fullscreen.ts';

export function wireKeys(): void {
  document.addEventListener('keydown', e => {
    if (document.body.classList.contains('wp-nav-open')) return; // (the menu or Settings: home/sheets.ts)
    // (with the focus in Sound, subtitles and quality it is that one's: ui/popover.tsx)
    if (e.key === 'Escape' && !e.isComposing && R.shown.bar.get().open) return R.shown.bar.set({ open: false });
    if (!isField(e.target)) press(e);
  });
}
function press(e: KeyboardEvent): void {
  const once = !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey;
  switch (e.key) {
    case ' ':
    case 'k':
      e.preventDefault();
      return R.togglePlay('key');
    case 'ArrowLeft':
    case 'j':
      return R.seekRoom(R.curPos() - 10);
    case 'ArrowRight':
    case 'l':
      return R.seekRoom(R.curPos() + 10);
    case 'f':
      return R.toggleFullscreen();
    case 'Escape':
      if (!document.fullscreenElement) R.leaveHome();
      return;
    case 'm':
      if (once) R.toggleMute();
      return;
    case 's':
      if (once) R.skipKey();
      return;
    case 'c':
      if (once) R.cancelNext();
      return;
    case 'ArrowUp':
    case 'ArrowDown': {
      e.preventDefault();
      const by = e.shiftKey ? 1 : 5; // Shift: the fine step
      R.setVolume(Math.round(R.shown.bar.get().volume + (e.key === 'ArrowUp' ? by : -by)) / 100);
    }
  }
}
