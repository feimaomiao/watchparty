import type { PageMessage, ShowWire } from '../../shared/protocol.gen.ts';
import { keyOf } from '../shows.ts';

type List = readonly ShowWire[];
type Op = (list: List) => List;

export interface ShowList {
  readonly get: () => List;
  readonly of: (key: string) => ShowWire | null;
  readonly came: (list: List) => void;
  readonly add: (x: ShowWire) => boolean;
  readonly takeOff: (key: string) => boolean;
  readonly moveUp: (key: string) => boolean;
  readonly pickNext: (series: string, episode: string) => boolean;
}

const HOLD_MS = 5000;

const find = (list: List, key: string) => list.find(x => keyOf(x) === key);

export function createShowList({
  send,
  now,
  changed
}: {
  send: (m: PageMessage) => boolean;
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

/** React moves a node by putting it in again, which shuts an open <select> in it. */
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
