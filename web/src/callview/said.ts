import type { Snapshot } from '../call/view.ts';
import { callRoster, rosterStep } from '../overlay/call.ts';
import { state } from '../overlay/page/core.ts';
import { notice } from '../overlay/page/notices.ts';
import { host } from '../room/host.ts';
import { dict } from '../shared/dict.ts';
import { V } from './state.ts';
import type { Heard } from './types.ts';
import { fallbackNames, pureNote } from './words.ts';

export function notePureSwitch(snap: Snapshot): void {
  const rp = snap.roomPure;
  if (!rp) return;
  const text = pureNote(V.pureSeen, rp);
  V.pureSeen = rp.on;
  if (text) notice(text, null, 'crop_free');
}
const LEFT_POPUP_DELAY_MS = 10000,
  DROPPED_LEFT_POPUP_DELAY_MS = 45000;
function linkedTo(user: string): boolean {
  const snap = window.__wpCall?.snapshot?.();
  return !!snap?.inCall && Object.values(snap.peers).some(pr => pr.user === user && pr.state === 'connected');
}
export function noteRoster(snap: Snapshot): void {
  const ro = snap.roster;
  if (!ro?.seq) return;
  const R = V.roster,
    group = host().group(),
    now = callRoster(snap.members, snap.id, state.user),
    held = new Set(snap.members.filter(m => m.user && m.grace).map(m => m.user));
  if (R?.group !== group) {
    for (const timer of R?.gone.values() ?? []) clearTimeout(timer);
    V.roster = { group, seq: ro.seq, seen: rosterStep(dict(), { replayed: now }).seen, held, gone: new Map() };
    return;
  }
  if (ro.seq === R.seq) return;
  R.seq = ro.seq;
  const step = rosterStep(R.seen, ro.live ? { live: now } : { replayed: now }),
    others = Object.keys(now).length;
  step.joined.forEach(function (u, i) {
    const back = R.gone.get(u);
    if (back !== undefined) {
      clearTimeout(back);
      R.gone.delete(u);
      return;
    }
    const started = i === 0 && !snap.inCall && others === step.joined.length;
    notice(now[u] + (started ? ' started a call' : ' joined the call'), 'callwho:' + u, 'call');
  });
  for (const u of step.left) noteLeft(R, u);
  for (const u of held) R.held.add(u);
  for (const u of Object.keys(now)) if (!held.has(u)) R.held.delete(u);
  R.seen = step.seen;
}
function noteLeft(R: Heard, u: string): void {
  const name = R.seen[u];
  function sayLeft(): void {
    if (V.roster !== R) return;
    if (linkedTo(u)) {
      R.gone.set(u, setTimeout(sayLeft, LEFT_POPUP_DELAY_MS));
      return;
    }
    R.gone.delete(u);
    notice(name + ' left the call', 'callwho:' + u, 'call_end');
  }
  clearTimeout(R.gone.get(u));
  R.gone.set(u, setTimeout(sayLeft, R.held.has(u) ? DROPPED_LEFT_POPUP_DELAY_MS : LEFT_POPUP_DELAY_MS));
}
export function noteSoundFallback(snap: Snapshot): void {
  const now = fallbackNames(V.soundFallback, Object.values(snap.peers));
  if (now.key === V.soundFallback) return;
  V.soundFallback = now.key;
  if (now.fresh)
    notice(
      now.names + ' stopped playing above 100%, so they play at 100% for now. Click anywhere to try the boost again.',
      null,
      'volume_up'
    );
}
export function noteMicGone(snap: Snapshot): void {
  const gone = !!snap.local.micGone;
  if (gone === V.micGone) return;
  V.micGone = gone;
  if (gone || snap.inCall)
    notice(
      gone ? 'Your mic stopped: nobody can hear you. Trying to get it back…' : 'Your mic is back',
      null,
      gone ? 'mic_off' : 'mic'
    );
}
