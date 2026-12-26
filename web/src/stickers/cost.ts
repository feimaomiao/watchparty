import { stickerCost } from '../overlay/stickers.ts';
import { STICKER_BUDGET } from '../shared/limits.gen.ts';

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
export const over = (sum: number): boolean => sum > STICKER_BUDGET + 1e-9;
