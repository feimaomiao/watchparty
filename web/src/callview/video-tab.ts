// window.open('') is about:blank with this page's origin, so the tiles themselves can move there and back.
import { relayout } from '../overlay/page/asks.ts';
import { NO_DRAG, dragBox } from '../overlay/page/float.ts';
import { currentLayout, prefSet } from '../overlay/page/prefs.ts';
import { FLOAT_MARGIN, floatFrac } from '../overlay/places.ts';
import { reportDisplaySize } from './display-size.ts';
import { at, callNotify, hit, named } from './page.ts';
import { SPOT_KEYS, spotKey, spotText, spotWidth } from './spots.ts';
import { V } from './state.ts';
import { SELF } from './types.ts';

export function popWin(): Window | null {
  const w = V.pop;
  let ok = false;
  try {
    ok = !!w && !w.closed && !!w.document.querySelector(named('popstage'));
  } catch {} // navigated away
  if (!w || ok) return w;
  V.pop = V.popStage = null;
  popGone();
  reportPop('closed how=gone');
  return null;
}
const pureNow = (): string => (currentLayout().pure ? 'on' : 'off');
function reportPop(what: string): void {
  const c = window.__wpCall;
  if (!c?.reportEvent) return;
  const head = what + ' pure=' + pureNow();
  if (what === 'open') return c.reportEvent({ ev: 'pop', detail: head });
  setTimeout(function () {
    const homes = new Map<string, number>();
    let self = '-';
    for (const [k, t] of Object.entries(V.callTiles)) {
      const p = t.el.parentElement,
        name = !p ? 'none' : t.el.ownerDocument !== document ? 'away' : p.getAttribute('data-wp') || p.className || '?';
      if (k === SELF) self = name;
      else homes.set(name, (homes.get(name) ?? 0) + 1);
    }
    const cams = [...homes].map(([name, n]) => name + ':' + n).join(',') || '-';
    c.reportEvent({
      ev: 'pop',
      detail:
        head +
        ' now=' +
        pureNow() +
        ' cams=' +
        cams +
        ' self=' +
        self +
        ' popped=' +
        (V.pop ? 1 : 0) +
        ' hidden=' +
        (document.hidden ? 1 : 0)
    });
  }, 1500);
}
function popGone(): void {
  const c = window.__wpCall;
  if (c?.soundAgain)
    setTimeout(function () {
      try {
        c.soundAgain();
      } catch {}
    }, 0);
}
export function popOut(): void {
  if (popWin()) {
    closePop();
    relayout();
    reportPop('closed how=button');
    return;
  }
  let w: Window | null = null;
  try {
    w = window.open('', 'wp-call-video');
  } catch {}
  if (!w) {
    callNotify('The browser blocked the new tab: allow pop-ups for this site, then press Video in a new tab again.');
    return;
  }
  V.popStage = buildTab(w);
  V.pop = w;
  popTheme();
  relayout();
  reportPop('open');
}
function buildTab(w: Window): HTMLElement {
  const d = w.document;
  d.head.innerHTML = '<meta charset="utf-8"><title>Watch party: call video</title>';
  const css = d.createElement('link');
  css.rel = 'stylesheet';
  css.href = (window.__wpBase || '') + '/chat-overlay.css';
  css.addEventListener('load', () => relayout());
  d.head.appendChild(css);
  d.documentElement.className = 'wp-pop';
  d.body.innerHTML =
    '<div class="wp-stage wp-popstage" data-wp="popstage">' +
    '<div class="wp-stage-people" data-wp="stagepeople"></div>' +
    '<button type="button" class="wp-pop-arrange" data-wp="poparrange" title="Put every picture back in the automatic layout" hidden>Arrange</button>' +
    '<div class="wp-stage-note" data-wp="popnote">Drag a picture to move it, its corner to resize · double-click for full screen · close this tab to bring the video back</div></div>';
  const stg = at(d, 'popstage');
  stg.addEventListener('dblclick', function (e) {
    if (hit(e, 'button')) return;
    if (d.fullscreenElement) d.exitFullscreen().then(null, () => {});
    else if (d.documentElement.requestFullscreen) d.documentElement.requestFullscreen().then(null, () => {});
  });
  stg.addEventListener('pointerdown', e => popDrag(e, w));
  at(stg, 'poparrange').addEventListener('click', popArrange);
  setTimeout(function () {
    const n = stg.querySelector<HTMLElement>(named('popnote'));
    if (n) n.hidden = true;
  }, 8000);
  let popRaf = 0;
  w.addEventListener('resize', function () {
    if (popRaf) return;
    popRaf = w.requestAnimationFrame(function () {
      popRaf = 0;
      relayout();
    });
  });
  d.addEventListener('visibilitychange', () => reportDisplaySize());
  w.addEventListener('pagehide', function (e) {
    if (e.target !== d || V.pop !== w) return;
    V.pop = V.popStage = null;
    setTimeout(() => relayout(), 0);
    reportPop('closed how=tab');
  });
  return stg;
}
export function popTheme(): void {
  const w = popWin();
  if (!w) return;
  for (const name of ['--wp-dark-accent-rgb', '--wp-dark-base-rgb'])
    w.document.documentElement.style.setProperty(name, document.documentElement.style.getPropertyValue(name));
}
function popDrag(e: PointerEvent, w: Window): void {
  const el = hit(e, '.wp-tile');
  if (!el || e.button !== 0 || V.pop !== w) return;
  const t = Object.values(V.callTiles).find(x => x.el === el);
  if (!t || t.pip) return;
  const resize = !!hit(e, '.wp-tile-size');
  if (!resize && hit(e, NO_DRAG)) return;
  const r = el.getBoundingClientRect(),
    s = el.style;
  t.popZ = V.popZ = Math.max(V.popZ, 3) + 1;
  s.zIndex = String(t.popZ);
  s.left = r.left + 'px';
  s.top = r.top + 'px';
  s.width = r.width + 'px';
  s.height = '';
  s.right = 'auto';
  el.classList.add('wp-tile--moved');
  dragBox(
    e,
    el,
    {
      resize,
      view: () => ({ x0: 0, w: w.innerWidth, h: w.innerHeight }),
      width: (wide, vw) => spotWidth(wide, vw, FLOAT_MARGIN)
    },
    function (q) {
      const fr = floatFrac(q.left, q.top, q.width, q.height, w.innerWidth, w.innerHeight, 0);
      prefSet(spotKey(t), spotText({ ...fr, fw: q.width / w.innerWidth }));
      relayout();
    }
  );
}
function popArrange(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(SPOT_KEYS)) localStorage.removeItem(k);
    }
  } catch {}
  V.popZ = 0;
  for (const t of Object.values(V.callTiles)) t.popZ = 0;
  relayout();
}
export function closePop(): void {
  const w = V.pop;
  V.pop = V.popStage = null;
  if (!w) return;
  try {
    if (!w.closed) w.close();
  } catch {}
  popGone();
}
