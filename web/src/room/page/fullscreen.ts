import { el } from '../dom.ts';
import { R } from './core.ts';
import { say } from '../shown.ts';

export const isField = (e: unknown): boolean => e instanceof Element && /INPUT|SELECT|TEXTAREA/.test(e.tagName);

const IDLE_MS = 3000;
let idle: number | undefined;
export function wake(): void {
  const page = document.body.classList;
  page.remove('wp-idle');
  clearTimeout(idle);
  if (!page.contains('wp-fs')) return;
  idle = setTimeout(() => {
    const { shown, search } = R,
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
    el('wp-top').classList.toggle('wp-dark', fs);
    el('wp-bar').classList.toggle('wp-dark', fs);
    say(R.shown.bar, { full: fs });
    wake();
  });
}
