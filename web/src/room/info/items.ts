// What Jellyfin says of the items the view names (overview, pictures' tags, where each was left), asked for once.
import type { Item } from '../../shared/jellyfin.ts';
import { R } from '../page/core.ts';

export interface Items {
  readonly get: (id: string | null | undefined) => Item | null;
  /** Asked for, unless it was. One that failed is asked for the next time. */
  readonly ask: (id: string | null | undefined) => void;
  /** Where it was left has moved: asked for once more, and what is known stands until then. */
  readonly old: (id: string | null | undefined) => void;
}

export function createItems(came: () => void): Items {
  const got = new Map<string, Item>(),
    asked = new Set<string>();
  return {
    get: id => got.get(id ?? '') ?? null,
    ask(id) {
      if (!id || asked.has(id) || !R.A) return;
      asked.add(id);
      R.item(id).then(
        it => {
          got.set(id, it);
          came();
        },
        () => asked.delete(id)
      );
    },
    old: id => void (id && got.has(id) && asked.delete(id))
  };
}
