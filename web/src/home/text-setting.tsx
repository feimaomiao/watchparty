// A field that is saved as it is left, or on Enter. Escape puts back what it had.
import type { ComponentProps, KeyboardEvent } from 'react';
import { isIme } from '../ui/keys.ts';
import { useHeld } from '../ui/use-held.ts';

export function TextSetting({
  value,
  onSave,
  ...props
}: Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange' | 'onFocus' | 'onBlur' | 'onKeyDown'> & {
  value: string;
  /** Something else is in it than it had. What `value` says after this is what it shows. */
  onSave: (typed: string) => void;
}) {
  const held = useHeld(value);
  function keys(e: KeyboardEvent<HTMLInputElement>) {
    if (isIme(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.currentTarget.blur();
    } else if (e.key === 'Escape' && held.value !== held.was) {
      e.preventDefault(); // (what it is in stays open until the next one)
      held.set(held.was);
    }
  }
  return (
    <input
      type="text"
      autoComplete="off"
      {...props}
      value={held.value}
      onFocus={held.enter}
      onChange={e => held.set(e.target.value)}
      onKeyDown={keys}
      onBlur={() => {
        held.leave();
        if (held.value !== held.was) onSave(held.value);
      }}
    />
  );
}
