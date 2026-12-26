import type { ComponentProps, KeyboardEvent } from 'react';
import { isIme } from '../ui/keys.ts';
import { useHeld } from '../ui/use-held.ts';

export function TextSetting({
  value,
  onSave,
  ...props
}: Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange' | 'onFocus' | 'onBlur' | 'onKeyDown'> & {
  value: string;
  onSave: (typed: string) => void;
}) {
  const held = useHeld(value);
  function keys(e: KeyboardEvent<HTMLInputElement>) {
    if (isIme(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.currentTarget.blur();
    } else if (e.key === 'Escape' && held.value !== held.was) {
      e.preventDefault();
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
