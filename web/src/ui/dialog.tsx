// A dialog over the page: the focus stays in it, Escape and a click beside it close it, and the focus goes back to what
// it was opened from.
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { cn } from 'cn';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { Button, type ButtonProps } from './button.tsx';
import { usePopupContainer } from './use-container.ts';

/**
 * The page has keys of its own (the room's player: Space, k, Escape to leave), and one pressed in here is none of them.
 * Escape too: Base UI hears it on the same element and closes the dialog, and lets a second one through as that goes.
 */
const keep = (e: KeyboardEvent) => e.stopPropagation();

export function Dialog({
  open,
  onClose,
  from,
  first,
  label,
  className,
  children
}: {
  open: boolean;
  onClose: () => void;
  /** What it is opened from: it lies where that shows, and the focus goes back there. */
  from: RefObject<HTMLElement | null>;
  /** What has the focus first, when it isn't the first thing in it. */
  first?: () => HTMLElement | null;
  label: string;
  /** Where it is and how it comes: data-starting-style: and data-ending-style: are how it looks before and after. */
  className?: string;
  children: ReactNode;
}) {
  const container = usePopupContainer(from);
  return (
    <BaseDialog.Root open={open} onOpenChange={now => now || onClose()}>
      <BaseDialog.Portal container={container}>
        <BaseDialog.Backdrop
          data-slot="dialog-backdrop"
          className="fixed inset-0 z-(--wp-z-pop) bg-scrim"
          onMouseDown={e => e.preventDefault()} // (a right click would take the focus out, and the keys go with it)
        />
        <BaseDialog.Popup
          data-slot="dialog"
          aria-label={label}
          initialFocus={first}
          finalFocus={from}
          onKeyDown={keep}
          onKeyPress={keep}
          onKeyUp={keep}
          className={cn('fixed z-(--wp-z-pop) overflow-y-auto bg-page text-text shadow-pop outline-0', className)}
        >
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** The button that closes the dialog it is in. Every dialog has one: a screen reader on a touch screen has no Escape. */
export function DialogClose(props: ButtonProps) {
  return <BaseDialog.Close render={<Button {...props} />} />;
}
