// What the page itself says to its scripts: where this server is, and the overlay's pop-ups.

/** The overlay's pop-up stack (chat-overlay.js). `key`: a notice with the same one takes the last one's place. */
export interface Notices {
  show(text: string, key?: string | null, icon?: string): void;
}

declare global {
  interface Window {
    /** The path this server is served under, '' at the root (room.html). */
    __WATCHPARTY_BASE?: string;
    /** This server, whole (chat-overlay.js: there once the overlay is). */
    __wpBase?: string;
    __wpNotice?: Notices;
  }
}

/** The path this server is served under, without a slash at its end. */
export const serverPath = (): string => (window.__WATCHPARTY_BASE ?? '').replace(/\/+$/, '');

/** This server, whole. */
export function serverUrl(): string {
  const base = serverPath();
  return /^[a-z][a-z0-9+.-]*:/i.test(base) ? base : location.origin + base;
}
