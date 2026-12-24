// How the movie is doing (window.__wpPlayHealth): stall-telemetry.ts writes a new one every second and as a stall
// begins or ends, and never reads it back. The call makes way for the movie by it, and the room says what it shows.

export type StallHint = 'not-network' | 'network-starved' | 'unknown' | 'transient';
export type SrcKind = 'copy' | 'pieces' | 'mse-hls' | 'progressive' | 'none';

export interface PlayHealth {
  ahead: number; // seconds in the buffer past the playhead
  toEnd: boolean; // the buffer holds the rest of it: nothing is left to fetch
  ingestRate: number | null; // seconds of it that came in per second; null: not known
  stalled: boolean;
  stalledAt: number; // when the last stall began, 0: none in this load
  // what that one was: 'seek' for one within 5 s of a seek (the room's seek everyone at once)
  stallKind: StallHint | 'seek' | 'startup' | '';
  starting: boolean; // an item that is starting up says nothing of the network
  playing: boolean;
  srcKind: SrcKind;
  hereS?: number; // a movie in pieces: what is on disk past the playhead, the buffer included
  t: number; // when this was written
}

declare global {
  interface Window {
    __wpPlayHealth?: PlayHealth;
  }
}
