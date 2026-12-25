// What Settings, Shows says.
import type { CopyStatus } from '../../copies/app.ts';
import type { Item } from '../../shared/jellyfin.ts';
import type { CopyUser } from '../../shared/protocol.gen.ts';
import { sizeText } from '../../shows/words.ts';
import { copyBadge } from '../shows.ts';
import { epLabel, fmtTime } from '../words.ts';

/** An episode kept ahead, and how much of it is here. */
export interface Badge {
  readonly id: string;
  readonly text: string;
  readonly title: string;
  readonly done: boolean;
}
const SAYS: ReadonlyMap<string, string> = new Map([
  ['done', 'downloaded here'],
  ['downloading', 'downloading'],
  ['partial', 'partly downloaded']
]);
export const badgeOf = (ep: Item, status: Pick<CopyStatus, 'state' | 'pct'>): Badge => ({
  id: ep.Id,
  text: `E${ep.IndexNumber || '?'} ${copyBadge(status)}`,
  title: `${epLabel(ep)}: ${SAYS.get(status.state) ?? 'not downloaded yet'}`,
  done: status.state === 'done'
});

function holder(u: CopyUser): string {
  const who = u.name || u.user;
  if (u.mode === 'pieces')
    return `${who}: ${fmtTime(u.ahead)} downloaded ahead (${sizeText(u.held)} of ${sizeText(u.budget)})`;
  if (u.mode === 'copy') return who + ': the whole thing downloaded';
  return `${who}: streaming (${fmtTime(u.ahead)} buffered)`;
}
/** Who holds how much of what is on: each browser's own storage decides. '': nobody has said, or nothing is on. */
export function holdersLine(all: readonly CopyUser[], item: string | null | undefined): string {
  const on = item ? all.filter(u => u.item === item) : [];
  return on.length ? 'Now playing — ' + on.map(holder).join(' · ') : '';
}

/** What Download now can do (local-copy.js nowState). */
export interface NowState {
  readonly can: boolean;
  readonly why: string;
}
/** `sure`: it was clicked with Streaming only on, which it turns off: the next click goes ahead. */
export function nowSays({ can, why }: NowState, sure: boolean): { text: string; title: string } {
  const text = why === 'streamonly' && sure ? 'Turn off Streaming only and download?' : 'Download now';
  switch (why) {
    case 'streamonly':
      return {
        text,
        title: "Streaming only is on for you in this room: Download now turns it off and downloads what's next"
      };
    case 'none':
      return { text, title: "What the room's list downloads ahead is all here" };
    case 'waiting':
      return { text, title: 'Waiting for the server (it converts one episode at a time): starts by itself' };
    case 'downloading':
      return {
        text,
        title: can ? 'Downloading ahead already: keep it going even while you stream' : 'Downloading now'
      };
    case 'off':
      return { text, title: "Party copies aren't ready here" };
    default:
      return { text, title: "Download the next episode (or movie) of the room's list now, even while you stream" };
  }
}
