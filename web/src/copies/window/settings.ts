// The download settings, in the page's Settings (home/ makes the box they are in): what each is set to and what
// it says of itself. Some are this viewer's for this room (every room keeps its own, and everyone in it picks their
// own), the rest this browser's.
import { fmtRate } from '../../shared/connection.ts';
import { createStore, type Readable } from '../../ui/store.ts';
import type { StoreKind } from '../settings.ts';
import { sizeText } from '../../shared/size.ts';
import type { Engine } from './engine.ts';

declare global {
  interface Window {
    /** Chrome and Edge on a computer. */
    showDirectoryPicker?(how: { id: string; mode: 'readwrite' }): Promise<FileSystemDirectoryHandle>;
  }
}

/** One of a list. */
export interface Option {
  readonly value: string;
  readonly label: string;
}

const FREE_MS = 5000; // the free space is asked for at most this often, and shown from the last answer

const AHEAD: readonly Option[] = [
  { value: '0', label: 'None' },
  { value: '1', label: '1 episode' },
  { value: '2', label: '2 episodes' },
  { value: '3', label: '3 episodes' },
  { value: '5', label: '5 episodes' }
];
const LIMITS_GB = ['2', '5', '10', '20', '40', '80', '160'] as const;
const MOVIES: readonly Option[] = [
  { value: '1', label: 'Delete after a day' },
  { value: '7', label: 'Delete after a week' },
  { value: '30', label: 'Delete after a month' },
  { value: '0', label: 'Keep' }
];

export interface Choice {
  readonly value: string;
  readonly options: readonly Option[];
}
export interface DownloadsShown {
  readonly on: boolean; // not Streaming only
  readonly quality: Choice;
  readonly link: string; // what the connection carries, or what the pick means
  readonly over: boolean; // the pick is more than that
  readonly play: boolean;
  readonly ahead: Choice;
  readonly share: boolean;
  readonly limit: Choice;
  readonly used: string;
  readonly kind: StoreKind;
  /** Where this browser can keep copies. */
  readonly inBrowser: boolean;
  readonly inFolder: boolean;
  readonly where: string;
  readonly episodes: Choice;
  readonly movies: Choice;
}

export interface Downloads {
  readonly store: Readable<DownloadsShown>;
  /** Up, or out of sight: looked at now, and followed for as long as it is up. */
  readonly show: (up: boolean) => void;
  readonly download: (on: boolean) => void;
  readonly quality: (level: string) => void;
  readonly play: (on: boolean) => void;
  readonly ahead: (episodes: string) => void;
  readonly share: (on: boolean) => void;
  readonly limit: (gb: string) => void;
  readonly keepIn: (kind: StoreKind) => void;
  readonly pickFolder: () => void;
  readonly episodes: (watched: string) => void;
  readonly movies: (days: string) => void;
}

/** A value that is none of the options (set in another version, or by hand) is one more. */
const choice = (value: string, options: readonly Option[]): Choice => ({
  value: value,
  options: options.some(o => o.value === value) ? options : [...options, { value: value, label: value }]
});

