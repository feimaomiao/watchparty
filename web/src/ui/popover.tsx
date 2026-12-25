// A panel of controls over a button. It takes the focus and its keys, not the page: what is beside it still works, and
// a click there, or the focus going there, closes it, as Escape does. The focus is then back on the button.
import { Popover as BasePopover } from '@base-ui/react/popover';
import { cn } from 'cn';
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { KEEP_KEYS, keepLost } from './popup-keys.ts';
import { usePopupPlace } from './use-container.ts';

export function Popover({
  open,
  onOpen,
  button,
  id,
  label,
  dark,
  className,
  children
}: {
  open: boolean;
  onOpen: (now: boolean) => void;
  /** What opens and closes it: one Button. */
  button: ReactElement;
  id?: string;
  label: string;
  /** The button is over the picture now (.wp-dark), and it may not have been as the page began. */
  dark?: boolean;
  className?: string;
  /** Always on the page, as the panel is: only not seen. */
  children: ReactNode;
}) {
  const from = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    return open ? keepLost(panel.current) : undefined;
  }, [open]);
  return (
    <BasePopover.Root open={open} onOpenChange={now => onOpen(now)}>
      <BasePopover.Trigger ref={from} render={button} />
      <BasePopover.Portal keepMounted {...usePopupPlace(from)}>
        <BasePopover.Positioner
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className={cn('z-(--wp-z-ui)', dark && 'wp-dark')}
        >
          <BasePopover.Popup
            ref={panel}
            id={id}
            data-slot="popover"
            aria-label={label}
            hidden={!open}
            initialFocus={panel}
            {...KEEP_KEYS}
            className={cn(
              'max-h-[calc(100vh-130px)] overflow-y-auto rounded-xl border border-solid border-line bg-elev p-2.5 text-text ' +
                'shadow-pop outline-0',
              className
            )}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
