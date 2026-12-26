import type { ComponentProps, ReactNode } from 'react';
import { cn } from 'cn';

export function Field({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field" className={cn('mb-[1.8em]', className)} {...props} />;
}

export function FieldLabel({ className, ...props }: ComponentProps<'label'>) {
  return <label data-slot="field-label" className={cn('mb-[.25em] block text-dim', className)} {...props} />;
}

export function FieldDescription({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field-description" className={cn('mt-[.25em] text-dim', className)} {...props} />;
}

/** Always on the page, empty while there is nothing wrong: a screen reader reads out what is put into it. */
export function FieldError({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      role="alert"
      data-slot="field-error"
      className={cn('mt-[.35em] text-alert empty:hidden', className)}
      {...props}
    />
  );
}

export interface About {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
}
export function about(id: string, desc: boolean, error?: string | null): About {
  const by = [desc && id + 'Desc', error !== undefined && id + 'Err'].filter(Boolean).join(' ');
  return { id, 'aria-describedby': by || undefined, 'aria-invalid': error ? true : undefined };
}

export function FormRow({
  id,
  label,
  desc,
  error,
  after,
  children
}: {
  id: string;
  label: ReactNode;
  desc?: ReactNode;
  error?: string | null;
  after?: ReactNode;
  children: (control: About) => ReactNode;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {children(about(id, !!desc, error))}
      {desc && <FieldDescription id={`${id}Desc`}>{desc}</FieldDescription>}
      {error !== undefined && <FieldError id={`${id}Err`}>{error}</FieldError>}
      {after}
    </Field>
  );
}
