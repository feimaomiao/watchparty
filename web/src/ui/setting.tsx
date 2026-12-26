import { cn } from 'cn';
import type { ComponentProps, ReactNode } from 'react';
import { Checkbox } from './checkbox.tsx';
import { Select } from './select.tsx';
import { useHeld } from './use-held.ts';

interface Said {
  label: ReactNode;
  note?: ReactNode;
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
  row?: string;
}) {
  return (
    <label className="wp-set-item" hidden={hidden} data-wp={row}>
      <Name label={label} note={note} />
      <Checkbox checked={on} onChange={e => onTick(e.currentTarget.checked)} {...props} />
    </label>
  );
}

export interface Choice {
  readonly value: string;
  readonly options: readonly (readonly [value: string, text: string])[];
}

// A browser closes an open list whose options change under it.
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
