// What comes in on /ws, checked where it enters. The messages themselves are in protocol.gen.ts.
import { parseJson } from './json.ts';
import { SERVER_TYPES } from './protocol.gen.ts';
import type { ServerMessage } from './protocol.gen.ts';

/**
 * A message of ours by its `type`; the server is trusted with the rest of it. What it only passes on from other
 * browsers (rtc's `data`) is `Json`, and checked by whoever reads it.
 */
export function isServerMessage(m: unknown): m is ServerMessage {
  return typeof m === 'object' && m !== null && 'type' in m && typeof m.type === 'string' && SERVER_TYPES.has(m.type);
}

/** A frame's text; null for one this page doesn't know (a server newer than the page). */
export function readServerMessage(text: unknown): ServerMessage | null {
  const m = parseJson(text);
  return isServerMessage(m) ? m : null;
}

/**
 * Ends every switch over a server message's `type`, in its `default`. The switch names the messages it leaves to
 * others too: one that is new in messages.py then fails tsc here, until somebody says who hears it.
 */
export function neverHeard(m: never): void {
  void m;
}
