// Fullscreen is the whole page: the bars lie over the picture and go after IDLE_MS without the mouse.
import { roomApp } from './app.ts';
import { el } from './dom.ts';
import { say } from './shown.ts';

/** Where typing belongs to the page's own controls, not to the player. */
export const isField = (e: unknown): boolean => e instanceof Element && /INPUT|SELECT|TEXTAREA/.test(e.tagName);

const IDLE_MS = 3000;
let idle: number | undefined;
/** Somebody is there: the bars are up, and go IDLE_MS on. */
export function wake(): void {
  const page = document.body.classList;
  page.remove('wp-idle');
  clearTimeout(idle);
  if (!page.contains('wp-fs')) return;
  idle = setTimeout(() => {
    const { shown, search } = roomApp(),
      busy =
        shown.bar.get().open ||
        shown.clock.get().held !== null ||
        page.contains('wp-settings-open') ||
        !!search.store.get().found.length ||
        isField(document.activeElement);
    if (busy) wake();
    else page.add('wp-idle');
  }, IDLE_MS);
}
export function wireFullscreen(): void {
  for (const k of ['mousemove', 'mousedown', 'keydown', 'touchstart']) document.addEventListener(k, wake, true);
  document.addEventListener('fullscreenchange', () => {
    const fs = !!document.fullscreenElement;
    document.body.classList.toggle('wp-fs', fs);
    el('wp-top').classList.toggle('wp-dark', fs); // (over the picture then: dark on a light page too)
    el('wp-bar').classList.toggle('wp-dark', fs);
    say(roomApp().shown.bar, { full: fs });
    wake();
  });
}
