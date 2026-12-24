// The keyboard, for the player.
import { R } from './core.ts';
import { el, input } from '../dom.ts';
import { isField } from '../fullscreen.ts';

export function wireKeys(): void {
  document.addEventListener('keydown', e => {
    if (document.body.classList.contains('wp-nav-open')) return; // (the menu or Settings: room-home.js's)
    const pop = el('wp-avpop');
    if (e.key === 'Escape' && !e.isComposing && !pop.hidden) {
      // Escape closes the open popover first, from a field inside it too, and focus that was in it goes
      // back to the button that opens it (not lost to the page)
      const had = pop.contains(document.activeElement);
      pop.hidden = true;
      if (had) el('wp-avbtn').focus();
      return;
    }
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
      R.setVolume(Math.round(+input('wp-vol').value + (e.key === 'ArrowUp' ? by : -by)) / 100);
    }
  }
}
