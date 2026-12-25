// hls.js (web/hls.min.js), as much of it as the room uses, and what is made of its errors.
import type { LoaderClass } from '../true-time.ts';
import { loadScriptOnce } from '../page/scripts.ts';

interface Frag {
  sn: number | 'initSegment';
  duration: number;
  stats: { loaded: number; total: number; loading: { start: number; end: number } };
}
/** What an ERROR says. */
export interface HlsError {
  fatal: boolean;
  type?: string;
  details?: string;
  response?: { code?: number } | null;
  frag?: Pick<Frag, 'sn'> | null;
}
interface Heard {
  hlsError: HlsError;
  hlsFragLoaded: { frag: Frag };
  hlsFragBuffered: { frag: Frag };
  hlsInitPtsFound: { initPTS?: number | null; timescale?: number };
}
export interface HlsPlayer {
  on<E extends keyof Heard>(event: E, heard: (event: E, data: Heard[E]) => void): void;
  loadSource(url: string): void;
  attachMedia(v: HTMLVideoElement): void;
  startLoad(): void;
  recoverMediaError(): void;
  destroy(): void;
}
interface Config {
  startPosition: number;
  pLoader?: object;
  fLoader?: object;
  maxBufferLength: number;
  maxMaxBufferLength: number;
  maxBufferSize?: number;
  backBufferLength: number;
}
interface HlsClass {
  new (config: Config): HlsPlayer;
  isSupported(): boolean; // the browser has the MediaSource it plays through (an iPhone before iOS 17.1 has none)
  Events: {
    ERROR: 'hlsError';
    FRAG_LOADED: 'hlsFragLoaded';
    FRAG_BUFFERED: 'hlsFragBuffered';
    INIT_PTS_FOUND: 'hlsInitPtsFound';
  };
  ErrorTypes: { NETWORK_ERROR: string; MEDIA_ERROR: string };
  DefaultConfig: { loader: LoaderClass };
}
declare global {
  interface Window {
    Hls?: HlsClass;
  }
}

/** The library, loaded with the first stream. */
export async function loadHls(): Promise<HlsClass> {
  await loadScriptOnce('hls.min.js');
  if (!window.Hls) throw new Error('hls.min.js brought no Hls');
  return window.Hls;
}

/** An error, for hlsRecovery (loading.ts). */
export function errorKind(d: HlsError, { ErrorTypes }: HlsClass): 'net' | 'media' | '' {
  return d.type === ErrorTypes.NETWORK_ERROR ? 'net' : d.type === ErrorTypes.MEDIA_ERROR ? 'media' : '';
}
/** What an error was, for the play row (`detail`): its kind, the HTTP status, the fragment. */
export function hlsWhy(d: HlsError): string {
  const c = d.response?.code,
    f = d.frag;
  return (
    (d.details || d.type || 'error') +
    (c != null ? ' ' + c : '') +
    (f ? ' ' + (f.sn === 'initSegment' ? 'init' : 'sn' + f.sn) : '')
  );
}
/** ms before hls.js loads again after its nth fatal network error: 1, 2, 4, 8 s. */
export const netWait = (n: number): number => Math.min(8000, 500 * Math.pow(2, n));
