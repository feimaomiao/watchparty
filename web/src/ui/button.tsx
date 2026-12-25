import { Button as BaseButton } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps } from 'react';

const button = cva(
  'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-solid whitespace-nowrap select-none ' +
    'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent/60 ' +
    'data-disabled:cursor-default data-disabled:opacity-50',
  {
    variants: {
      variant: {
        plain: 'border-line bg-raised text-text hover:border-accent/50 data-disabled:hover:border-line',
        primary: 'border-transparent bg-fill font-semibold text-on-accent',
        soft: 'border-0 bg-raised-hi text-text not-data-disabled:hover:brightness-125',
        danger: 'border-0 bg-danger text-on-danger not-data-disabled:hover:brightness-125',
        ghost: 'border-transparent bg-transparent text-text not-data-disabled:hover:bg-ink/8'
      },
      size: {
        default: 'px-2.25 py-1 text-base',
        small: 'px-2.25 py-1 text-[12.5px]',
        icon: 'size-10 rounded-full p-0'
      }
    },
    defaultVariants: { variant: 'plain', size: 'default' }
  }
);

export type ButtonProps = Omit<BaseButton.Props, 'className'> & VariantProps<typeof button> & { className?: string };

/**
 * `disabled` leaves the focus where it is (aria-disabled, and no click comes through): a button that is off while it
 * works is the one a keyboard has just pressed. Not type="submit" unless it says so. Enter held down clicks once: a
 * browser clicks at every repeat, which is also the second click of a button that asks to be sure.
 */
export function Button({ variant, size, className, onKeyDown, ...props }: ButtonProps) {
  return (
    <BaseButton
      type="button"
      data-slot="button"
      focusableWhenDisabled
      className={cn(button({ variant, size }), className)}
      onKeyDown={e => {
        if (e.repeat && e.key === 'Enter') e.preventDefault();
        onKeyDown?.(e);
      }}
      {...props}
    />
  );
}

/**
 * One whose look is a class of room.css or chat-overlay.css (wp-...): of Button it has only that Enter held down clicks once.
 * `disabled` is the browser's own, which those stylesheets go by.
 */
export function PlainButton({ onKeyDown, ...props }: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      onKeyDown={e => {
        if (e.repeat && e.key === 'Enter') e.preventDefault();
        onKeyDown?.(e);
      }}
      {...props}
    />
  );
}
