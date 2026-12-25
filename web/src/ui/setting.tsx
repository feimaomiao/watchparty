// A row of the page's Settings, whoever draws the part it is in (room.css .wp-set-item): its name, with at most a short
// line about it, at the left, and its control at the right.
import { cn } from 'cn';
import type { ComponentProps, ReactNode } from 'react';
import { Checkbox } from './checkbox.tsx';
import { Select } from './select.tsx';
import { useHeld } from './use-held.ts';

interface Said {
  label: ReactNode;
  note?: ReactNode;
  /** The line is a warning. */
  warn?: boolean;
}
const Name = ({ label, note, warn }: Said) => (
  <span className="wp-set-name">
    {label}
    {note && <small className={warn ? 'wp-set-warn' : undefined}>{note}</small>}
  </span>
);

export function Setting({ label, note, warn, className, children, ...props }: Said & ComponentProps<'div'>) {
  return (
    <div className={cn('wp-set-item', className)} {...props}>
      <Name label={label} note={note} warn={warn} />
      {children}
    </div>
  );
}

/** One that is on or off: all of the row is its label. */
export function SettingTick({
  label,
  note,
  on,
  onTick,
  hidden,
  row,
  ...props
}: Said & {
  name?: string;
  on: boolean;
  disabled?: boolean;
  onTick: (on: boolean) => void;
  hidden?: boolean;
  /** The row's data-wp. */
  row?: string;
}) {
  return (
    <label className="wp-set-item" hidden={hidden} data-wp={row}>
      <Name label={label} note={note} />
      <Checkbox checked={on} onChange={e => onTick(e.currentTarget.checked)} {...props} />
    </label>
  );
}

/** What is chosen of a list, and all of it. */
export interface Choice {
  readonly value: string;
  readonly options: readonly (readonly [value: string, text: string])[];
}

/**
 * A list to choose from. While it has the focus it stays as it is, and may be open: a browser closes one whose options
 * change under it. A new one is there once the focus has gone.
 */
export function Choose({
  choice,
  onPick,
  className,
  ...props
}: { choice: Choice; onPick: (value: string) => void } & Omit<
  ComponentProps<'select'>,
  'value' | 'onChange' | 'onFocus' | 'onBlur'
>) {
  const held = useHeld(choice),
    { value, options } = held.value;
  return (
    <Select
      value={value}
      onFocus={held.enter}
      onBlur={held.leave}
      onChange={e => {
        held.set({ options, value: e.currentTarget.value });
        onPick(e.currentTarget.value);
      }}
      className={cn('wp-set-sel', className)}
      {...props}
    >
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </Select>
  );
}
