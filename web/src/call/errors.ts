// How a join or a photo fails, for whoever asked for it. Pure. They are read by their fields: call-photos.js and the
// overlay each have a copy of this module, so `instanceof` would say no.
import { thrown } from '../shared/errors.ts';

function named(name: string, text: string): Error {
  const e = new Error(text);
  e.name = name;
  return e;
}
const CANCELLED = 'JoinCancelled',
  INSECURE = 'InsecureContextError',
  UNSUPPORTED = 'NotSupportedError';
/** Left, or another room, while the browser asked for the microphone. */
export const joinCancelled = (): Error => named(CANCELLED, 'join cancelled');
/** This page has no microphones and cameras at all. secure: whether that is the browser's doing, and not the address's. */
export const noMedia = (secure: boolean): Error =>
  secure ? named(UNSUPPORTED, 'no media devices') : named(INSECURE, 'insecure page');

// The browser's own: denied, or busy (FaceTime, Zoom)
const DEVICE: ReadonlySet<string> = new Set([
  'NotAllowedError',
  'NotReadableError',
  'NotFoundError',
  'OverconstrainedError',
  'AbortError',
  'SecurityError'
]);
/** device: the microphone or the camera is denied, busy or gone. other: the server's no, or a mistake. */
export type JoinFailure = 'cancelled' | 'insecure' | 'unsupported' | 'device' | 'other';
export function joinFailure(e: unknown): JoinFailure {
  const { name } = thrown(e);
  if (name === CANCELLED) return 'cancelled';
  if (name === INSECURE) return 'insecure';
  if (name === UNSUPPORTED) return 'unsupported';
  return DEVICE.has(name) ? 'device' : 'other';
}

/** Why there is no photo: a word of ours, or of the browser that was asked for it. */
export class PhotoError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}
/** The reason, '' where there is none. */
export const photoFailure = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'reason' in e && typeof e.reason === 'string' ? e.reason : '';
