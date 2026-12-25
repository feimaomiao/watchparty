// The info view: which of its pages is up (the lobby, a title card, or the picture), and what it says. What is drawn
// is in its store: what says the same is the same object.
import type { Item } from '../../shared/jellyfin.ts';
import type { ShowWire } from '../../shared/protocol.gen.ts';
import { createStore, type Readable } from '../../ui/store.ts';
import { el } from '../dom.ts';
import { titleLinger } from '../info.ts';
import { targetPos } from '../timeline.ts';
import { R } from './from-room.ts';
import { createItems } from './items.ts';
import { createSlot } from './slot.ts';
import type { Mode, Stage } from './stage.ts';
import { cardSays, doingNow, emptySays, showOn, showSays, type Act, type Drawn, type Says } from './words.ts';

export interface InfoState {
  /** null: Jellyfin hasn't said yet. */
  readonly says: Says | null;
  /** What the room is doing: a title card's one line that moves. */
  readonly doing: string;
  /** What Play was just pressed for: it does nothing until the room answers, or for a while. */
  readonly starting: string | null;
}
export interface InfoView {
  readonly store: Readable<InfoState>;
  readonly draw: () => void;
  /** Only the moving line. */
  readonly drawDoing: () => void;
  readonly shown: () => boolean;
  /** The picture of what is on plays here. */
  readonly played: () => void;
  readonly slotTaken: () => boolean;
  readonly ask: (id: string | undefined) => void;
  readonly item: (id: string | undefined) => Item | null;
  readonly goHome: () => boolean;
  readonly leaveHome: () => boolean;
  /** One of the room's shows, to look at. */
  readonly lookAt: (show: string) => void;
  readonly press: (act: Act) => void;
}

const CARD_LATE_S = 3; // further into the item than this when it came on here: no title card
const START_MS = 4000;

const said = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** `now`, with what says the same as in `was` out of it; `was` itself when all of it does. */
export function sameParts(was: Says | null, now: Says | null): Says | null {
  if (!was || !now) return now;
  const keep = <K extends keyof Says>(k: K): Says[K] => (said(was[k], now[k]) ? was[k] : now[k]);
  const next: Says = {
    title: keep('title'),
    episode: keep('episode'),
    meta: keep('meta'),
    over: now.over,
    allWatched: now.allWatched,
    acts: keep('acts'),
    doing: now.doing,
    here: keep('here'),
    together: keep('together'),
    strip: keep('strip')
  };
  return said(was, next) ? was : next;
}

export function createInfoView(stage: Stage): InfoView {
  const items = createItems(draw),
    slot = createSlot(),
    store = createStore<InfoState>({ says: null, doing: '', starting: null });
  // The item a title card is for, whether it is still up, and whether the item came on by itself: a short card then,
  // its words only, until the room pauses on it.
  let card: { readonly item: string; up: boolean; readonly byItself: boolean } | null = null,
    home = false, // this viewer went to the room's home while an item is on
    featured: string | null = null, // the show the lobby has: this viewer's pick, else the list's first
    beside: string | null = null, // on a paused title card: another of the room's shows, looked at
    placesOf: string | undefined, // the item on when the shows' next episodes were asked for: where they were left moves
    mode: Mode = null,
    since = 0,
    startT: number | undefined;

  function whichMode(): Mode {
    const tl = R.TL;
    if (!R.joined) return null;
    if (!tl?.item) {
      card = null;
      home = false;
      return 'lobby';
    }
    if (card?.item !== tl.item) {
      card = {
        item: tl.item,
        up: !(tl.phase === 'playing' && targetPos(tl, R.sNow()) > CARD_LATE_S),
        byItself: tl.phase !== 'paused'
      };
      beside = null;
    }
    if (home) return 'lobby';
    return card.up ? 'card' : null;
  }
  const isShort = () => mode === 'card' && !!card?.byItself && R.TL?.phase !== 'paused';

  function askShows() {
    const on = R.TL?.item ?? '';
    if (placesOf !== undefined && placesOf !== on) for (const x of R.SHOWS) items.old(x.next);
    placesOf = on;
    for (const x of R.SHOWS) {
      items.ask(x.series ?? x.movie);
      items.ask(x.next);
    }
  }
  const showOf = (id: string | null): ShowWire | undefined =>
    id ? R.SHOWS.find(x => (x.series ?? x.movie) === id) : undefined;

  function lobby(): Drawn {
    items.ask(R.TL?.item);
    const x = showOf(featured) ?? R.SHOWS[0];
    if (!x) return emptySays(items, home);
    askShows();
    return showSays(items, x, home);
  }
  function titleCard(): Drawn {
    const tl = R.TL;
    if (!tl) return { says: null };
    items.ask(tl.item);
    const paused = tl.phase === 'paused';
    if (paused) askShows();
    const x = paused && beside !== showOn(items) ? showOf(beside) : undefined;
    if (!x) beside = null;
    return x ? showSays(items, x, true) : cardSays(items, tl, isShort());
  }
  const doing = () => (mode === 'card' && R.TL ? doingNow(R.TL) : '');

  function setMode(next: Mode) {
    if (next !== mode) {
      const was = mode;
      stage.show(next, next ? 0 : titleLinger(was === 'card' && !!card?.byItself, Date.now() - since));
      mode = next;
      since = Date.now();
      slot.look(mode);
      if (!was !== !mode) window.dispatchEvent(new Event('wp-infoview'));
    } else slot.look(mode);
  }
  function draw(): void {
    const now = whichMode();
    setMode(now);
    stage.picture(now === 'lobby' && home, !!R.TL?.item);
    if (!now) return;
    const { says, art } = now === 'lobby' ? lobby() : titleCard();
    if (art !== undefined) stage.backdrop(art);
    stage.look(now, isShort());
    store.set({ says: sameParts(store.get().says, says), doing: doing() });
  }
  function leaveHome() {
    if (!home) return false;
    home = false;
    draw();
    return true;
  }
  function start({ id, resume }: { id: string; resume: boolean }) {
    clearTimeout(startT);
    store.set({ starting: id }); // (once: the room's answer puts another view here, and a failure says so)
    startT = window.setTimeout(() => store.set({ starting: null }), START_MS);
    home = false; // (what it switches to comes up, its title card first)
    R.startItem(id, resume);
  }
  return {
    store,
    draw,
    drawDoing() {
      if (mode !== 'card') return; // (as the card goes, its words stay a while)
      const now = doing();
      if (now !== store.get().doing) store.set({ doing: now });
    },
    shown: () => !!mode,
    played() {
      if (!card?.up || card.item !== R.P?.item) return;
      card.up = false;
      draw();
    },
    slotTaken: slot.taken,
    ask: items.ask,
    item: items.get,
    goHome() {
      if (home || !R.joined || !R.TL?.item) return false;
      home = true;
      beside = null;
      featured = showOn(items) ?? featured; // (what is on, and the strip beside it to switch)
      draw();
      return true;
    },
    leaveHome,
    lookAt(show) {
      if (mode === 'lobby') featured = show;
      else beside = show;
      draw();
    },
    press(act) {
      switch (act.k) {
        case 'play':
          if (act.start) start(act.start);
          else R.togglePlay('button');
          break;
        case 'next':
          R.playNext();
          break;
        case 'again':
          R.playAgain();
          break;
        case 'back':
          if (leaveHome()) break;
          beside = null;
          draw();
          break;
        case 'find':
          el('wp-search').focus();
          break;
        case 'shows':
          R.openSettings('shows');
      }
    }
  };
}
