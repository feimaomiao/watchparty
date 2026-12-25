// Which cameras this viewer sees, and what each one's tile says of the person.
import type { Snapshot } from '../call/view.ts';
import type { Cam, LayoutPrefs } from '../overlay/app.ts';
import { linkNote, rotateCams } from '../overlay/cams.ts';
import { state } from '../overlay/page/core.ts';
import { setIcon } from '../overlay/page/notices.ts';
import { camTurn } from '../overlay/page/prefs.ts';
import { attachStream, setText, setTitle } from './page.ts';
import { V } from './state.ts';
import { dropTile, makeTile } from './tiles.ts';
import { SELF } from './types.ts';
import { isSpeaking, nameOf, whoOf } from './words.ts';

/** The people whose camera is on, for the rotation. */
export const camsOn = (snap: Snapshot): Cam[] =>
  Object.entries(snap.peers)
    .filter(([, pr]) => pr.remoteCam)
    .map(([id, pr]) => ({ id, user: whoOf(id, pr), speaking: isSpeaking(pr) }));

/**
 * The tiles: the people in this viewer's rotation (see rotateCams; a paused or still-connecting camera shows a note),
 * then you. In Speaker view the large one comes first. Gives back their keys in that order.
 */
export function renderTiles(snap: Snapshot, cams: Cam[], prefs: LayoutPrefs, now: number): string[] {
  const speaker = prefs.view === 'speaker',
    wasExtra = V.camExtra;
  const rot = rotateCams(cams, { max: prefs.camMax, pick: prefs.pick, spot: state.camSpot, speaker }, V.camRot, now);
  V.camRot = rot.st;
  V.camExtra = rot.extra;
  const { large } = rot,
    order = large ? [large, ...rot.shown.filter(id => id !== large)] : [...rot.shown];
  const mine = snap.local.cam && prefs.self ? snap.local.stream : null;
  for (const id of Object.keys(V.callTiles)) if (id === SELF ? !mine : !order.includes(id)) dropTile(id);
  for (const id of order) {
    const wasOut = wasExtra.includes(id);
    renderTile(id, snap, { now, wasOut, pinned: prefs.pick, large: speaker ? id === large : null });
  }
  if (mine) {
    const t = (V.callTiles[SELF] ??= makeTile(SELF, true));
    setText(t.label, 'You');
    attachStream(t.video, mine);
    order.push(SELF);
  }
  V.callTiles[SELF]?.el.classList.remove('wp-tile--large');
  return order;
}
interface TileState {
  now: number;
  wasOut: boolean; // of the rotation, until now
  pinned: LayoutPrefs['pick'];
  large: boolean | null; // null: no Speaker view
}
function renderTile(id: string, snap: Snapshot, is: TileState): void {
  const pr = snap.peers[id];
  if (!pr) return;
  let t = V.callTiles[id];
  if (!t) {
    t = V.callTiles[id] = makeTile(id, false);
    t.shownAt = is.wasOut ? is.now : 0;
  }
  t.user = pr.user || pr.name || null;
  setText(t.label, nameOf(pr));
  setIcon(t.label, pr.remoteMic ? '' : 'mic_off'); // muted; before the name, where a long one can't cut it off
  attachStream(t.video, pr.stream);
  // a camera that just rotated IN (it wasn't being sent) takes a moment to start again: no alarm
  const note = linkNote(pr, is.now - t.shownAt),
    who = whoOf(id, pr);
  setText(t.note, note.text);
  t.el.classList.toggle('wp-tile--weak', note.over);
  const deg = String(camTurn(who) || '');
  if ((t.el.getAttribute('data-turn') || '') !== deg) {
    if (deg) t.el.setAttribute('data-turn', deg);
    else t.el.removeAttribute('data-turn');
  }
  t.el.classList.toggle('wp-tile--large', !!is.large);
  t.el.classList.toggle('wp-tile--quiet', !pr.hasVideo && !note.over);
  t.el.classList.toggle('wp-speaking', isSpeaking(pr));
  if (!t.buttons) return;
  const { pin, spot, shot } = t.buttons,
    pinned = is.pinned[who] === 'pin';
  pin.setAttribute('aria-pressed', pinned ? 'true' : 'false');
  setTitle(pin, pinned ? 'Unpin' : 'Pin (always show this camera)');
  spot.hidden = is.large === null;
  const spotOn = !!state.camSpot && state.camSpot === who;
  setIcon(spot, spotOn ? 'close_fullscreen' : 'open_in_full');
  setTitle(spot, spotOn ? 'Back to whoever is talking' : 'Keep this camera large');
  shot.hidden = !(snap.photos?.allOn && pr.hasVideo);
  shot.disabled = !!pr.shooting;
}
