import type { RoomState } from './app.ts';

/**
 * What this page said to the room of the timeline as it stands (ready, ended, next, a stall) may be said again: another
 * player loads, or another socket has none of it. room-sync.js says each of them.
 */
export function forgetSaid(R: Pick<RoomState, 'sentReadyRev' | 'sentEndedRev' | 'sentNextRev' | 'waitOn'>): void {
  R.sentReadyRev = -1;
  R.sentEndedRev = -1;
  R.sentNextRev = -1;
  R.waitOn = false;
}
