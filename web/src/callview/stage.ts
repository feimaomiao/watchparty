// Where the cameras stand when they aren't in the panel or in windows of their own: a column of theirs, the stage of a
// pure call, and the party room's own place for the call.
import type { Snapshot } from '../call/view.ts';
import type { Box } from '../overlay/app.ts';
import { moviePlaying } from '../overlay/call.ts';
import { relayout } from '../overlay/page/asks.ts';
import { state } from '../overlay/page/core.ts';
import { mkPic, picUrl } from '../overlay/page/draw.ts';
import { contain, floatView } from '../overlay/page/float.ts';
import { setIcon } from '../overlay/page/notices.ts';
import { currentLayout, prefGet } from '../overlay/page/prefs.ts';
import { FLOAT_MARGIN, floatPlace } from '../overlay/places.ts';
import { host } from '../room/host.ts';
import { movieVideo } from '../shared/movie-video.ts';
import { reportDisplaySize } from './display-size.ts';
import { byId, named, setText } from './page.ts';
import { readSpot, spotKey, spotWidth } from './spots.ts';
import type { Spot } from './spots.ts';
import { V } from './state.ts';
import { SELF } from './types.ts';
import type { Tile } from './types.ts';
import { popWin } from './video-tab.ts';
import { isSpeaking, nameOf } from './words.ts';

// ---- camera column (Sidebar video when the chat isn't the docked column) ----
// .wp-float marks it as ours for movieVideo() (it holds the call's <video>s).
export function ensureCamCol(): HTMLElement {
  if (state.camcol) return state.camcol;
  const c = document.createElement('div');
  c.className = 'wp-float wp-camcol wp-dark';
  c.setAttribute('data-wp', 'camcol');
  contain(c);
  document.body.appendChild(c);
  state.camcol = c;
  return c;
}

// ---- pure call: the stage (the call on the main screen, spec 2026-10-10) ----
// .wp-float: movieVideo() skips the call's <video>s inside it. Sized to the area over the movie
// (the docked chat column stays beside it); everything else of ours stays on top of it.
export function ensureStage(): HTMLElement {
  if (V.stage) return V.stage;
  const s = document.createElement('div');
  s.className = 'wp-float wp-stage wp-dark';
  s.setAttribute('data-wp', 'stage');
  s.innerHTML =
    '<div class="wp-stage-people" data-wp="stagepeople"></div>' +
    '<div class="wp-stage-note" data-wp="stagemovie" data-wp-icon="play_arrow" hidden>The movie is still playing behind the call</div>';
  contain(s);
  document.body.appendChild(s);
  V.stage = s;
  placeStage();
  return s;
}
export function placeStage(): void {
  const s = V.stage;
  if (!s) return;
  const v = floatView(),
    key = v.x0 + ',' + v.w + ',' + v.h;
  s.style.left = v.x0 + 'px';
  s.style.top = '0px';
  s.style.width = v.w + 'px';
  s.style.height = v.h + 'px';
  // the pictures are laid out for the stage's size (renderCall): a new size lays them out again
  if (key !== V.stageKey) {
    V.stageKey = key;
    V.stageRelayout ??= setTimeout(function () {
      V.stageRelayout = null;
      if (state.callSnap?.inCall && currentLayout().pure) {
        relayout();
        reportDisplaySize();
      }
    }, 0);
  }
}
// The party room's own place for the call (__wpHost.callSlot(): its info view's right half, while
// that's up), used when nothing else stages the call: the video tab and pure call come first.
export function slotEl(): HTMLElement | null {
  if (popWin() || currentLayout().pure || !state.callSnap?.inCall) return null;
  const el = host().callSlot();
  return el?.isConnected ? el : null;
}
// Its stage: kept once made (a picture-in-picture tile in it must never be detached), laid out
// again when the slot changes size.
export function ensureSlotStage(slot: HTMLElement): HTMLElement {
  const s = V.slotStage ?? makeSlotStage();
  if (s.parentNode !== slot) slot.appendChild(s);
  return s;
}
function makeSlotStage(): HTMLElement {
  const s = (V.slotStage = document.createElement('div'));
  s.className = 'wp-float wp-stage wp-slotstage';
  s.setAttribute('data-wp', 'slotstage');
  s.innerHTML = '<div class="wp-stage-people" data-wp="stagepeople"></div>';
  contain(s);
  new ResizeObserver(function () {
    V.slotRelayout ??= setTimeout(function () {
      V.slotRelayout = null;
      if (slotEl()) {
        relayout();
        reportDisplaySize();
      }
    }, 0);
  }).observe(s);
  return s;
}

