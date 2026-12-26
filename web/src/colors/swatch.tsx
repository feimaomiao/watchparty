// A color to pick, as a round of it: one that is offered, or any (the browser's own picker is under it).
import { cn } from 'cn';
import type { ReactNode, Ref } from 'react';
import { PickInput } from '../ui/pick-input.tsx';
import { PlainButton } from '../ui/button.tsx';

export function Swatch({
  name,
  hex,
  on,
  onPick
}: {
  name: string;
  hex: string;
  on: boolean;
  onPick: (hex: string) => void;
}) {
  return (
    <PlainButton
      data-slot="swatch"
      className="wp-swatch"
      style={{ background: hex }}
      title={name}
      aria-label={name}
      aria-pressed={on}
      data-hex={hex}
      onClick={() => onPick(hex)}
    />
  );
}

/** `on`: the color is one picked here, and none of those offered. */
export function AnyColor({
  title,
  label = title,
  value,
  on,
  hex,
  className,
  onStep = () => {},
  onPick,
  onEnter,
  onLeave,
  hook,
  ref,
  children
}: {
  title: string;
  /** What the field says it is, when that isn't the title. */
  label?: string;
  value: string;
  on: boolean;
  /** What it is filled with. */
  hex?: string;
  className: string;
  onStep?: (hex: string) => void;
  onPick: (hex: string) => void;
  /** The field has the keyboard, and its picker may be open; and no more. */
  onEnter?: () => void;
  onLeave?: () => void;
  /** Its data-wp, for the tests. */
  hook?: string;
  ref?: Ref<HTMLLabelElement>;
  children?: ReactNode;
}) {
  return (
    <label
      ref={ref}
      data-slot="swatch"
      className={cn('wp-swatch', className, on && 'wp-swatch--on')}
      style={{ background: hex }}
      title={title}
    >
      {children}
      <PickInput
        type="color"
        aria-label={label}
        data-wp={hook}
        value={value}
        onStep={onStep}
        onPick={onPick}
        onFocus={onEnter}
        onBlur={e => {
          // (the picker's own window took the focus: the field is still the page's)
          if (e.currentTarget.ownerDocument.activeElement !== e.currentTarget) onLeave?.();
        }}
      />
    </label>
  );
}
