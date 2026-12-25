// Light or dark: this viewer's choice for this browser (wp_mode; Settings, Appearance: room/parts/colors.tsx), on <html>
// before the stylesheet is in, so nothing flashes. Dark without one. 'auto' follows the device as it changes.
import { lsGet } from '../shared/storage.ts';

export function followMode(): void {
  const device = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : null,
    page = document.documentElement;
  const show = (): void => {
    const mode = lsGet('wp_mode');
    if (mode === 'light' || (mode === 'auto' && device?.matches)) page.setAttribute('data-wp-mode', 'light');
    else page.removeAttribute('data-wp-mode');
  };
  show();
  window.addEventListener('wp-mode', show); // picked on this page,
  window.addEventListener('storage', show); // or in another tab
  device?.addEventListener('change', show);
}
