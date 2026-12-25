// ---- call.js bridge (voice/video; own lifecycle in call.js) ----
// call.js owns every RTC object; the chat socket is only its signaling pipe to the server.
// Frames that arrive before call.js has loaded wait here (bounded), then flush in order.
import type { Call } from '../call/api.ts';
import type { CallFrame } from '../call/app.ts';
import { state } from '../overlay/page/core.ts';
import { currentLayout, layoutPrefs } from '../overlay/page/prefs.ts';
import type { PageMessage } from '../shared/protocol.gen.ts';
import { onPhotoEvent } from './photos.ts';
import { renderCall } from './render.ts';
import { V } from './state.ts';
import { SELF } from './types.ts';

const queue: CallFrame[] = [];
let attached = false;
function callSend(m: PageMessage): void {
  if (state.ws?.readyState === 1) state.ws.send(JSON.stringify(m));
}
// call telemetry: the stats reports carry the layout this viewer is using (the overlay
// owns those settings; call.js only relays them)
function layoutNow(): object {
  const e = currentLayout(),
    p = layoutPrefs();
  const shown = Object.values(V.callTiles).filter(
    t => t.key !== SELF && t.el.isConnected && t.el.getClientRects().length
  );
  return {
    chat: e.chat ? e.chatMode : 'off',
    video: e.pure ? 'pure' : e.videoMode,
    self: p.self,
    view: p.view,
    camMax: p.camMax,
    tiles: shown.length
  };
}
export function callBridge(): Call | null {
  const C = window.__wpCall;
  if (!C) return null;
  if (!attached) {
    C.attach(callSend);
    attached = true;
    C.on(renderCall);
    C.onPhoto?.(onPhotoEvent);
    C.setContext?.(layoutNow);
  }
  for (let m = queue.shift(); m; m = queue.shift()) C.onFrame(m);
  return C;
}
export function toCall(m: CallFrame): void {
  const C = callBridge();
  if (C) {
    C.onFrame(m);
    return;
  }
  queue.push(m);
  if (queue.length > 16) queue.shift();
}
