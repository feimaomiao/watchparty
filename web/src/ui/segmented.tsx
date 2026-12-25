// One of a few, side by side: the browser's own radio buttons, each under its word, so the arrow keys go along them.
import { cn } from 'cn';
import { useId } from 'react';

export function Segmented<T extends string>({
  label,
  choices,
  value,
  onPick,
  className,
  ...props
}: {
  id?: string;
  label: string;
  /** `off`: there, but not to be picked. `title`: more about it. */
  choices: readonly (readonly [value: T, text: string, off?: boolean, title?: string])[];
  value: T;
  onPick: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      data-slot="segmented"
      aria-label={label}
      className={cn('flex overflow-hidden rounded-[7px] border border-solid border-line', className)}
      {...props}
    >
      {choices.map(([choice, text, off, title]) => (
        <label
          key={choice}
          data-slot="segment"
          title={title}
          className={cn(
            'relative flex-1 bg-ink/3 px-3 py-1.5 text-center text-sm whitespace-nowrap text-dim not-first:border-0 ' +
              'not-first:border-l not-first:border-solid not-first:border-line hover:bg-ink/7 hover:text-text ' +
              'has-checked:bg-accent-soft has-checked:font-[650] has-checked:text-accent has-checked:inset-ring ' +
              'has-checked:inset-ring-accent/55 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 ' +
              'has-focus-visible:outline-accent has-disabled:pointer-events-none has-disabled:opacity-45'
          )}
        >
          {/* (over all of it: a click anywhere is one on the button itself) */}
          <input
            type="radio"
            data-slot="radio"
            data-mode={choice}
            name={name}
            className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
            checked={choice === value}
            disabled={off}
            onChange={() => onPick(choice)}
          />
          {text}
        </label>
      ))}
    </div>
  );
}
