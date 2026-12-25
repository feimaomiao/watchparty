import { cn } from 'cn';

/** To the guide's part about downloads. */
export function HelpLink({ href, className }: { href: string; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener" className={cn('whitespace-nowrap text-accent', className)}>
      How downloads work
    </a>
  );
}
