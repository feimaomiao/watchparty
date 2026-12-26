interface Doers {
  relayout: () => void;
  redrawNames: () => void;
}
let doers: Doers | null = null;
export const setDoers = (all: Doers): void => void (doers = all);

export const relayout = (): void => doers?.relayout();
export const redrawNames = (): void => doers?.redrawNames();
