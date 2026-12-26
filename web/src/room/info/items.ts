import type { Item } from '../../shared/jellyfin.ts';
import { R } from '../page/core.ts';

export interface Items {
  readonly get: (id: string | null | undefined) => Item | null;
  readonly ask: (id: string | null | undefined) => void;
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
