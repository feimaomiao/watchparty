import type { MsgAction } from '../app.ts';
import { R } from './core.ts';
import { say } from '../shown.ts';
import { targetPos } from '../timeline.ts';
import { sNow, send } from './wire.ts';

export function msg(text: string, action?: MsgAction): void {
  say(R.shown.stage, { said: text ? { text, action: action ?? null } : null });
}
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
export function playerBack(): void {
  R.failed = false;
  msg('');
  send({ type: 'tl-player', on: true });
}
export function status(text: string): void {
  say(R.shown.stage, { status: text });
}
