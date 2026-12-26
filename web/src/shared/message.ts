import { parseJson } from './json.ts';
import { SERVER_TYPES } from './protocol.gen.ts';
import type { ServerMessage } from './protocol.gen.ts';

export function isServerMessage(m: unknown): m is ServerMessage {
  return typeof m === 'object' && m !== null && 'type' in m && typeof m.type === 'string' && SERVER_TYPES.has(m.type);
}

export function readServerMessage(text: unknown): ServerMessage | null {
  const m = parseJson(text);
  return isServerMessage(m) ? m : null;
}

export function neverHeard(m: never): void {
  void m;
}
