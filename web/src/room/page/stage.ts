// What the page has to say: the panel on the stage, and the status line.
import type { MsgAction } from '../app.ts';
import { R } from './core.ts';
import { el } from '../dom.ts';
import { targetPos } from '../timeline.ts';
import { sNow, send } from './wire.ts';

// `action` is the panel's button.
export function msg(text: string, action?: MsgAction): void {
  const box = el('wp-msg');
  box.innerHTML = '';
  if (!text) return;
  const p = document.createElement('div');
  p.className = 'wp-msgbox';
  p.appendChild(document.createTextNode(text));
  if (action) {
    p.appendChild(document.createElement('br'));
    p.appendChild(button(action));
  }
  box.appendChild(p);
}
function button(action: MsgAction): HTMLElement {
  if ('href' in action) {
    const a = document.createElement('a');
    a.className = 'wp-primary';
    a.textContent = action.label;
    a.href = action.href;
    return a;
  }
  const b = document.createElement('button');
  b.className = 'wp-primary';
  b.textContent = action.label;
  b.type = 'button';
  b.addEventListener('click', action.fn);
  return b;
}
// This player can't play the item: it stops counting for the room's start gate (tl-player off),
// so the others aren't held, and offers Retry (which counts it again).
export function playerFailed(text: string): void {
  R.failed = true;
  send({ type: 'tl-player', on: false });
  msg(text + ' The others carry on without you.', {
    label: 'Retry',
    fn: () => {
      playerBack();
      if (R.TL?.item)
        R.loadItem(R.TL.item, { audio: R.TL.audio, sub: R.TL.sub, start: targetPos(R.TL, sNow()), trigger: 'retry' });
    }
  });
}
/** It tries again: it counts once more. */
export function playerBack(): void {
  R.failed = false;
  msg('');
  send({ type: 'tl-player', on: true });
}
export function status(text: string): void {
  const line = el('wp-status');
  if (line.textContent !== (text || '')) line.textContent = text || ''; // (a wait's seconds: twice a second)
}
