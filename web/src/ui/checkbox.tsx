// The browser's own checkbox, drawn by us: a label, a form, a keyboard and a screen reader know it as it is.
import type { ComponentProps } from 'react';
import { cn } from 'cn';

export function Checkbox({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  return (
    <input
      type="checkbox"
      data-slot="checkbox"
      className={cn(
        'relative m-0 size-[1.3em] shrink-0 cursor-pointer appearance-none rounded-[.14em] border-[.1em] border-solid ' +
          'border-ink/80 bg-transparent p-0 checked:border-fill checked:bg-fill disabled:cursor-default disabled:opacity-50 ' +
          'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent/60 ' +
          "checked:after:absolute checked:after:top-[10%] checked:after:left-[32%] checked:after:h-[56%] checked:after:w-[28%] checked:after:rotate-45 checked:after:border-0 checked:after:border-r-[.18em] checked:after:border-b-[.18em] checked:after:border-solid checked:after:border-on-accent checked:after:content-['']",
        className
      )}
      {...props}
    />
  );
}
