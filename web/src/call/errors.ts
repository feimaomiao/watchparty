import { thrown } from '../shared/errors.ts';

function named(name: string, text: string): Error {
  const e = new Error(text);
  e.name = name;
  return e;
}
const CANCELLED = 'JoinCancelled',
  INSECURE = 'InsecureContextError',
  UNSUPPORTED = 'NotSupportedError';
export const joinCancelled = (): Error => named(CANCELLED, 'join cancelled');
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
export type JoinFailure = 'cancelled' | 'insecure' | 'unsupported' | 'device' | 'other';
export function joinFailure(e: unknown): JoinFailure {
  const { name } = thrown(e);
  if (name === CANCELLED) return 'cancelled';
  if (name === INSECURE) return 'insecure';
  if (name === UNSUPPORTED) return 'unsupported';
  return DEVICE.has(name) ? 'device' : 'other';
}

export class PhotoError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}
export const photoFailure = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'reason' in e && typeof e.reason === 'string' ? e.reason : '';
