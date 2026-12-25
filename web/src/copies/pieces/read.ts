import { codeOf, thrown } from '../../shared/errors.ts';
import { mseFix } from '../mse.ts';
import { quietRead } from '../quiet-read.ts';
import { playlist, rangeHere } from '../roll-plan.ts';
import { err } from '../state.ts';
import { refreshIx } from './fetch.ts';
import { FAKE_URL, isLive, pieces, rangeUrl, rolls } from './state.ts';
import type { Live, Session } from './state.ts';

// -- reading for the player --
function partFile(s: Live, i: number | 'init'): Promise<File> {
  const name = i === 'init' ? 'init' : 'p' + i;
  const have = s.files.get(i);
  if (have) return Promise.resolve(have);
  return s.dir
    .getFileHandle(name)
    .then(h => h.getFile())
    .then(f => {
      s.files.set(i, f);
      return f;
    });
}
// bytes [a, b) of the conversion: from the parts here when they hold all of it, else from the server
function readRange(s: Live, a: number, b: number, signal: AbortSignal): Promise<ArrayBuffer> {
  const rec = (!s.owner && rolls()[s.itemId]) || s.rec, // (another tab holds it: its record as last saved)
    P = pieces.part;
  let rd: Promise<ArrayBuffer>;
  if (a === 0 && b === s.ix.init && rec.init === b) rd = partFile(s, 'init').then(f => f.slice(0, b).arrayBuffer());
  else if (rangeHere(rec.parts, a, b, P)) {
    const ps: number[] = [];
    for (let i = Math.floor(a / P); i * P < b; i++) ps.push(i);
    rd = Promise.all(
      ps.map(j => partFile(s, j).then(f => f.slice(Math.max(0, a - j * P), Math.min(P, b - j * P))))
    ).then(sl => new Blob(sl).arrayBuffer());
  } else rd = Promise.reject(err('here'));
  return rd.then(
    buf => {
      s.hits = (s.hits || 0) + 1;
      return buf;
    },
    () => {
      if (signal.aborted) throw err('stopped');
      s.misses = (s.misses || 0) + 1;
      return quietRead(rangeUrl(s, rec, a, b), signal);
    }
  );
}

// what hls.js's loaders are given, and what it reads of them (its LoaderContext, LoaderStats, LoaderCallbacks)
interface LoadContext {
  url: string;
  rangeStart?: number;
  rangeEnd?: number;
  frag?: { sn: number | 'initSegment' };
}
interface LoadCallbacks {
  onSuccess(answer: { url: string; data: string | ArrayBuffer }, s: LoadStats, ctx: LoadContext, net: null): void;
  onError(e: { code: number; text: string }, ctx: LoadContext, net: null, s: LoadStats): void;
  onTimeout?(s: LoadStats, ctx: LoadContext, net: null): void;
}
type LoadStats = ReturnType<typeof stats>;
function stats() {
  const t = performance.now();
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: t, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 }
  };
}
class Loader {
  stats = stats();
  context: LoadContext | null = null;
  ctrl: AbortController | null = null;

  abort(): void {
    this.stats.aborted = true;
    this.ctrl?.abort();
  }
  destroy(): void {
    this.abort();
  }
  protected done(ctx: LoadContext, cb: LoadCallbacks, data: string | ArrayBuffer, n: number): void {
    const t = performance.now();
    this.stats.loaded = this.stats.total = n;
    this.stats.loading.first = this.stats.loading.end = t;
    cb.onSuccess({ url: ctx.url, data: data }, this.stats, ctx, null);
  }
}
interface PlayerLoader extends Loader {
  load(ctx: LoadContext, cfg: unknown, cb: LoadCallbacks): void;
}
/** hls.js's config.pLoader and config.fLoader. */
export interface HlsLoaders {
  pLoader: new () => PlayerLoader;
  fLoader: new () => PlayerLoader;
}
const said = (e: unknown): string => thrown(e).message || 'undefined';
// hls.js's loaders: the playlist from the index, fragments by range
export function loaders(session: Session): HlsLoaders {
  if (!isLive(session)) throw err('noindex'); // (open() gave it to nobody yet)
  const s = session;
  class PLoader extends Loader {
    load(ctx: LoadContext, _cfg: unknown, cb: LoadCallbacks): void {
      this.context = ctx;
      this.stats = stats();
      (s.ix.done ? Promise.resolve() : refreshIx(s)).then(
        () => {
          if (this.stats.aborted) return;
          const txt = playlist(s.ix, FAKE_URL);
          this.done(ctx, cb, txt, txt.length);
        },
        (e: unknown) => {
          if (!this.stats.aborted) cb.onError({ code: 0, text: said(e) }, ctx, null, this.stats);
        }
      );
    }
  }
  class FLoader extends Loader {
    load(ctx: LoadContext, _cfg: unknown, cb: LoadCallbacks): void {
      const a = ctx.rangeStart || 0,
        b = ctx.rangeEnd || 0,
        init = ctx.frag?.sn === 'initSegment';
      this.context = ctx;
      this.stats = stats();
      this.ctrl = new AbortController();
      if (!(b > a)) {
        cb.onError({ code: 0, text: 'no range' }, ctx, null, this.stats);
        return;
      }
      readRange(s, a, b, this.ctrl.signal).then(
        buf => {
          if (this.stats.aborted) return;
          if (!init) mseFix(buf, a);
          this.done(ctx, cb, buf, buf.byteLength);
        },
        (e: unknown) => {
          if (this.stats.aborted) return;
          // (a timeout is hls.js's to retry by its own rule for them, as with its own loader)
          if (codeOf(e) === 'timeout' && cb.onTimeout) cb.onTimeout(this.stats, ctx, null);
          else cb.onError({ code: 0, text: said(e) }, ctx, null, this.stats);
        }
      );
    }
  }
  return { pLoader: PLoader, fLoader: FLoader };
}
