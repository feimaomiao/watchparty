import { cn } from 'cn';

export function Icon({ name, className }: { name: string; className?: string }) {
  return (
    <span data-slot="icon" aria-hidden="true" className={cn('material-icons shrink-0', className)}>
      {name}
    </span>
  );
}
