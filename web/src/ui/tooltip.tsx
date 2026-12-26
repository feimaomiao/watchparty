import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { cn } from 'cn';
import { useRef, type ReactElement } from 'react';
import { usePopupPlace } from './use-container.ts';

export function Tooltip({
  text,
  names,
  side = 'bottom',
  className,
  children
}: {
  text: string;
  names?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  children: ReactElement;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger
        ref={trigger}
        render={children}
        {...(names ? { 'aria-label': text } : { 'aria-description': text })}
      />
      <BaseTooltip.Portal {...usePopupPlace(trigger)}>
        <BaseTooltip.Positioner side={side} sideOffset={6} collisionPadding={8} className="z-(--wp-z-ui)">
          <BaseTooltip.Popup
            data-slot="tooltip"
            className={cn('max-w-72 rounded-md bg-elev-2 px-2.5 py-1.5 text-xs text-text shadow-pop', className)}
          >
            {text}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
