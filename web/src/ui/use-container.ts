import { useState, type RefObject } from 'react';
import { containerOf } from './container.ts';

/** The `container` for the Portal of a popup of `anchor`: every Portal takes one. */
export function usePopupContainer(anchor: RefObject<Element | null>) {
  const [container] = useState(() => containerOf(anchor));
  return container;
}
