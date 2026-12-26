import type { TelOp } from '../../telemetry/tel.ts';
import { R } from './core.ts';
import { err } from './jellyfin.ts';

const loaded = new Map<string, Promise<unknown>>();
export function loadScriptOnce(file: string): Promise<unknown> {
  const was = loaded.get(file);
  if (was) return was;
  const now = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = R.BASE + '/' + file;
    s.onload = resolve;
    s.onerror = () => {
      loaded.delete(file);
      reject(err('load', file));
    };
    document.head.appendChild(s);
  });
  loaded.set(file, now);
  return now;
}

interface Told {
  op: TelOp;
  trigger: string | undefined;
  t: number;
}
let kept: Told[] | null = [];
function tell(detail: Told): void {
  try {
    window.dispatchEvent(new CustomEvent('wp-tel', { detail }));
  } catch {}
}
export function tel(op: TelOp, trigger?: string): void {
  const d = { op, trigger, t: performance.now() };
  if (kept) kept.push(d);
  else tell(d);
}
export function telReady(): void {
  const all = kept ?? [];
  kept = null;
  all.forEach(tell);
}
