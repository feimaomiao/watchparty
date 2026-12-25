// What there is to pick, in the chat's emote picker and in the sticker tray: the sections, their cells, and what of them
// a search finds.
import type { EmoteMap, Emoticon, NamedEmote, PickGif } from '../overlay/app.ts';
import { filterEmotes } from '../overlay/emotes.ts';
import { emoticonList } from '../overlay/emoticons.ts';
import { gifPath } from '../overlay/gifs.ts';
import type { State } from '../overlay/page/core.ts';
import { lookUp } from '../shared/dict.ts';
import type { Gif, MineAttached } from '../shared/protocol.gen.ts';

/** What a cell stands for. A glyph: one of the room's reactions. */
export type What = { emote: string } | { glyph: string } | { emoticon: Emoticon } | { gif: PickGif };

/** All of it, as it is now. */
export interface ToPick {
  map: EmoteMap;
  gifs: readonly Gif[]; // the room's
  mine: readonly MineAttached[]; // the viewer's own
  recent: readonly string[]; // names, and in the tray reactions too
  reactions: readonly string[]; // none in the chat
  base: string; // the path this server is served under
}
/** From the overlay's state. `reactions`: the room's are to be picked too. */
export const toPick = (s: State, reactions: boolean): ToPick => ({
  map: s.emoteMap,
  gifs: s.gifs,
  mine: s.myGifs,
  recent: s.recentEmotes,
  reactions: reactions ? s.reactionSet : [],
  base: window.__wpBase ?? ''
});

/** Plain data: a cell that says the same stays the same object (ui/store.ts keepRows). */
export interface Cell {
  readonly key: string;
  readonly title: string;
  readonly lower: string; // its name, for the search
  readonly what: What;
  readonly named: boolean; // it says its name in data-name: a GIF, or one of all the emotes
  readonly char?: string; // a glyph, or else a picture:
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

/** A set of GIFs, one that can be drawn. */
export const gifCells = (gifs: readonly PickGif[], base: string): Cell[] =>
  gifs.filter(g => gifPath(g)).map(g => gifOf(g, base));
/** Every emote but the GIFs, which have their own sections. */
export const allCells = (map: EmoteMap): Cell[] => filterEmotes(map, '').map(e => pictureOf(e, true));

export const finds = (cell: Cell, q: string): boolean => cell.lower.includes(q.toLowerCase());
export const howMany = (cells: readonly Cell[], q: string): number => cells.filter(c => finds(c, q)).length;

/** The short sections between the GIFs and all the emotes. */
export interface Few {
  readonly recent: readonly Cell[];
  readonly reactions: readonly Cell[];
  readonly emoticons: readonly Cell[];
}
/**
 * once: nothing is there twice (the tray, where an emoticon is its emoji). Recent and the reactions are for browsing: a
 * search has neither.
 */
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
    if (e && !e.gif) return [pictureOf({ name, url: e.url, srcset: e.srcset }, false)];
    return reactions.includes(name) ? [glyphOf(name)] : [];
  });
  return {
    recent: q ? [] : fresh(used),
    reactions: q ? [] : fresh(reactions.map(glyphOf)),
    emoticons: fresh(emoticonList(q, 0).map(emoticonOf))
  };
}

/**
 * What Enter takes for a search: the first that shows. With nothing searched it is no GIF, which would be sent at once.
 */
export function firstFound(from: ToPick, q: string): What | null {
  const lq = q.toLowerCase(),
    gif = q ? [...from.gifs, ...from.mine].find(g => gifPath(g) && g.name.toLowerCase().includes(lq)) : null;
  if (gif) return { gif };
  const [emoticon] = emoticonList(q, 1);
  if (emoticon) return { emoticon };
  const [emote] = filterEmotes(from.map, q);
  return emote ? { emote: emote.name } : null;
}
