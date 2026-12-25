import type { At, Box } from '../overlay/app.ts';

const GAP = 8; // between it and the dock

/** Where the tray goes, px: above the dock or below it, or beside one that has room at neither. */
export function placeBeside(
  dock: Box,
  tray: Pick<Box, 'width' | 'height'>,
  window: Pick<Box, 'width' | 'height'>,
  margin: number
): At {
  const right = dock.left + dock.width,
    bottom = dock.top + dock.height,
    within = (at: number, size: number, all: number): number => Math.min(all - size - margin, Math.max(margin, at)),
    above = dock.top - GAP - margin >= tray.height,
    below = window.height - bottom - GAP - margin >= tray.height;
  if (above || below)
    return {
      left: within(right - tray.width, tray.width, window.width),
      top: above && (dock.top > window.height / 2 || !below) ? dock.top - tray.height - GAP : bottom + GAP
    };
  const atRight = dock.left + dock.width / 2 > window.width / 2;
  return {
    left: within(atRight ? dock.left - tray.width - GAP : right + GAP, tray.width, window.width),
    top: within(bottom - tray.height, tray.height, window.height)
  };
}
