// Whom the dock's chips are for. Pure.
import type { PeerView } from '../call/view.ts';
import { isSpeaking, whoOf } from './words.ts';

/** A chip that is a button: "+N", or one of the cameras it lists. */
export interface MoreChip {
  key: string;
  who?: string; // none: "+N"
  hidden: boolean;
  speaking: boolean;
  text: string;
  icon: string;
  title: string;
}
// "+N" in the dock: cameras outside this viewer's rotation. Clicking it lists them as chips;
// one click on a name pins it (a hidden person's chip shows them again instead).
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
  for (const id of extra) {
    const pr = peers[id];
    if (!pr) continue;
    const who = whoOf(id, pr),
      hidden = picks[who] === 'hide';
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
