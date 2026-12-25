// A slider, or the browser's own color picker. React's onChange is every step of a drag; these are heard as the browser
// has them, so that what is saved is what it was left at.
import { useLayoutEffect, useRef, type ComponentProps } from 'react';

export function PickInput({
  onStep,
  onPick,
  ...props
}: Omit<ComponentProps<'input'>, 'onChange' | 'ref' | 'type'> & {
  type: 'range' | 'color';
  /** Each value it is dragged over. */
  onStep: (value: string) => void;
  /** The one it is left at. */
  onPick: (value: string) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    const step = () => onStep(input.value),
      pick = () => onPick(input.value);
    input.addEventListener('input', step);
    input.addEventListener('change', pick);
    return () => {
      input.removeEventListener('input', step);
      input.removeEventListener('change', pick);
    };
  }, [onStep, onPick]);
  return <input ref={field} data-slot="pick-input" {...props} />;
}
