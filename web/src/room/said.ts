import type { RoomState } from './app.ts';

export function forgetSaid(R: Pick<RoomState, 'sentReadyRev' | 'sentEndedRev' | 'sentNextRev' | 'waitOn'>): void {
  R.sentReadyRev = -1;
  R.sentEndedRev = -1;
  R.sentNextRev = -1;
  R.waitOn = false;
}
