import type { JoinFailure } from '../call/errors.ts';
import type { Cap } from '../call/tiers.ts';
import type { PeerView, Snapshot } from '../call/view.ts';
import type { CallButton } from '../overlay/app.ts';
import type { DeviceKind } from '../shared/devices.ts';

export const VIDEO_LABELS: Readonly<Record<Cap['v'], string>> = {
  off: 'Off',
  low: 'Low 360p',
  med: 'Medium 540p',
  high: 'High 720p',
  full: 'Full HD 1080p'
};
export const AUDIO_LABELS: Readonly<Record<Cap['a'], string>> = {
  24000: 'Sound 24 kbps',
  32000: 'Sound 32 kbps',
  64000: 'Sound 64 kbps'
};

export const DEV_NAMES: Readonly<Record<DeviceKind, string>> = { mic: 'Microphone', cam: 'Camera', spk: 'Speaker' };

export const nameOf = (pr: Pick<PeerView, 'name' | 'user'>): string => pr.name || pr.user || 'guest';
export const whoOf = (id: string, pr: Pick<PeerView, 'name' | 'user'>): string => pr.user || pr.name || id;
export const isSpeaking = (pr: Pick<PeerView, 'level'>): boolean => pr.level > 0.05;

export const menuWords = (live: boolean): { voice: string; cam: string } =>
  live ? { voice: 'Join with voice only', cam: 'Join with video' } : { voice: 'Voice only', cam: 'Video' };

export function callTitle(view: Pick<CallButton, 'state' | 'title'>): string {
  if (view.state === 'idle') return 'Start a call — voice or video';
  return view.state === 'live' ? view.title + ' — voice or video' : view.title;
}

const PHOTO_REASONS: ReadonlyMap<string, string> = new Map([
  ['off', 'they have call photos off'],
  ['not-everyone', 'not everyone in the call has photos on'],
  ['camera-off', 'their camera is off'],
  ['busy', 'their camera is busy'],
  ['slow-down', 'one at a time'],
  ['timeout', 'no answer'],
  ['gone', 'they left the call'],
  ['failed', "their camera couldn't take it"]
]);
export const noPhoto = (who: string, reason: string): string =>
  "Couldn't take a photo of " + who + ' — ' + (PHOTO_REASONS.get(reason) ?? (reason || 'it failed')) + '.';

export function noJoin(why: JoinFailure, page: Pick<Location, 'protocol' | 'host'>): string {
  if (why === 'insecure')
    return (
      'Calls need a secure page — open this page at its https:// address (browsers block the microphone on ' +
      page.protocol +
      '//' +
      page.host +
      ').'
    );
  return why === 'unsupported'
    ? "Couldn't join the call — this browser has no microphone access."
    : "Couldn't join the call — the microphone permission is needed.";
}

export function pureNote(was: boolean | undefined, rp: Snapshot['roomPure']): string | null {
  if (was === undefined || was === rp.on || !rp.live || !rp.by) return null;
  if (!rp.on) return rp.by + ' ended pure call';
  return rp.by + ' switched the call to pure call' + (rp.paused ? ' and paused the movie' : '');
}

export function fallbackNames(was: string, peers: PeerView[]): { key: string; names: string; fresh: boolean } {
  const names = peers
    .filter(pr => pr.soundFallback)
    .map(pr => pr.name || pr.user || '?')
    .sort();
  const fresh = names.some(n => !(',' + was + ',').includes(',' + n + ','));
  return { key: names.join(','), names: names.join(', '), fresh };
}

export function deviceOptions(
  kind: DeviceKind,
  list: { id: string; label: string }[],
  cur: string
): [value: string, text: string][] {
  const there = list.filter(d => d.id !== 'default' && d.id !== 'communications');
  const options: [string, string][] = [
    ['', 'System default'],
    ...there.map((d, i): [string, string] => [d.id, d.label || DEV_NAMES[kind] + ' ' + (i + 1)])
  ];
  if (cur && !there.some(d => d.id === cur)) options.push([cur, '(chosen device — not connected)']);
  return options;
}
