import { cn } from 'cn';
import type { ReactNode } from 'react';
import { Button, type ButtonProps } from '../ui/button.tsx';
import { Icon } from '../ui/icon.tsx';

export function RowHead({ name, className, children }: { name: string; className?: string; children: ReactNode }) {
  return (
    <div data-slot="row-head" className={cn('flex items-center gap-1.5', className)}>
      <b title={name} className="min-w-0 flex-1 truncate font-serif leading-[normal] font-semibold">
        {name}
      </b>
      {children}
    </div>
  );
}

export function RowButton({
  icon,
  title,
  of,
  className,
  ...props
}: Omit<ButtonProps, 'title' | 'children'> & { icon: string; title: string; of: string }) {
  return (
    <Button title={title} aria-label={`${title}: ${of}`} className={cn('shrink-0 px-1.5 py-0.5', className)} {...props}>
      <Icon name={icon} />
    </Button>
  );
}