// A tile leaving the stage drops the geometry the stage gave it (and a spot dragged in the video tab).
export function unstage(t: Tile): void {
  const c = t.el.classList,
    s = t.el.style;
  if (!c.contains('wp-tile--staged') && !c.contains('wp-tile--moved')) return;
  c.remove('wp-tile--staged');
  c.remove('wp-tile--moved');
  s.left = s.top = s.width = s.height = s.right = s.zIndex = '';
}
const spotOf = (t: Tile): Spot | null => readSpot(prefGet(spotKey(t), ''));
// A tile on a stage: in the video tab, the spot the viewer dragged it to when there is one, else the
// stage's rect rc (none for you: the CSS corner inset). True: it stands where it was dragged.
export function stagePlace(t: Tile, rc: Box | null | undefined, popW: Window | null): boolean {
  const s = t.el.style,
    sp = popW && spotOf(t);
  if (t.el.classList.contains('wp-box--drag')) return !!sp; // being dragged: the pointer has it
  t.el.classList.toggle('wp-tile--moved', !!sp);
  s.zIndex = sp && t.popZ ? String(t.popZ) : '';
  if (sp) {
    const vw = popW.innerWidth,
      w = spotWidth(sp.fw * vw, vw, FLOAT_MARGIN),
      at = floatPlace(sp.fx, sp.fy, w, (w * 9) / 16, vw, popW.innerHeight, 0);
    s.left = at.left + 'px';
    s.top = at.top + 'px';
    s.width = w + 'px';
    s.height = '';
    s.right = 'auto';
  } else if (t.key === SELF) s.left = s.top = s.width = s.height = s.right = '';
  else if (rc) {
    s.left = rc.left + 'px';
    s.top = rc.top + 'px';
    s.width = rc.width + 'px';
    s.height = rc.height + 'px';
    s.right = '';
  }
  return !!sp;
}

// Voice-only people as name cards while no camera is on (a blank black stage reads as broken).
// stage: the main screen's (V.stage), the slot's or the video tab's (popOut).
export function renderStagePeople(stage: HTMLElement | null, snap: Snapshot, show: boolean): void {
  const box = stage?.querySelector<HTMLElement>(named('stagepeople'));
  if (!box) return;
  const people = show ? Object.entries(snap.peers) : [],
    want = new Set(people.map(([id]) => id));
  for (const c of [...box.children]) if (!want.has(c.getAttribute('data-id') ?? '')) c.remove();
  for (const [id, pr] of people) {
    const card = byId(box, 'data-id', id) ?? newCard(box, id),
      nm = nameOf(pr);
    // their account picture over their initial; written only when it changed (this runs ~1/s)
    const ini = card.querySelector('.wp-stage-initial'),
      pic = picUrl(pr.user),
      initial = nm.charAt(0).toUpperCase(),
      key = initial + pic;
    if (ini && ini.getAttribute('data-face') !== key) {
      ini.setAttribute('data-face', key);
      ini.textContent = initial;
      if (pic) ini.appendChild(mkPic(pic, 'wp-stage-pic', box.ownerDocument));
    }
    const nmEl = card.querySelector('.wp-stage-name');
    if (nmEl) setText(nmEl, nm);
    setIcon(nmEl, pr.remoteMic ? '' : 'mic_off', true); // muted: the crossed mic after the name
    card.classList.toggle('wp-speaking', isSpeaking(pr));
  }
  box.hidden = !show;
}
function newCard(box: HTMLElement, id: string): HTMLElement {
  const card = box.ownerDocument.createElement('div');
  card.className = 'wp-stage-card';
  card.setAttribute('data-id', id);
  card.innerHTML = '<span class="wp-stage-initial"></span><span class="wp-stage-name"></span>';
  return box.appendChild(card);
}
export function renderStageNote(): void {
  const n = V.stage?.querySelector<HTMLElement>(named('stagemovie'));
  if (n) n.hidden = !(document.body.classList.contains('wp-pure') && moviePlaying(movieVideo()));
}
