// The overlay's other scripts, loaded in order (async = false); one that won't load is asked for again.
import { BASE } from './core.ts';

type Part = 'call' | 'stk' | 'gifsearch';
const PARTS: [Part, string][] = [
  ['call', 'overlay-call.js'],
  ['stk', 'overlay-stickers.js'],
  ['gifsearch', 'overlay-gifsearch.js']
];
const partsIn = new Set<Part>();
let partsDone: (() => void) | null = null;

export function loadParts(done: () => void, tries = 0): void {
  partsDone = done;
  for (const [part, file] of PARTS) {
    if (partsIn.has(part)) continue;
    const s = document.createElement('script');
    s.src = BASE + '/' + file;
    s.async = false;
    s.onerror = function () {
      s.remove();
      if (tries < 5) setTimeout(() => loadParts(done, tries + 1), 2000 * (tries + 1));
    };
    (document.head || document.documentElement).appendChild(s);
  }
}
/** A part says it is in (O.ready): the overlay goes on with the last one. */
export function ready(part: Part): void {
  partsIn.add(part);
  if (!partsDone || !PARTS.every(([p]) => partsIn.has(p))) return;
  const f = partsDone;
  partsDone = null;
  f();
}
