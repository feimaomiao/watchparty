import type { ComponentProps } from 'react';
import { cn } from 'cn';

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      data-slot="select"
      className={cn(
        'min-w-0 rounded-md border border-solid border-line bg-raised px-2.25 py-1 text-base text-text ' +
          'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent/60',
        className
      )}
      {...props}
    />
  );
}
