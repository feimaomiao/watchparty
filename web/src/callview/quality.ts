// Settings > the call's quality: each side's own limits, and what gives way first.
import type { Caps } from '../call/tiers.ts';
import { state } from './from-overlay.ts';
import { callEl, callSelect } from './page.ts';
import { AUDIO_LABELS, VIDEO_LABELS } from './words.ts';

function fillSelect(sel: HTMLSelectElement, labels: Readonly<Record<string, string>>, cur: string | number): void {
  if (!sel.options.length)
    for (const [value, text] of Object.entries(labels)) {
      const o = sel.ownerDocument.createElement('option');
      o.value = value;
      o.textContent = text;
      sel.appendChild(o);
    }
  sel.value = String(cur);
}
export function callSelectedCaps(): Record<keyof Caps, { v: string; a: number }> {
  const side = (way: string) => ({
    v: callSelect('cap-' + way + '-v').value,
    a: Number(callSelect('cap-' + way + '-a').value)
  });
  return { up: side('up'), down: side('down') };
}
export function renderCallQuality(): void {
  const snap = state.callSnap;
  if (!snap?.caps) return;
  for (const way of ['up', 'down'] as const) {
    fillSelect(callSelect('cap-' + way + '-v'), VIDEO_LABELS, snap.caps[way].v);
    fillSelect(callSelect('cap-' + way + '-a'), AUDIO_LABELS, snap.caps[way].a);
  }
  const pr = callEl('prio');
  if (pr instanceof HTMLSelectElement && snap.prio && pr.value !== snap.prio) pr.value = snap.prio;
}
