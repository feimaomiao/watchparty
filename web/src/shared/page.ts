/** The overlay's pop-up stack (chat-overlay.js). `key`: a notice with the same one takes the last one's place. */
export interface Notices {
  show(text: string, key?: string | null, icon?: string): void;
}

declare global {
  interface Window {
    __WATCHPARTY_BASE?: string;
    __wpBase?: string;
    __wpNotice?: Notices;
  }
}

export const serverPath = (): string => (window.__WATCHPARTY_BASE ?? '').replace(/\/+$/, '');

export function serverUrl(): string {
  const base = serverPath();
  return /^[a-z][a-z0-9+.-]*:/i.test(base) ? base : location.origin + base;
}
