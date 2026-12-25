// A menu of things to do, opened from a button: the arrow keys and the first letter of a word go along it, Escape and a
// press beside it close it, and the focus goes back to the button.
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { cn } from 'cn';
import { useRef, type ReactElement, type ReactNode } from 'react';
import { KEEP_KEYS, keepLost } from './popup-keys.ts';
import { usePopupPlace } from './use-container.ts';

export function Menu({
  open,
  onOpen,
  trigger,
  side = 'bottom',
  offset = 6,
  className,
  children,
  ...props
}: {
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Its button. */
  trigger: ReactElement;
  /** Where it opens, while there is room. */
  side?: 'top' | 'bottom';
  /** px between the two. */
  offset?: number;
  className?: string;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <BaseMenu.Root modal={false} open={open} onOpenChange={now => onOpen(now)}>
      <BaseMenu.Trigger ref={button} render={trigger} />
      <BaseMenu.Portal {...usePopupPlace(button)}>
        <BaseMenu.Positioner
          side={side}
          align="start"
          sideOffset={offset}
          collisionPadding={8}
          className="z-(--wp-z-ui)"
        >
          <BaseMenu.Popup
            ref={keepLost}
            data-slot="menu"
            {...KEEP_KEYS}
            onWheel={e => e.stopPropagation()}
            className={cn(
              'grid gap-0.75 rounded-xl border border-solid border-line bg-elev p-1.25 font-sans text-text shadow-pop outline-0',
              className
            )}
            {...props}
          >
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

/** Enter held down on the button opens the menu, and doesn't go on to press what is first in it. */
export function MenuItem({
  onPick,
  className,
  ...props
}: Omit<BaseMenu.Item.Props, 'className' | 'onClick'> & { onPick: () => void; className?: string }) {
  return (
    <BaseMenu.Item
      data-slot="menu-item"
      onClick={onPick}
      onKeyDown={e => {
        if (e.repeat && e.key === 'Enter') e.preventBaseUIHandler();
      }}
      className={cn(
        'cursor-pointer rounded-md px-2.5 py-1.75 text-sm whitespace-nowrap select-none outline-0 ' +
          'data-disabled:cursor-default data-disabled:opacity-50 data-highlighted:bg-ink/8',
        className
      )}
      {...props}
    />
  );
}
