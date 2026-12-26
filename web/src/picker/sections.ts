import type { EmoteMap, Emoticon, NamedEmote, PickGif } from '../overlay/app.ts';
import { filterEmotes } from '../overlay/emotes.ts';
import { emoticonList } from '../overlay/emoticons.ts';
import { gifPath } from '../overlay/gifs.ts';
import { lookUp } from '../shared/dict.ts';
import type { Gif, MineAttached } from '../shared/protocol.gen.ts';

export type What = { emote: string } | { glyph: string } | { emoticon: Emoticon } | { gif: PickGif };

export interface ToPick {
  map: EmoteMap;
  gifs: readonly Gif[];
  mine: readonly MineAttached[];
  recent: readonly string[];
  reactions: readonly string[];
  base: string;
}

export interface Cell {
  readonly key: string;
  readonly title: string;
  readonly lower: string;
  readonly what: What;
  readonly named: boolean;
  readonly char?: string;
  readonly src?: string;
  readonly srcset?: string | undefined;
  readonly alt?: string;
}

const pictureOf = (e: NamedEmote, named: boolean): Cell => ({
  key: e.name,
  title: e.name,
  lower: e.name.toLowerCase(),
  what: { emote: e.name },
  named,
  src: e.url,
  srcset: e.srcset,
  alt: e.name
});
const glyphOf = (char: string): Cell => ({
  key: char,
  title: char,
  lower: '',
  what: { glyph: char },
  named: false,
  char
});
const emoticonOf = (e: Emoticon): Cell => ({
  key: e.name,
  title: e.name + ' · ' + e.label,
  lower: '',
  what: { emoticon: e },
  named: false,
  char: e.char
});
const gifOf = (g: PickGif, base: string): Cell => ({
  key: g.id,
  title: g.name,
  lower: g.name.toLowerCase(),
  what: { gif: g },
  named: true,
  src: base + gifPath(g),
  alt: g.name
});

export const gifCells = (gifs: readonly PickGif[], base: string): Cell[] =>
  gifs.filter(g => gifPath(g)).map(g => gifOf(g, base));
export const allCells = (map: EmoteMap): Cell[] => filterEmotes(map, '').map(e => pictureOf(e, true));

export const finds = (cell: Cell, q: string): boolean => cell.lower.includes(q.toLowerCase());
export const howMany = (cells: readonly Cell[], q: string): number => cells.filter(c => finds(c, q)).length;

export interface Few {
  readonly recent: readonly Cell[];
  readonly reactions: readonly Cell[];
  readonly emoticons: readonly Cell[];
}
export function fewCells({ map, recent, reactions }: ToPick, q: string, once: boolean): Few {
  const seen = new Set<string>(),
    fresh = (cells: Cell[]): Cell[] => {
      if (!once) return cells;
      return cells.filter(c => {
        const as = c.char ?? c.title;
        return !seen.has(as) && seen.add(as);
      });
    };
  const used = recent.flatMap((name): Cell[] => {
    const e = lookUp(map, name);
    return e && !e.gif ? [pictureOf({ name, url: e.url, srcset: e.srcset }, false)] : [];
  });
  return {
    recent: q ? [] : fresh(used),
    reactions: q ? [] : fresh(reactions.map(glyphOf)),
    emoticons: fresh(emoticonList(q, 0).map(emoticonOf))
  };
}

export function firstFound(
  { room, mine, all }: Record<'room' | 'mine' | 'all', readonly Cell[]>,
  q: string
): What | null {
  const first = (cells: readonly Cell[]) => cells.find(c => finds(c, q))?.what,
    gif = q ? (first(room) ?? first(mine)) : undefined,
    [emoticon] = emoticonList(q, 1);
  return gif ?? (emoticon ? { emoticon } : (first(all) ?? null));
}
