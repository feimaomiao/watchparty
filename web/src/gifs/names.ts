// What a GIF may be called and weigh, and who may remove one. The server judges (watchparty/chat/gifs.py).

/** Its GIF_MAX: this saves the sending. */
export const GIF_MAX = 8 * 1024 * 1024;

/** A name to start from, out of the file's: its extension off, and what a name can't have as _. */
export function gifName(file: string | null | undefined): string {
  const n = (file ?? '')
    .replace(/\.[^.]*$/, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, 32)
    .replace(/_+$/, '');
  return n.length > 1 ? n : '';
}
/** Whoever added it may, and whoever made the room (roomgifs.py remove). */
export function mayRemove(gif: { by: string }, me: string, meta: { by?: string } | null | undefined): boolean {
  return !!me && (gif.by === me || meta?.by === me);
}
