import type { Item } from '../shared/jellyfin.ts';
import { clamp } from './numbers.ts';

export const SLOT_WAIT_MS = 2000;
export function slotTakes(s: { mode: 'lobby' | 'card' | null; was: boolean; phase: string; heldMs: number }): boolean {
  if (s.mode !== 'card') return s.mode === 'lobby';
  return s.was || (s.phase === 'paused' && s.heldMs >= SLOT_WAIT_MS);
}
const TITLE_MS = 2600;
export function titleLinger(quick: boolean, shown: number): number {
  return quick ? clamp(TITLE_MS - shown, 0, TITLE_MS) : 0;
}

export interface Picture {
  id: string;
  type: string;
  tag: string;
  index: number | null;
}
export function infoArt(it: Item | null | undefined): Record<'backdrop' | 'logo' | 'thumb', Picture | null> {
  if (!it) return { backdrop: null, logo: null, thumb: null };
  const tags = it.ImageTags ?? {},
    bd = it.BackdropImageTags ?? [],
    pbd = it.ParentBackdropImageTags ?? [];
  const ref = (id: string | undefined, type: string, tag: string | undefined, index: number | null = null) =>
    id && tag ? { id, type, tag, index } : null;
  const backdrop = ref(it.Id, 'Backdrop', bd[0], 0) || ref(it.ParentBackdropItemId, 'Backdrop', pbd[0], 0);
  const thumb = ref(it.Id, 'Thumb', tags.Thumb) || ref(it.ParentThumbItemId, 'Thumb', it.ParentThumbImageTag);
  return {
    backdrop: backdrop || thumb || (it.Type === 'Episode' ? ref(it.Id, 'Primary', tags.Primary) : null),
    logo: ref(it.Id, 'Logo', tags.Logo) || ref(it.ParentLogoItemId, 'Logo', it.ParentLogoImageTag),
    thumb: thumb || backdrop
  };
}
export function imageUrl(base: string, ref: Picture | null | undefined, w: number): string | null {
  if (!ref) return null;
  return (
    base +
    '/Items/' +
    ref.id +
    '/Images/' +
    ref.type +
    (ref.index != null ? '/' + ref.index : '') +
    '?tag=' +
    encodeURIComponent(ref.tag) +
    '&maxWidth=' +
    w +
    '&quality=85'
  );
}
export function runtimeText(ticks: number | null | undefined): string {
  const m = Math.round((ticks || 0) / 6e8);
  if (m <= 0) return '';
  return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
}
export function infoMeta(it: Item | null | undefined): { k: string; t: string }[] {
  if (!it) return [];
  const out = [],
    y = it.ProductionYear || (it.PremiereDate ? +it.PremiereDate.slice(0, 4) : 0);
  if (it.Type === 'Series' && y) {
    const end = it.EndDate ? +it.EndDate.slice(0, 4) : 0;
    out.push({ k: 'year', t: it.Status === 'Ended' ? (end && end !== y ? y + '–' + end : String(y)) : y + '–' });
  } else if (y) out.push({ k: 'year', t: String(y) });
  if (it.OfficialRating) out.push({ k: 'rating', t: it.OfficialRating });
  if (it.CommunityRating) out.push({ k: 'score', t: '★ ' + (Math.round(it.CommunityRating * 10) / 10).toFixed(1) });
  if (it.Type !== 'Series' && runtimeText(it.RunTimeTicks)) out.push({ k: 'runtime', t: runtimeText(it.RunTimeTicks) });
  if (it.Genres?.length) out.push({ k: 'genres', t: it.Genres.slice(0, 3).join(', ') });
  return out;
}
export function episodePlace(it: Item | null | undefined): string {
  if (!it || it.Type !== 'Episode') return '';
  if (!it.ParentIndexNumber) return 'Special' + (it.IndexNumber ? ' ' + it.IndexNumber : '');
  return 'Season ' + it.ParentIndexNumber + (it.IndexNumber != null ? ', episode ' + it.IndexNumber : '');
}
export function hereLine(names: string[] | null | undefined, mine: string): string {
  const others = (names ?? []).slice(),
    i = others.indexOf(mine);
  if (i !== -1) others.splice(i, 1);
  const last = others.at(-1);
  if (last === undefined) return 'Just you here so far';
  if (others.length > 3)
    return 'You, ' + others.slice(0, 2).join(', ') + ' and ' + (others.length - 2) + ' others are here';
  return (others.length === 1 ? 'You and ' : 'You, ' + others.slice(0, -1).join(', ') + ' and ') + last + ' are here';
}
export function callLine(names: string[] | null | undefined): string {
  const last = names?.at(-1);
  if (!names || last === undefined) return '';
  const n = names.length;
  if (n > 3) return names.slice(0, 2).join(', ') + ' and ' + (n - 2) + ' others are in a call';
  return (n === 1 ? last + ' is' : names.slice(0, -1).join(', ') + ' and ' + last + ' are') + ' in a call';
}
