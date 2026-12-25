// What modules ask for that others stand on: the ones that do it import those, so they can't be imported back.
// chat-overlay.ts says who does it. Until then nothing is drawn, and nothing happens.

interface Doers {
  relayout: () => void;
  redrawNames: () => void;
}
let doers: Doers | null = null;
export const setDoers = (all: Doers): void => void (doers = all);

/** Lays everything out again: a setting changed, a camera went into a window of its own. (callview/render.ts) */
export const relayout = (): void => doers?.relayout();
/** A name draws something else now: the emotes, or a GIF's picture is gone. (rows.ts redrawEmotes) */
export const redrawNames = (): void => doers?.redrawNames();
