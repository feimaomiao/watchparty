import { STICKER_BUDGET, stickerCost } from '../overlay/stickers.ts';

/** What the preview says under it. used: what is on the board without it. */
export function costText(scale: number, used: number, coolMs: number): string {
  if (coolMs > 0) return 'wait ' + Math.ceil(coolMs / 1000) + ' s';
  const sum = used + stickerCost(scale);
  return (
    scale +
    '× · ' +
    Math.round(Math.min(sum, 99) * 100) / 100 +
    '/' +
    STICKER_BUDGET +
    (over(sum) ? ' · bumps oldest' : '')
  );
}
/** More than there is room for: it takes the oldest's place. */
export const over = (sum: number): boolean => sum > STICKER_BUDGET + 1e-9;
