// Settings, Shows as it is drawn. It is looked at again every 2 s while it is up (what is here grows), and rests while
// it is out of sight. A row that says the same is the same object.
import { createEpisodePicker, type EpisodePicker } from '../../shows/episode-picker.ts';
import { libraryOf, type Library } from '../../shows/library.ts';
import { sizeText, wholeText } from '../../shows/words.ts';
import type { ShowWire } from '../../shared/protocol.gen.ts';
import { createStore, type Readable } from '../../ui/store.ts';
import { epWhere, movieLine } from '../shows.ts';
import { episodesOf, infoOf, nameOf } from './ahead.ts';
import { R } from './from-room.ts';
import { keyOf, rowKeys, type ShowList } from './list.ts';
import { badgeOf, holdersLine, nowSays, type Badge, type NowState } from './words.ts';

export interface MovieSays {
  readonly whole: boolean;
  readonly wholeText: string;
  /** It plays as it is, so it has no parts: it comes whole, and there is nothing to pick. */
  readonly noParts: boolean;
  readonly line: string;
}
export interface Row {
  readonly id: string;
  readonly key: string;
  /** A show's lists; a movie has none. */
  readonly picker: EpisodePicker | null;
  readonly says: {
    readonly name: string;
    readonly first: boolean;
    readonly canPlay: boolean;
    readonly badges: readonly Badge[];
    readonly movie: MovieSays | null;
  };
}
export interface ShowsState {
  readonly rows: readonly Row[];
  /** What a click did to the list, for a screen reader: the eye sees it. */
  readonly said: string;
  readonly holders: string;
  readonly used: string;
  readonly now: { readonly can: boolean; readonly text: string; readonly title: string };
  /** The row the keyboard was in went: this was its place in the list. */
  readonly lost: { readonly at: number } | null;
}
export interface ShowsView {
  readonly store: Readable<ShowsState>;
  readonly library: Library;
  /** Up, or out of sight. */
  readonly show: (up: boolean) => void;
  readonly draw: () => void;
  readonly say: (text: string) => void;
  /** The row the keyboard is in. */
  readonly held: (id: string | null) => void;
  readonly pickWhole: (id: string, whole: boolean) => void;
  readonly downloadNow: () => void;
}

const SURE_MS = 4000;
const NOT_READY: NowState = { can: false, why: 'off' };
const wholeKey = (id: string) => 'wp_lc_whole:' + id;

export function createShowsView(list: ShowList): ShowsView {
  const library = libraryOf(R),
    pickers = new Map<string, EpisodePicker>(),
    store = createStore<ShowsState>({
      rows: [],
      said: '',
      holders: '',
      used: '',
      now: { can: false, ...nowSays(NOT_READY, false) },
      lost: null
    });
  let up = false,
    again = false, // it has just come up: the lists' words (watched, where it was left) may be old
    held: string | null = null,
    sureUntil = 0; // the second click on Download now goes ahead before then

  function pickerOf(series: string) {
    let picker = pickers.get(series);
    if (!picker) {
      picker = createEpisodePicker({
        series,
        library,
        where: e => epWhere(e, R.TL, R.sNow()),
        onPick: id => !!id && list.pickNext(series, id) // (a season with no episodes: back to the room's)
      });
      pickers.set(series, picker);
    }
    return picker;
  }
  function movieSays(id: string): MovieSays {
    const lc = window.__wpLocalCopy,
      how = lc?.movieHow(id) ?? '';
    return {
      whole: R.pref(wholeKey(id), '') === 'on',
      wholeText: wholeText(infoOf(id)),
      noParts: how === 'original',
      line: movieLine({
        want: !!lc?.whole(id),
        how,
        roll: lc?.rollStatus(id) ?? null,
        copy: lc?.status(id) ?? null,
        streamOnly: !!lc?.streamOnly()
      })
    };
  }
  function row(x: ShowWire, i: number, key: string, was: Row | undefined): Row {
    const id = keyOf(x),
      lc = window.__wpLocalCopy,
      picker = x.series ? pickerOf(x.series) : null,
      says: Row['says'] = {
        name: nameOf(id),
        first: i === 0,
        canPlay: !!(x.movie || x.next),
        badges: lc ? episodesOf(x).map(ep => badgeOf(ep, lc.status(ep.Id))) : [],
        movie: x.movie ? movieSays(x.movie) : null
      };
    if (was?.key === key && JSON.stringify(was.says) === JSON.stringify(says)) return was;
    return { id, key, picker, says };
  }
  function draw() {
    if (!up) return;
    const all = list.get(),
      ids = all.map(keyOf),
      { rows: was, now: wasNow } = store.get();
    for (const id of pickers.keys()) if (!ids.includes(id)) pickers.delete(id);
    const keys = rowKeys(was, ids, held),
      old = new Map(was.map(r => [r.id, r])),
      rows = all.map((x, i) => row(x, i, keys[i] ?? '', old.get(keyOf(x))));
    const place = held === null || ids.includes(held) ? -1 : was.findIndex(r => r.id === held);

    const lc = window.__wpLocalCopy,
      nowState = lc?.nowState() ?? NOT_READY,
      now = { can: nowState.can, ...nowSays(nowState, Date.now() < sureUntil) };
    store.set({
      rows: rows.length === was.length && rows.every((r, i) => r === was[i]) ? was : rows,
      holders: holdersLine(R.HOLDERS, R.TL?.item),
      used: lc ? `${sizeText(lc.usedBytes())} of ${lc.budgetSet()} GB used` : store.get().used,
      now: JSON.stringify(now) === JSON.stringify(wasNow) ? wasNow : now,
      ...(place >= 0 && { lost: { at: place } })
    });
    for (const x of all) if (x.series) pickerOf(x.series).follow(x.next, again);
    again = false;
  }
  return {
    store,
    library,
    show(on) {
      up = again = on;
      draw();
    },
    draw,
    say: said => store.set({ said }),
    held: id => void (held = id),
    pickWhole(id, whole) {
      const lc = window.__wpLocalCopy;
      if (lc) lc.setWhole(id, whole);
      else R.setPref(wholeKey(id), whole ? 'on' : 'off');
      draw();
    },
    // With Streaming only on, which it turns off, a first click says so on the button.
    downloadNow() {
      const lc = window.__wpLocalCopy;
      if (!lc) return;
      if (lc.nowState().why === 'streamonly' && Date.now() >= sureUntil) {
        sureUntil = Date.now() + SURE_MS;
        setTimeout(draw, SURE_MS + 100);
      } else {
        sureUntil = 0;
        lc.downloadNow().then(draw, draw);
      }
      draw();
    }
  };
}
