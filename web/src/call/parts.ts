// The parts of the call that load only when first needed, sharing window.__wpCallApp (C): call-photos.js at the first
// photo, call-relayprobe.js once the server offers the probe. The core calls in through C, guarded where it must stay
// in step.
import type { CallParts } from './app.ts';

export const C: CallParts = {};
const self = document.currentScript;
const SELF_DIR = (self && 'src' in self ? self.src : '').replace(/[^/]*$/, '');
const partLoads = new Map<string, Promise<void>>();
/** Loads one once (beside this script). */
export function part(name: 'photos' | 'relayprobe'): Promise<void> {
  let load = partLoads.get(name);
  if (!load) {
    load = new Promise(function (resolve, reject) {
      const base = window.__wpBase ? window.__wpBase.replace(/\/+$/, '') + '/' : SELF_DIR;
      const sc = document.createElement('script');
      sc.src = base + 'call-' + name + '.js';
      sc.onload = function () {
        if (C.parts?.[name]) resolve();
        else reject(new Error(name + ' did not load'));
      };
      sc.onerror = function () {
        reject(new Error(name + ' did not load'));
      };
      (document.head || document.documentElement).appendChild(sc);
    });
    partLoads.set(name, load);
  }
  load.then(null, function () {
    partLoads.delete(name);
  }); // (a later call tries again)
  return load;
}
