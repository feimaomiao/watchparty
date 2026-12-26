import { useState, type RefObject } from 'react';
import { placeOf } from './container.ts';

export function usePopupPlace(anchor: RefObject<Element | null>) {
  const [place] = useState(() => placeOf(anchor));
  return place;
}
