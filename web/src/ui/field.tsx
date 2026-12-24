// A setting: its label, its control, what it does, and why it was refused. The control names the last two itself
// (aria-describedby), by ids of the view's own.
import type { ComponentProps } from 'react';
import { cn } from 'cn';

export function Field({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field" className={cn('mb-4', className)} {...props} />;
}

export function FieldLabel({ className, ...props }: ComponentProps<'label'>) {
  return <label data-slot="field-label" className={cn('mb-1 block text-dim', className)} {...props} />;
}

export function FieldDescription({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field-description" className={cn('mt-1 text-dim', className)} {...props} />;
}

/** Always on the page, empty while there is nothing wrong: a screen reader reads out what is put into it. */
export function FieldError({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div role="alert" data-slot="field-error" className={cn('mt-1.5 text-alert empty:hidden', className)} {...props} />
  );
}
