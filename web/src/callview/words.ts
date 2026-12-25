// What the call's view says, and the names it goes by. Pure.
import type { DeviceKind } from '../call/types.ts';
import type { Cap } from '../call/tiers.ts';
import type { PeerView, Snapshot } from '../call/view.ts';
import type { CallButton } from '../overlay/app.ts';

export const VIDEO_LABELS: Readonly<Record<Cap['v'], string>> = {
  off: 'Off',
  low: 'Low 360p',
  med: 'Medium 540p',
  high: 'High 720p',
  full: 'Full HD 1080p' // only in pure call or on a free link
};
export const AUDIO_LABELS: Readonly<Record<Cap['a'], string>> = {
  24000: 'Sound 24 kbps',
  32000: 'Sound 32 kbps',
  64000: 'Sound 64 kbps'
};

export const DEV_NAMES: Readonly<Record<DeviceKind, string>> = { mic: 'Microphone', cam: 'Camera', spk: 'Speaker' };

export const nameOf = (pr: Pick<PeerView, 'name' | 'user'>): string => pr.name || pr.user || 'guest';
/** By which Pin, Keep large and a turned picture are kept: their account, else what there is. */
export const whoOf = (id: string, pr: Pick<PeerView, 'name' | 'user'>): string => pr.user || pr.name || id;
export const isSpeaking = (pr: Pick<PeerView, 'level'>): boolean => pr.level > 0.05;

/** The Call menu's two choices. */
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
/** Why there is no photo of `who`; one we have no words for (another browser's) is said as it is. */
export const noPhoto = (who: string, reason: string): string =>
  "Couldn't take a photo of " + who + ' — ' + (PHOTO_REASONS.get(reason) ?? (reason || 'it failed')) + '.';

/** Why a join failed, by its error's name. page: this one's address. */
export function noJoin(name: string, page: Pick<Location, 'protocol' | 'host'>): string {
  if (name === 'InsecureContextError')
    return (
      'Calls need a secure page — open this page at its https:// address (browsers block the microphone on ' +
      page.protocol +
      '//' +
      page.host +
      ').'
    );
  return name === 'NotSupportedError'
    ? "Couldn't join the call — this browser has no microphone access."
    : "Couldn't join the call — the microphone permission is needed.";
}
// A camera that is denied or busy (FaceTime, Zoom) fails getUserMedia for the whole join: these are then
// tried again with voice only.
const MEDIA_ERRORS: ReadonlySet<string> = new Set([
  'NotAllowedError',
  'NotReadableError',
  'NotFoundError',
  'OverconstrainedError',
  'AbortError',
  'SecurityError'
]);
export const isMediaError = (name: string): boolean => MEDIA_ERRORS.has(name);

/** Who switched pure call, for everyone in the room; null for what isn't said: no switch, or one found on arrival. */
export function pureNote(was: boolean | undefined, rp: Snapshot['roomPure']): string | null {
  if (was === undefined || was === rp.on || !rp.live || !rp.by) return null;
  if (!rp.on) return rp.by + ' ended pure call';
  return rp.by + ' switched the call to pure call' + (rp.paused ? ' and paused the movie' : '');
}

/** The people whose boosted voice plays at 100% again, as one text; `fresh`: somebody new is among them. */
export function fallbackNames(was: string, peers: PeerView[]): { key: string; names: string; fresh: boolean } {
  const names = peers
    .filter(pr => pr.soundFallback)
    .map(pr => pr.name || pr.user || '?')
    .sort();
  const fresh = names.some(n => !(',' + was + ',').includes(',' + n + ','));
  return { key: names.join(','), names: names.join(', '), fresh };
}

/** What Settings > the devices show: "System default", each one there, and the chosen one that isn't. */
export function deviceOptions(
  kind: DeviceKind,
  list: { id: string; label: string }[],
  cur: string
): { sig: string; options: [value: string, text: string][] } {
  const there = list.filter(d => d.id !== 'default' && d.id !== 'communications');
  const options: [string, string][] = [
    ['', 'System default'],
    ...there.map((d, i): [string, string] => [d.id, d.label || DEV_NAMES[kind] + ' ' + (i + 1)])
  ];
  if (cur && !there.some(d => d.id === cur)) options.push([cur, '(chosen device — not connected)']);
  return { sig: kind + '|' + cur + '|' + there.map(d => d.id + ':' + d.label).join(','), options };
}
