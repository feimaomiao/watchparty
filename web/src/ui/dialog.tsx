// A dialog over the page: the focus stays in it, Escape and a click beside it close it, and the focus goes back to what
// it was opened from.
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { cn } from 'cn';
import type { ComponentProps, ReactNode, RefObject } from 'react';
import { Button, type ButtonProps } from './button.tsx';
import { KEEP_KEYS, keepLost } from './popup-keys.ts';
import { usePopupPlace } from './use-container.ts';

/**
 * As soon as the dialog is drawn. Base UI gives the focus to the first thing in it a frame later: a key pressed before that
 * would go to the button behind it, and Escape close the Settings that one is in. In a microtask, as Base UI looks at what
 * has the focus before that, and gives it to nothing in a dialog that has it.
 */
function arrived(popup: HTMLElement | null) {
  queueMicrotask(() => {
    if (popup && !popup.contains(popup.ownerDocument.activeElement)) popup.focus({ preventScroll: true });
  });
  return keepLost(popup);
}

/** What a dialog is on the page, inside its Root: the shade, and the box over it. */
export function DialogBox({
  from,
  form,
  className,
  ...props
}: Omit<ComponentProps<typeof BaseDialog.Popup>, 'ref' | 'className'> & {
  /** It lies where this shows. */
  from: RefObject<HTMLElement | null>;
  /** It has fields to fill in. */
  form?: boolean | undefined;
  className?: string;
}) {
  return (
    <BaseDialog.Portal {...usePopupPlace(from)}>
      <BaseDialog.Backdrop
        data-slot="dialog-backdrop"
        className={cn('fixed inset-0 z-(--wp-z-ui)', form ? 'bg-scrim-form' : 'bg-scrim')}
        onMouseDown={e => e.preventDefault()} // (a right click would take the focus out, and the keys go with it)
      />
      <BaseDialog.Popup
        ref={arrived}
        data-slot="dialog"
        {...KEEP_KEYS}
        className={cn('fixed z-(--wp-z-ui) overflow-y-auto bg-page text-text shadow-pop outline-0', className)}
        {...props}
      />
    </BaseDialog.Portal>
  );
}

export function Dialog({
  id,
  open,
  onClose,
  from,
  back,
  first,
  label,
  form,
  className,
  children
}: {
  id?: string;
  open: boolean;
  onClose: () => void;
  /** What it is opened from: it lies where that shows, and the focus goes back there. */
  from: RefObject<HTMLElement | null>;
  /** Asked as it closes: what gets the focus, when that may not be `from`. Null leaves the focus alone. */
  back?: () => HTMLElement | null;
  /** What has the focus first, when it isn't the first thing in it. */
  first?: () => HTMLElement | null;
  label: string;
  /** It is filled in: a click beside it doesn't lose that. */
  form?: boolean;
  /** Where it is and how it comes: data-starting-style: and data-ending-style: are how it looks before and after. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Root
      open={open}
      disablePointerDismissal={form}
      onOpenChange={now => {
        if (!now) onClose();
      }}
    >
      <DialogBox
        from={from}
        form={form}
        id={id}
        aria-label={label}
        initialFocus={first}
        finalFocus={back ? () => back() ?? false : from}
        className={className}
      >
        {children}
      </DialogBox>
    </BaseDialog.Root>
  );
}

/** The button that closes the dialog it is in. Every dialog has one: a screen reader on a touch screen has no Escape. */
export function DialogClose(props: ButtonProps) {
  return <BaseDialog.Close render={<Button {...props} />} />;
}
