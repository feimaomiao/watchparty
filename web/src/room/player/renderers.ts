// What draws the subtitles that aren't text: libass (web/subtitles-octopus.js) and libpgs (web/libpgs.js), as much of
// them as the room uses. Loaded with the first subtitle that needs one.
import { BASE } from '../page/core.ts';
import { loadScriptOnce } from '../page/scripts.ts';

interface Renderer {
  timeOffset: number;
  dispose(): void;
}
export interface AssRenderer extends Renderer {
  setCurrentTime(t: number): void;
}
export interface PgsRenderer extends Renderer {
  readonly ready: Promise<void>; // its file is here; rejected if it doesn't come (libpgs says so nowhere else)
}

export interface AssOptions {
  video: HTMLVideoElement;
  subContent?: string; // the subtitle itself, or where it is
  subUrl?: string;
  fonts: string[];
  fallbackFont: string;
  workerUrl: string;
  legacyWorkerUrl: string;
  timeOffset: number;
  onReady: () => void;
  onError: () => void;
}
interface PgsOptions {
  video: HTMLVideoElement;
  subUrl: string;
  workerUrl: string;
  timeOffset: number;
  aspectRatio: string;
}
type PgsClass = new (o: PgsOptions) => PgsRenderer;
declare global {
  interface Window {
    SubtitlesOctopus?: new (o: AssOptions) => AssRenderer;
  }
}

/** This server's files, whole addresses: a worker has no page to be relative to. */
export const here = (file: string): string => location.origin + BASE + '/' + file;

export async function loadOctopus(): Promise<NonNullable<Window['SubtitlesOctopus']>> {
  await loadScriptOnce('subtitles-octopus.js');
  if (!window.SubtitlesOctopus) throw new Error('subtitles-octopus.js brought no SubtitlesOctopus');
  return window.SubtitlesOctopus;
}

const isLibpgs = (m: unknown): m is { PgsRenderer: PgsClass } =>
  typeof m === 'object' && m !== null && 'PgsRenderer' in m && typeof m.PgsRenderer === 'function';
export async function loadPgs(): Promise<PgsClass> {
  const m: unknown = await import(/* @vite-ignore */ here('libpgs.js'));
  if (!isLibpgs(m)) throw new Error('libpgs.js brought no PgsRenderer');
  return m.PgsRenderer;
}
