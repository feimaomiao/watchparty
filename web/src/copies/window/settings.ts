// The download settings, in the page's Settings (room-home.js makes the box they are in): what each is set to and what
// it says of itself. Some are this viewer's for this room (every room keeps its own, and everyone in it picks their
// own), the rest this browser's.
import { createStore, type Readable } from '../../ui/store.ts';
import type { CopiesApp } from '../app.ts';
import type { StoreKind } from '../settings.ts';
import { fmtBytes, fmtRate } from '../words.ts';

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

export function createDownloads(LC: CopiesApp): Downloads {
  const { st } = LC;
  let free = { text: '', at: 0, kind: LC.storeKind() };

  function freeText(): string {
    const kind = LC.storeKind();
    if (free.kind !== kind) free = { text: '', at: 0, kind: kind }; // (a folder says none)
    if (Date.now() - free.at >= FREE_MS) {
      const asked = free;
      asked.at = Date.now();
      void LC.freeSpace().then(bytes => {
        const text = bytes != null ? fmtBytes(bytes) + ' free in this browser' : '';
        if (asked.text === text) return;
        asked.text = text;
        if (asked === free) look();
      });
    }
    return free.text;
  }

  function linkText(pick: number | 'auto', over: boolean): string {
    const link = LC.link();
    if (link && over)
      return `More than your connection usually carries (${fmtRate(link.fits)} fits): a movie in parts may stop to load.`;
    if (pick === 0) return 'Exactly as on the server: a 4K movie is often 20–80 GB.';
    if (!link?.usual) return "Your connection hasn't been measured yet.";
    return `Your connection usually carries ${fmtRate(link.usual)}${link.now ? ` (${fmtRate(link.now)} right now)` : ''}.`;
  }

  function whereText(): string {
    if (!LC.supports('folder')) return 'A folder needs desktop Chrome or Edge.';
    if (LC.storeKind() !== 'folder') return '';
    // (one whose access is lost: asked for at the top of the window)
    return (st.folderName ? `“${st.folderName}”. ` : '') + 'The browser may ask for access again after a restart.';
  }

  function now(): DownloadsShown {
    const pick = LC.levelPick(),
      fits = LC.link()?.fits ?? 0,
      over = pick !== 'auto' && fits > 0 && (pick === 0 || pick > fits),
      limit = String(LC.budgetSet()),
      left = freeText();
    const limits = [...new Set([...LIMITS_GB, limit])].sort((a, b) => +a - +b);
    return {
      on: !LC.streamOnly(),
      quality: choice(String(pick), [
        { value: 'auto', label: 'Auto: ' + fmtRate(LC.autoLevel()) },
        { value: '0', label: 'Original' },
        ...LC.host()
          .levels()
          .map(bps => ({ value: String(bps), label: fmtRate(bps) }))
      ]),
      link: linkText(pick, over),
      over: over,
      play: LC.playCopies(),
      ahead: choice(String(LC.ahead()), AHEAD),
      share: LC.shareOn(),
      limit: choice(
        limit,
        limits.map(gb => ({ value: gb, label: gb + ' GB' }))
      ),
      used: fmtBytes(LC.usedBytes()) + ' used' + (left ? ', ' + left : '') + '.',
      kind: LC.storeKind(),
      inBrowser: LC.supports('browser'),
      inFolder: LC.supports('folder'),
      where: whereText(),
      episodes: choice(LC.cleanOn() ? 'on' : 'off', [
        { value: 'on', label: `Delete after ${Math.round(LC.GRACE_MS / 60000)} minutes` },
        { value: 'off', label: 'Keep' }
      ]),
      movies: choice(LC.pref('wp_lc_movie_days', '0'), MOVIES)
    };
  }
  const store = createStore(now());
  const look = () => store.set(now());
  let stop: (() => void) | null = null; // following the engine

  /** `change`, told to the engine, and shown: what one is set to changes what the others say. */
  const set = (change: () => void) => {
    change();
    LC.emit();
    look();
  };
  const put = (key: string) => (value: string) => set(() => LC.setPref(key, value));

  // where copies are kept: this browser's private storage, or a folder (the one picked before, else asked for)
  function moveTo(kind: StoreKind, interactive: boolean): void {
    LC.setPref('wp_lc_store', kind);
    if (st.job) LC.stop('store');
    for (const id of Object.keys(st.urls)) LC.revoke(id);
    st.idx = null;
    st.idxErr = null;
    void LC.loadIndex(interactive); // (says that it did)
    look();
  }
  async function pickFolder(): Promise<void> {
    const asked = window.showDirectoryPicker?.({ id: 'wp-copies', mode: 'readwrite' });
    const folder = await asked?.catch(() => null);
    if (!folder) return look(); // (none was picked)
    try {
      await LC.idbDo('readwrite', s => s.put(folder, 'folder'));
    } catch (e) {
      LC.toast("Can't keep copies in that folder: " + LC.explain(e));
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
        stop ??= LC.onChange(look);
        return look();
      }
      stop?.();
      stop = null;
    },
    download: on =>
      set(() => {
        st.note = '';
        LC.setStreamOnly(!on); // (off: stops a download under way)
      }),
    quality: put('wp_lc_quality'),
    play: on => put('wp_lc_play')(on ? 'copy' : 'stream'),
    ahead: put('wp_lc_ahead'),
    share: on =>
      set(() => {
        LC.setPref('wp_lc_stream_share', on ? 'on' : 'off');
        LC.share.retryAt = 0;
      }),
    limit(gb) {
      LC.setPref('wp_lc_budget_gb', gb);
      LC.budgetChanged();
      look();
    },
    keepIn(kind) {
      if (kind === LC.storeKind()) return;
      if (kind === 'browser') moveTo(kind, false);
      else
        LC.folderHandle().then(had => {
          if (had) moveTo(kind, false);
          else pick();
        }, pick);
    },
    pickFolder: pick,
    episodes: put('wp_lc_clean'),
    movies: put('wp_lc_movie_days')
  };
}
