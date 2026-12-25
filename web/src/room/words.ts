// How the room says a time, a length and an item's name.
import type { Item } from '../shared/jellyfin.ts';

const two = (n: number): string => (n < 10 ? '0' : '') + n;

export function fmtTime(sec: number | null | undefined): string {
  const s = Math.max(0, Math.floor(sec || 0)),
    h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  return (h ? h + ':' + two(m) : m) + ':' + two(s % 60);
}
// 'about 6 s', 'about 40 s', 'about 2 min'
export function aboutS(s: number): string {
  if (s >= 90) return 'about ' + Math.round(s / 60) + ' min';
  return 'about ' + (s > 10 ? Math.round(s / 5) * 5 : Math.max(1, Math.round(s))) + ' s';
}
export function itemTitle(it: Item | null | undefined): string {
  if (!it) return '';
  return it.Type === 'Episode'
    ? it.SeriesName + ' — S' + (it.ParentIndexNumber || 0) + 'E' + (it.IndexNumber || 0) + ' ' + it.Name
    : (it.Name ?? '');
}
export function epLabel(e: Item | null | undefined): string {
  return e ? 'S' + (e.ParentIndexNumber || 0) + 'E' + (e.IndexNumber || 0) + (e.Name ? ' ' + e.Name : '') : '';
}

export function ago(s: number): string {
  const sec = Math.max(0, Math.round(s));
  if (sec < 90) return 'just now';
  if (sec < 3600) return Math.round(sec / 60) + ' min ago';
  if (sec < 86400 * 2) return Math.round(sec / 3600) + ' h ago';
  return Math.round(sec / 86400) + ' days ago';
}