export function createDownloads(engine: Engine): Downloads {
  const { st } = engine;
  let free = { text: '', at: 0, kind: engine.storeKind() };

  function freeText(): string {
    const kind = engine.storeKind();
    if (free.kind !== kind) free = { text: '', at: 0, kind: kind }; // (a folder says none)
    if (Date.now() - free.at >= FREE_MS) {
      const asked = free;
      asked.at = Date.now();
      void engine.freeSpace().then(bytes => {
        const text = bytes != null ? sizeText(bytes) + ' free in this browser' : '';
        if (asked.text === text) return;
        asked.text = text;
        if (asked === free) look();
      });
    }
    return free.text;
  }

  function linkText(pick: number | 'auto', over: boolean): string {
    const link = engine.link();
    if (link && over)
      return `More than your connection usually carries (${fmtRate(link.fits)} fits): a movie in parts may stop to load.`;
    if (pick === 0) return 'Exactly as on the server: a 4K movie is often 20–80 GB.';
    if (!link?.usual) return "Your connection hasn't been measured yet.";
    return `Your connection usually carries ${fmtRate(link.usual)}${link.now ? ` (${fmtRate(link.now)} right now)` : ''}.`;
  }

  function whereText(): string {
    if (!engine.supports('folder')) return 'A folder needs desktop Chrome or Edge.';
    if (engine.storeKind() !== 'folder') return '';
    // (one whose access is lost: asked for at the top of the window)
    return (st.folderName ? `“${st.folderName}”. ` : '') + 'The browser may ask for access again after a restart.';
  }

  function now(): DownloadsShown {
    const pick = engine.levelPick(),
      fits = engine.link()?.fits ?? 0,
      over = pick !== 'auto' && fits > 0 && (pick === 0 || pick > fits),
      limit = String(engine.budgetSet()),
      left = freeText();
    const limits = [...new Set([...LIMITS_GB, limit])].sort((a, b) => +a - +b);
    return {
      on: !engine.streamOnly(),
      quality: choice(String(pick), [
        { value: 'auto', label: 'Auto: ' + fmtRate(engine.autoLevel()) },
        { value: '0', label: 'Original' },
        ...engine
          .host()
          .levels()
          .map(bps => ({ value: String(bps), label: fmtRate(bps) }))
      ]),
      link: linkText(pick, over),
      over: over,
      play: engine.playCopies(),
      ahead: choice(String(engine.ahead()), AHEAD),
      share: engine.shareOn(),
      limit: choice(
        limit,
        limits.map(gb => ({ value: gb, label: gb + ' GB' }))
      ),
      used: sizeText(engine.usedBytes()) + ' used' + (left ? ', ' + left : '') + '.',
      kind: engine.storeKind(),
      inBrowser: engine.supports('browser'),
      inFolder: engine.supports('folder'),
      where: whereText(),
      episodes: choice(engine.cleanOn() ? 'on' : 'off', [
        { value: 'on', label: `Delete after ${Math.round(engine.GRACE_MS / 60000)} minutes` },
        { value: 'off', label: 'Keep' }
      ]),
      movies: choice(engine.pref('wp_lc_movie_days', '0'), MOVIES)
    };
  }
  const store = createStore(now());
  const look = () => store.set(now());
  let stop: (() => void) | null = null; // following the engine

  /** `change`, told to the engine, and shown: what one is set to changes what the others say. */
  const set = (change: () => void) => {
    change();
    engine.emit();
    look();
  };
  const put = (key: string) => (value: string) => set(() => engine.setPref(key, value));

  // where copies are kept: this browser's private storage, or a folder (the one picked before, else asked for)
  function moveTo(kind: StoreKind, interactive: boolean): void {
    engine.setPref('wp_lc_store', kind);
    if (st.job) engine.stop('store');
    for (const id of Object.keys(st.urls)) engine.revoke(id);
    st.idx = null;
    st.idxErr = null;
    void engine.loadIndex(interactive); // (says that it did)
    look();
  }
  async function pickFolder(): Promise<void> {
    const asked = window.showDirectoryPicker?.({ id: 'wp-copies', mode: 'readwrite' });
    const folder = await asked?.catch(() => null);
    if (!folder) return look(); // (none was picked)
    try {
      await engine.idbDo('readwrite', s => s.put(folder, 'folder'));
    } catch (e) {
      engine.toast("Can't keep copies in that folder: " + engine.explain(e));
      return look();
    }
    st.folderName = folder.name;
    moveTo('folder', true);
  }
  const pick = () => void pickFolder();

  return {
    store: store,
    show(up) {
      if (up) {
        stop ??= engine.onChange(look);
        return look();
      }
      stop?.();
      stop = null;
    },
    download: on =>
      set(() => {
        st.note = '';
        engine.setStreamOnly(!on); // (off: stops a download under way)
      }),
    quality: put('wp_lc_quality'),
    play: on => put('wp_lc_play')(on ? 'copy' : 'stream'),
    ahead: put('wp_lc_ahead'),
    share: on =>
      set(() => {
        engine.setPref('wp_lc_stream_share', on ? 'on' : 'off');
        engine.share.retryAt = 0;
      }),
    limit(gb) {
      engine.setPref('wp_lc_budget_gb', gb);
      engine.budgetChanged();
      look();
    },
    keepIn(kind) {
      if (kind === engine.storeKind()) return;
      if (kind === 'browser') moveTo(kind, false);
      else
        engine.folderHandle().then(had => {
          if (had) moveTo(kind, false);
          else pick();
        }, pick);
    },
    pickFolder: pick,
    episodes: put('wp_lc_clean'),
    movies: put('wp_lc_movie_days')
  };
}
