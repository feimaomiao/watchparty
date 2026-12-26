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
  window.addEventListener('wp-mode', show);
  window.addEventListener('storage', show);
  device?.addEventListener('change', show);
}
