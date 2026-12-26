import { SLOT_WAIT_MS, slotTakes } from '../info.ts';
import { R } from '../page/core.ts';
import type { Mode } from './stage.ts';

export interface Slot {
  readonly taken: () => boolean;
  readonly look: (mode: Mode) => void;
}

export function createSlot(): Slot {
  let now: Mode = null,
    heldAt: number | null = null,
    was = false;
  const taken = () =>
    slotTakes({
      mode: now,
      was,
      phase: R.TL?.phase ?? '',
      heldMs: heldAt === null ? 0 : Date.now() - heldAt
    });
  function say() {
    if (taken() === was) return;
    was = !was;
    window.dispatchEvent(new Event('wp-callslot'));
  }
  return {
    taken,
    look(mode) {
      now = mode;
      const held = mode === 'card' && R.TL?.phase === 'paused';
      if (held !== (heldAt !== null)) {
        heldAt = held ? Date.now() : null;
        if (held) setTimeout(say, SLOT_WAIT_MS + 20);
      }
      say();
    }
  };
}
