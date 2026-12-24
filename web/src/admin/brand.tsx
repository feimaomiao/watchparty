import { cn } from 'cn';
import { Icon } from '../ui/icon.tsx';

/** Whose server this is, over the drawer and over the sign-in. */
export const Brand = ({
  id,
  name,
  href,
  className
}: {
  id?: string;
  name: string;
  href: string;
  className?: string;
}) => (
  <a className={cn('flex items-center gap-3.5 text-ink no-underline', className)} href={href}>
    <Icon name="theaters" className="size-10 rounded-lg bg-accent/20 text-center text-[26px]/[40px] text-accent" />
    <span>
      <b id={id} className="block text-[18.6px]/[1.25] font-medium wrap-anywhere">
        {name}
      </b>
      <small className="block text-sm text-dim">Watch Party server</small>
    </span>
  </a>
);
