import type { ComponentProps } from 'react';
import { cn } from 'cn';

const box =
  'block w-full min-w-0 rounded-md border border-solid border-line bg-field px-2.25 py-1 text-base text-text ' +
  'placeholder:text-faint focus:border-accent focus:outline-0 read-only:bg-transparent read-only:text-dim ' +
  'aria-invalid:border-alert aria-invalid:focus:outline-2 aria-invalid:focus:outline-accent';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input data-slot="input" className={cn(box, className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea data-slot="textarea" className={cn(box, 'resize-y font-mono', className)} {...props} />;
}
