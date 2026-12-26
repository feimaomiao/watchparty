import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { cn } from 'cn';
import type { ComponentProps, ReactNode, RefObject } from 'react';
import { Button, type ButtonProps } from './button.tsx';
import { KEEP_KEYS, keepLost } from './popup-keys.ts';
import { usePopupPlace } from './use-container.ts';

// Base UI gives the focus a frame later, and looks at what has it in a microtask before that: a key pressed meanwhile
// would go to the button behind the dialog.
function arrived(popup: HTMLElement | null) {
  queueMicrotask(() => {
    if (popup && !popup.contains(popup.ownerDocument.activeElement)) popup.focus({ preventScroll: true });
  });
  return keepLost(popup);
}

export function DialogBox({
  from,
  form,
  className,
  ...props
}: Omit<ComponentProps<typeof BaseDialog.Popup>, 'ref' | 'className'> & {
  from: RefObject<HTMLElement | null>;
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
  from: RefObject<HTMLElement | null>;
  back?: () => HTMLElement | null;
  first?: () => HTMLElement | null;
  label: string;
  form?: boolean;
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

export function DialogClose(props: ButtonProps) {
  return <BaseDialog.Close render={<Button {...props} />} />;
}
