import { valuesOf } from '../shared/dict.ts';
import type { CopyRecord, RollRecord } from './index-file.ts';
import { copyMeta, recState, rollBytes } from './record.ts';
import type { StoreKind } from './settings.ts';

// A `storage` row's sizes, MB (storageReport). est: navigator.storage.estimate()'s; a folder store's
// copies are outside it, so there only the budget limits them.
export function storageRow(est: StorageEstimate | null | undefined, copies: number, budget: number, store: StoreKind) {
  const mb = (b: number) => Math.round(b / 1e6),
    mbOf = (b: number | null) => (b == null ? null : mb(b));
  const quota = est?.quota && est.quota > 0 ? est.quota : null,
    used = est?.usage != null && est.usage >= 0 ? est.usage : null;
  const free = quota != null && used != null ? Math.max(0, quota - used) : null;
  let left = Math.max(0, budget - copies);
  if (store !== 'folder' && free != null) left = Math.min(left, free);
  return {
    quotaMb: mbOf(quota),
    usedMb: mbOf(used),
    freeMb: mbOf(free),
    copiesMb: mb(copies),
    budgetMb: mb(budget),
    leftMb: mb(left)
  };
}
// What a browser holds, for its `copies` row: counts, MB, and each copy as "label:state:MB[:w]"
// (state d done, p partial, s stale, r a movie in pieces; w marked watched), oldest first, as many
// whole entries as fit in max chars. copies/rolls: the index's records.
export function copyLabel(rec: Parameters<typeof copyMeta>[0]): string {
  const m = copyMeta(rec);
  if (m.kind === 'episode') return (m.series ? m.series.slice(0, 14) + ' ' : '') + 'S' + m.season + 'E' + m.episode;
  return (m.title || rec.name || '?').slice(0, 24);
}
export function heldSummary(
  copies: Record<string, CopyRecord> | null | undefined,
  rolls: Record<string, RollRecord> | null | undefined,
  max?: number
) {
  const out = { copies: 0, complete: 0, partials: 0, stales: 0, watchedN: 0, rolls: 0, bytes: 0, held: '' };
  const rows: { at: number; s: string }[] = [],
    mb = (b: number) => Math.round((b || 0) / 1e6);
  for (const r of valuesOf(copies)) {
    const state = recState(r);
    out.copies++;
    out.bytes += r.bytes || 0;
    if (state === 'done') out.complete++;
    else if (state === 'stale') out.stales++;
    else out.partials++;
    if (r.watched) out.watchedN++;
    rows.push({
      at: r.added || r.done || 0,
      s: copyLabel(r).replace(/[:;]/g, ' ') + ':' + state.charAt(0) + ':' + mb(r.bytes) + (r.watched ? ':w' : '')
    });
  }
  for (const r of valuesOf(rolls)) {
    const b = rollBytes(r);
    out.rolls++;
    out.bytes += b;
    rows.push({
      at: r.added || 0,
      s: (r.name || '?').slice(0, 24).replace(/[:;]/g, ' ') + ':r:' + mb(b)
    });
  }
  rows.sort((a, b) => a.at - b.at);
  const parts: string[] = [];
  let len = 0;
  const cap = max || 1400;
  for (const [i, { s }] of rows.entries()) {
    if (len + s.length + 1 > cap) {
      parts.push('+' + (rows.length - i));
      break;
    }
    parts.push(s);
    len += s.length + 1;
  }
  out.held = parts.join(';');
  return out;
}
