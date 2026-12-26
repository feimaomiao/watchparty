import { useState, type RefObject } from 'react';
import { popupContainer } from './container.ts';

function placeOf(anchor: { readonly current: Element | null }) {
  return {
    container: {
      get current() {
        return anchor.current && popupContainer(anchor.current);
      }
    },
    ref: (portal: Element | null) => void portal?.classList.toggle('wp-dark', !!anchor.current?.closest('.wp-dark'))
  };
}
export function usePopupPlace(anchor: RefObject<Element | null>) {
  const [place] = useState(() => placeOf(anchor));
  return place;
}
