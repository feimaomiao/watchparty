import { valuesOf } from '../shared/dict.ts';
import type { Parts } from './app.ts';
import { budget, rollHeld } from './settings.ts';
import { BASE, LC, st } from './state.ts';
import { fmtBytes } from './words.ts';

type PartName = keyof NonNullable<Parts['parts']>;
const partLoads = new Map<PartName, Promise<void>>();
/** A part of this script, loaded once. */
export function part(name: PartName): Promise<void> {
  const under = partLoads.get(name);
  if (under) return under;
  const load = new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = BASE + '/local-copy-' + name + '.js';
    s.onload = () => {
      if (LC.parts?.[name]) resolve();
      else reject(new Error(name));
    };
    s.onerror = () => reject(new Error(name));
    (document.head || document.documentElement).appendChild(s);
  });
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
function tellListeners(): void {
  for (const f of [...listeners]) {
    try {
      f();
    } catch {}
  }
}
export function emit(): void {
  LC.renderManager?.();
  tellListeners();
}
// A download's progress (twice a second): the numbers in place, not the whole dialog. Rebuilt
// that often, the dialog jumped back to its top and closed any open menu (2026-10-19 party).
export function emitProgress(): void {
  const tot = st.job && LC.dlg?.querySelector('[data-lc-total]');
  if (tot) {
    const t = copiesTotal();
    if (tot.textContent !== t) tot.textContent = t;
  }
  tellListeners();
}
// the copies list's last line: how many, how big (the one under way counted as far as it got)
export function copiesTotal(): string {
  const copies = valuesOf(st.idx?.copies);
  let total = 0;
  for (const rec of copies) total += st.job?.itemId === rec.itemId && st.job.sink ? st.job.sink.bytes() : rec.bytes;
  const rolled = rollHeld(),
    nr = valuesOf(st.idx?.rolls).length;
  return (
    copies.length +
    ' cop' +
    (copies.length === 1 ? 'y' : 'ies') +
    ', ' +
    fmtBytes(total) +
    (nr ? '; ' + nr + ' movie' + (nr === 1 ? '' : 's') + ' in pieces, ' + fmtBytes(rolled) : '') +
    ' (party copies may use ' +
    fmtBytes(budget()) +
    ').'
  );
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
// the download settings drawn into the page's Settings (room-home.js), kept up to date from then on
// (renderManager draws them too); the dialog's part draws them, loaded here if it isn't yet
export function settingsInto(box: HTMLElement): void {
  part('dialog').then(
    () => LC.settingsInto?.(box),
    () => {}
  );
}
