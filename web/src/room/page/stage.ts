// What the page has to say, over the picture and in the status line.
import type { MsgAction } from '../app.ts';
import { R } from './core.ts';
import { say } from '../shown.ts';
import { targetPos } from '../timeline.ts';
import { sNow, send } from './wire.ts';

// '' takes it away. `action` is the panel's button.
export function msg(text: string, action?: MsgAction): void {
  say(R.shown.stage, { said: text ? { text, action: action ?? null } : null });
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
  say(R.shown.stage, { status: text });
}
