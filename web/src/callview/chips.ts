import type { PeerView } from '../call/view.ts';
import { isSpeaking, whoOf } from './words.ts';

export interface MoreChip {
  readonly key: string;
  readonly who?: string;
  readonly hidden: boolean;
  readonly speaking: boolean;
  readonly text: string;
  readonly icon: string;
  readonly title: string;
}
export function moreChips(
  extra: string[],
  open: boolean,
  peers: Record<string, PeerView>,
  picks: Record<string, string>
): MoreChip[] {
  if (!extra.length) return [];
  const want: MoreChip[] = [
    {
      key: '+',
      hidden: false,
      speaking: false,
      text: '+' + extra.length,
      icon: 'videocam',
      title: extra.length + ' more camera' + (extra.length === 1 ? '' : 's') + ' — pick who you see'
    }
  ];
  if (!open) return want;
  const listed = new Set<string>();
  for (const id of extra) {
    const pr = peers[id],
      who = pr && whoOf(id, pr);
    if (!pr || who === undefined || listed.has(who)) continue;
    listed.add(who);
    const hidden = picks[who] === 'hide';
    want.push({
      key: 'u:' + who,
      who,
      hidden,
      speaking: isSpeaking(pr),
      text: pr.name || who,
      icon: hidden ? 'visibility' : 'push_pin',
      title: hidden ? 'Show this camera again' : 'Pin — always show this camera'
    });
  }
  return want;
}
