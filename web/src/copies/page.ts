import type { Parts } from './app.ts';
import { BASE, LC, st } from './state.ts';

type PartName = keyof NonNullable<Parts['parts']>;
const partLoads = new Map<PartName, Promise<void>>();
function script(name: PartName): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = BASE + '/local-copy-' + name + '.js';
    s.onload = () => {
      if (LC.parts?.[name]) resolve();
      else reject(new Error(name));
    };
    s.onerror = () => reject(new Error(name));
    (document.head || document.documentElement).appendChild(s);
  });
}
/** A part of this script, loaded once. */
export function part(name: PartName): Promise<void> {
  const under = partLoads.get(name);
  if (under) return under;
  const load = script(name);
  partLoads.set(name, load);
  load.then(null, () => partLoads.delete(name)); // (a later open tries again)
  return load;
}

const notOurs = (v: Element): boolean => !v.closest('.wp-panel, .wp-float'); // (a call's tiles are ours)
// the room's player: the page's <video> that plays something (not a call's tile)
export function playerVideo(): HTMLVideoElement | null {
  for (const v of document.querySelectorAll('video'))
    if (!v.srcObject && (v.currentSrc || v.src) && notOurs(v)) return v;
  return null;
}
export function isCopyUrl(u: string | null | undefined): boolean {
  const bare = (u || '').split('#')[0];
  return Object.values(st.urls).some(x => x.url === bare);
}

// a movie's <video> (not one of the call's tiles), of what a media event came from
const isVideo = (x: EventTarget | null): x is HTMLVideoElement => !!x && 'tagName' in x && x.tagName === 'VIDEO';
export function movieOf(e: Event): HTMLVideoElement | null {
  const v = e.target;
  return isVideo(v) && (v.currentSrc || v.src) && notOurs(v) ? v : null;
}
// the player showing this blob URL: a player may keep one <video> across episodes and the call
// has <video> tiles of its own, so a copy is on screen exactly when some video plays its URL
export function videoOn(url: string): HTMLVideoElement | null {
  for (const v of document.querySelectorAll('video')) if ((v.currentSrc || v.src || '').split('#')[0] === url) return v; // (#t=: a start position)
  return null;
}

// ---- UI ----
const listeners = new Set<() => void>();
/** Calls `heard` at every change, until what it returns is called. */
export function onChange(heard: () => void): () => void {
  const once = () => heard(); // (the same one twice is two)
  listeners.add(once);
  return () => void listeners.delete(once);
}
/**
 * Something changed: a copy, a setting, or how far a download got (twice a second). A listener that throws is an error
 * of the page, and none of the download's, which would take it for its own and delete what came in.
 */
export function emit(): void {
  for (const f of [...listeners]) {
    try {
      f();
    } catch (e) {
      setTimeout(() => {
        throw e;
      }, 0);
    }
  }
}
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string | null,
  text?: string | null
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
let toastT: number | undefined;
export function toast(msg: string, icon?: string): void {
  // the overlay's pop-up stack when it's there (read now: it may load after this), so the
  // party's notices and this one stack instead of covering each other; else a box of our own
  if (window.__wpNotice) {
    window.__wpNotice.show(msg, 'lc', icon);
    return;
  }
  const t = document.querySelector<HTMLElement>('.wp-lc-toast') ?? document.body.appendChild(el('div', 'wp-lc-toast'));
  t.textContent = msg;
  t.style.opacity = '1';
  clearTimeout(toastT);
  toastT = setTimeout(() => {
    t.style.opacity = '0';
  }, 5000);
}

// the manager dialog is local-copy-dialog.js, loaded at its first open
export function open(): void {
  part('dialog').then(
    () => LC.openManager?.(),
    () => {}
  );
}
// the download settings drawn into the page's Settings (web/src/home/side.tsx), kept up to date from then on;
// the dialog's part draws them, loaded here if it isn't yet
export function settingsInto(box: HTMLElement): void {
  part('dialog').then(
    () => LC.settingsInto?.(box),
    () => {}
  );
}
