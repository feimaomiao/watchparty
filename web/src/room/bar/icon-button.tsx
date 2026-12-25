import { cn } from 'cn';
import { Button, type ButtonProps } from '../../ui/button.tsx';
import { Icon } from '../../ui/icon.tsx';

/** A button of the bar that is only an icon. `quiet`: without a box, until the mouse is on it. */
export function IconButton({
  icon,
  label,
  quiet,
  className,
  children,
  ...props
}: Omit<ButtonProps, 'aria-label' | 'variant' | 'size'> & { icon: string; label: string; quiet?: boolean }) {
  return (
    <Button
      aria-label={label}
      className={cn('px-1.5', quiet && 'border-transparent bg-transparent', className)}
      {...props}
    >
      <Icon name={icon} />
      {children}
    </Button>
  );
}
