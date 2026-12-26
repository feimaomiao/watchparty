export const GIF_MAX = 8 * 1024 * 1024;

export function gifName(file: string | null | undefined): string {
  const n = (file ?? '')
    .replace(/\.[^.]*$/, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, 32)
    .replace(/_+$/, '');
  return n.length > 1 ? n : '';
}
export function mayRemove(gif: { by: string }, me: string, meta: { by?: string } | null | undefined): boolean {
  return !!me && (gif.by === me || meta?.by === me);
}
