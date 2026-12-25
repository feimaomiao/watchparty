// The room's list of shows and movies, with this viewer's changes in it at once: over what the room last sent, until
// it sends a list that has them. The next change builds on them, not on what the room had before its answer came (quick
// ones would undo each other). One the room never took (someone else's went the other way) is let go after HOLD_MS.
import type { PageMessage, ShowWire } from '../../shared/protocol.gen.ts';

type List = readonly ShowWire[];
/** The list with a change in it, or the same one when it has it already. */
type Op = (list: List) => List;

export interface ShowList {
  readonly get: () => List;
  readonly of: (key: string) => ShowWire | null;
  /** What the room sent. */
  readonly came: (list: List) => void;
  // each of these: whether it was sent, or needn't be
  readonly add: (x: ShowWire) => boolean;
  readonly takeOff: (key: string) => boolean;
  /** Over the one before it. */
  readonly moveUp: (key: string) => boolean;
  /** The episode a show is at. */
  readonly pickNext: (series: string, episode: string) => boolean;
}

const HOLD_MS = 5000;

/** A series or a movie: its id. */
export const keyOf = (x: ShowWire): string => x.series ?? x.movie ?? '';
const find = (list: List, key: string) => list.find(x => keyOf(x) === key);

export function createShowList({
  send,
  now,
  changed
}: {
  send: (m: PageMessage) => boolean;
  /** The server's clock, ms. */
  now: () => number;
  changed: (list: List) => void;
}): ShowList {
  let given: List = [],
    list: List = [],
    pending: { op: Op; at: number }[] = [],
    said = '[]';

  function settle() {
    let next = given;
    pending = pending.filter(p => {
      const was = next;
      if (Date.now() - p.at < HOLD_MS) next = p.op(next);
      return next !== was;
    });
    list = next;
    const text = JSON.stringify(list);
    if (text === said) return;
    said = text;
    changed(list);
  }
  /** `frame`: how to say it. A removal and a new order have none of their own: the whole list as it leaves it. */
  function change(op: Op, frame?: PageMessage) {
    const next = op(list);
    if (next === list) return true;
    const whole: PageMessage = {
      type: 'room-meta',
      shows: next.map(x => (x.movie ? { movie: x.movie } : { series: x.series, next: x.next || null }))
    };
    if (!send(frame ?? whole)) return false;
    pending.push({ op, at: Date.now() });
    setTimeout(settle, HOLD_MS);
    settle();
    return true;
  }
  return {
    get: () => list,
    of: key => find(list, key) ?? null,
    came(all) {
      given = all;
      settle();
    },
    add: x =>
      change(
        l => (find(l, keyOf(x)) ? l : [...l, x]),
        x.movie
          ? { type: 'shows', op: 'add', movie: x.movie }
          : { type: 'shows', op: 'add', series: x.series, next: x.next ?? null }
      ),
    takeOff: key => change(l => (find(l, key) ? l.filter(x => keyOf(x) !== key) : l)),
    moveUp(key) {
      const over = list[list.findIndex(x => keyOf(x) === key) - 1];
      if (!over) return false;
      return change(l => {
        const x = find(l, key),
          to = l.findIndex(y => keyOf(y) === keyOf(over));
        if (!x || to < 0 || l.indexOf(x) < to) return l;
        const rest = l.filter(y => y !== x);
        return [...rest.slice(0, to), x, ...rest.slice(to)];
      });
    },
    pickNext(series, next) {
      const nextAt = now();
      return change(
        l => {
          const x = find(l, series);
          return !x || x.next === next ? l : l.map(y => (y === x ? { ...x, next, nextAt } : y));
        },
        { type: 'shows', op: 'next', series, next }
      );
    }
  };
}

/**
 * The key React knows each row by, in the list's new order. It moves a node by putting it in again, and one that is
 * put in again loses the keyboard and closes its open list: the row in use (`held`) stays where it is, and those it
 * would have moved for are made anew around it.
 */
export function rowKeys(
  was: readonly { readonly id: string; readonly key: string }[],
  ids: readonly string[],
  held: string | null
): string[] {
  const at = new Map(was.map(({ id }, i) => [id, i])),
    keys = new Map(was.map(({ id, key }) => [id, key]));
  const place = held === null ? -1 : ids.indexOf(held),
    before = held === null ? undefined : at.get(held);
  return ids.map((id, i) => {
    const key = keys.get(id) ?? id,
      overIt = before !== undefined && i < place && (at.get(id) ?? -1) > before;
    return overIt ? key + '+' : key;
  });
}
