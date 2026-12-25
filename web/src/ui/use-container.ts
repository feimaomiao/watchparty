import { useState, type RefObject } from 'react';
import { placeOf } from './container.ts';

/** For the Portal of a popup of `anchor`: <Dialog.Portal {...usePopupPlace(anchor)}>. Every Portal takes one. */
export function usePopupPlace(anchor: RefObject<Element | null>) {
  const [place] = useState(() => placeOf(anchor));
  return place;
}
