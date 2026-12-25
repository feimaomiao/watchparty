// The page's other scripts: loaded once each, and what stall-telemetry.js is told.
import { BASE } from './core.ts';
import { err } from './jellyfin.ts';

const loaded = new Map<string, Promise<unknown>>();
export function loadScriptOnce(file: string): Promise<unknown> {
  const was = loaded.get(file);
  if (was) return was;
  const now = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = BASE + '/' + file;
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

// What only this page knows, for stall-telemetry.js: a 'wp-tel' event on window (its onTel says what
// each op means). Kept until that script is in: it loads beside the socket, and an item can start
// loading first; t is when it happened.
interface Told {
  op: string;
  trigger: string | undefined;
  t: number;
}
let kept: Told[] | null = [];
function tell(detail: Told): void {
  try {
    window.dispatchEvent(new CustomEvent('wp-tel', { detail }));
  } catch {}
}
export function tel(op: string, trigger?: string): void {
  const d = { op, trigger, t: performance.now() };
  if (kept) kept.push(d);
  else tell(d);
}
/** It is in, or can't be loaded: nothing is kept from here on. */
export function telReady(): void {
  const all = kept ?? [];
  kept = null;
  all.forEach(tell);
}
