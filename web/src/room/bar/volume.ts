// The mouse wheel over the volume slider: 5% a step (Shift: 1%), like the arrow keys.
import { wheelSteps } from '../../shared/wheel.ts';
import { R } from '../page/core.ts';

/** For the ref of the slider's box: React's own onWheel can't keep the page from scrolling. */
export function hearWheel(box: HTMLElement | null) {
  if (!box) return;
  let turned = 0;
  const turn = (e: WheelEvent) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const { steps, acc } = wheelSteps(turned, e.deltaY || e.deltaX, e.deltaMode);
    turned = acc;
    if (steps) R.setVolume((R.shown.bar.get().volume + steps * (e.shiftKey ? 1 : 5)) / 100);
  };
  box.addEventListener('wheel', turn, { passive: false });
  return () => box.removeEventListener('wheel', turn);
}
