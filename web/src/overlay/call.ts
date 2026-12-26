import { dict, own } from '../shared/dict.ts';
import type { MemberView } from '../shared/protocol.gen.ts';
import type { Snapshot } from '../call/view.ts';
import type { CallButton, CallMembers, Roster, RosterNews, RosterStep } from './app.ts';

export function moviePlaying(v: Pick<HTMLVideoElement, 'paused' | 'ended'> | null): boolean {
  return !!v && !v.paused && !v.ended;
}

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
export function photoStatus(photos: Snapshot['photos'] | null | undefined, inCall: boolean, mine: boolean): string {
  if (!inCall || !photos) return mine ? 'On. Photos work once everyone in the call has this on.' : '';
  if (photos.allOn) return 'On for everyone: hover a camera and press its photo button.';
  const names = photos.off ?? [],
    off = names.slice(0, 6).join(', ') + (names.length > 6 ? '…' : '');
  if (!photos.mine) return 'Off for you' + (off ? ' (also off: ' + off + ')' : '') + '.';
  return off ? 'Waiting for: ' + off + '.' : 'Needs at least two people in the call.';
}
export function callButtonView(snap: CallMembers | null | undefined): CallButton {
  if (!snap) return { state: 'hidden', text: '', title: '', disabled: true };
  const n = (snap.members ?? []).length;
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
export function callRoster(members: MemberView[] | null, selfId: string | null, selfUser: string | null): Roster {
  const out: Roster = dict();
  for (const m of members ?? [])
    if (m?.user && m.id !== selfId && (!selfUser || m.user !== selfUser)) out[m.user] = m.nick || m.user;
  return out;
}
export function rosterStep(seen: Roster, news: RosterNews): RosterStep {
  if ('replayed' in news) return { seen: Object.assign(dict<string>(), seen, news.replayed), joined: [], left: [] };
  const now = news.live;
  const only = (a: Roster, b: Roster): string[] =>
    Object.keys(a)
      .filter(k => !own(b, k))
      .sort();
  return { seen: Object.assign(dict<string>(), now), joined: only(now, seen), left: only(seen, now) };
}
