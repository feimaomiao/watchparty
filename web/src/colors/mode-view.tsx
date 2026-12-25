import { Segmented } from '../ui/segmented.tsx';
import { useStore } from '../ui/use-store.ts';
import { MODES, type ModePick } from './mode.ts';

/** Light or dark, in Settings, Appearance. */
export const Mode = ({ mode }: { mode: ModePick }) => (
  <Segmented
    label="Light or dark"
    className="min-w-53 flex-none"
    choices={MODES}
    value={useStore(mode.store, s => s.mode)}
    onPick={mode.pick}
  />
);
