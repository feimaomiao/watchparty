// The call as the chat's half words it: its button, who is in it, its photos.
import { dict, own } from '../shared/dict.ts';
import type { MemberView } from '../shared/protocol.gen.ts';
import type { Snapshot } from '../call/view.ts';
import type { CallButton, CallMembers, Roster, RosterStep } from './app.ts';

// The movie is playing right now (pure call pauses it when switched on).
export function moviePlaying(v: Pick<HTMLVideoElement, 'paused' | 'ended'> | null): boolean {
  return !!v && !v.paused && !v.ended;
}

// ---- call photos (spec 2026-10-10 §3) ----
// "watchparty-Bob-20261010-221502.jpg" (local time; the name keeps letters, digits, - and _)
export function photoFileName(name: string, d: Date): string {
  const p2 = (n: number): string => (n < 10 ? '0' : '') + n;
  const who =
    (name || 'call')
      .replace(/[^0-9A-Za-z_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'call';
  return (
    'watchparty-' +
    who +
    '-' +
    d.getFullYear() +
    p2(d.getMonth() + 1) +
    p2(d.getDate()) +
    '-' +
    p2(d.getHours()) +
    p2(d.getMinutes()) +
    p2(d.getSeconds()) +
    '.jpg'
  );
}
// The settings line under "Allow call photos": what the room needs, by name (everyone sees it).
// photos = call.js snapshot.photos {mine, allOn, off: other people with it off} (or null).
export function photoStatus(photos: Snapshot['photos'] | null | undefined, inCall: boolean, mine: boolean): string {
  if (!inCall || !photos) return mine ? 'On. Photos work once everyone in the call has this on.' : '';
  if (photos.allOn) return 'On for everyone: hover a camera and press its photo button.';
  const names = photos.off ?? [],
    off = names.slice(0, 6).join(', ') + (names.length > 6 ? '…' : '');
  if (!photos.mine) return 'Off for you' + (off ? ' (also off: ' + off + ')' : '') + '.';
  return off ? 'Waiting for: ' + off + '.' : 'Needs at least two people in the call.';
}
// The header Join button from a call.js snapshot. A live call only COLORS the button (the
// call appears silently: no chat line, no sound).
export function callButtonView(snap: CallMembers | null | undefined): CallButton {
  if (!snap) return { state: 'hidden', text: '', title: '', disabled: true };
  const n = (snap.members ?? []).length;
  // In the call the count lives in the tooltip: the header is ~330 px and the "N here" pill
  // already shows presence, so a short label keeps the title readable.
  if (snap.inCall)
    return {
      state: 'in',
      text: 'In call',
      title: 'In the call (' + n + ') — show or hide the video',
      disabled: false
    };
  if (n > 0) return { state: 'live', text: 'Join · ' + n, title: n + ' in the call — join', disabled: false };
  return { state: 'idle', text: 'Call', title: 'Start a voice call (camera optional)', disabled: false };
}
// The call's people for the join / leave pop-ups (12-10): Jellyfin user -> the name shown,
// without this viewer (by call id, and by name: their own join is their own click).
export function callRoster(members: MemberView[] | null, selfId: string | null, selfUser: string | null): Roster {
  const out: Roster = dict();
  for (const m of members ?? [])
    if (m?.user && m.id !== selfId && (!selfUser || m.user !== selfUser)) out[m.user] = m.nick || m.user;
  return out;
}
// One roster step: who joined and who left since `seen`. Only a live roster (a change as it
// happened) counts. The one found on a (re)connect is merged in silently and drops no one: after a
// server restart the call is rebuilt one resume at a time, and a later live roster settles who went.
export function rosterStep(seen: Roster, now: Roster, live: boolean): RosterStep {
  if (!live) return { seen: Object.assign(dict<string>(), seen, now), joined: [], left: [] };
  const only = (a: Roster, b: Roster): string[] =>
    Object.keys(a)
      .filter(k => !own(b, k))
      .sort();
  return { seen: Object.assign(dict<string>(), now), joined: only(now, seen), left: only(seen, now) };
}
