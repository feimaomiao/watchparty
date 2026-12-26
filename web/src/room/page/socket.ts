import { parseJson } from '../../shared/json.ts';
import { isServerMessage } from '../../shared/message.ts';
import { channelsClose, channelsHear, channelsStart } from './channel.ts';
import { BASE, R } from './core.ts';
import { hear } from './heard.ts';
import { LIVE_CONNECT_CHECKS, LIVE_MS, backNote, liveCheck, lostNote, playNote } from '../socket-health.ts';
import type { Lost } from '../socket-health.ts';
import { status } from './stage.ts';
import { clockPing, sNow, send, wire } from './wire.ts';

const RETRY_MAX_MS = 15000;
let backoff = 1000;
let sock = { openAt: 0, heardAt: 0 },
  lost: Lost | null = null;
const live = { asked: 0, heard: false, connecting: 0 };

export function connect(): void {
  if (wire.ws) return;
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + BASE + '/ws',
    ws = new WebSocket(url),
    mine = { openAt: 0, heardAt: 0 };
  wire.ws = ws;
  sock = mine;
  live.asked = 0;
  live.heard = false;
  live.connecting = 0;
  if (lost) lost.tries++;
  ws.onopen = () => {
    const me = R.A;
    if (!me) return ws.close();
    backoff = 1000;
    mine.openAt = Date.now();
    send({
      type: 'hello',
      groupId: 'room:' + R.roomId,
      user: me.name || 'guest',
      token: me.token,
      player: !R.failed,
      back: lost ? backNote(lost, Date.now()) : undefined,
      play: playNote(R.P, sNow())
    });
  };
  ws.onmessage = (e: MessageEvent<unknown>) => {
    live.heard = true;
    mine.heardAt = Date.now();
    const m = parseJson(e.data);
    if (typeof e.data !== 'string' || typeof m !== 'object' || m === null) return;
    const ours = isServerMessage(m) ? m : null;
    if (ours?.type === 'joined') {
      lost = null;
      channelsStart(e.data);
    } else channelsHear(e.data);
    if (ours) hear(ours, ws, connect);
  };
  ws.onclose = e => gone(e, false);
}

function gone(e: CloseEvent | null, gaveUp: boolean): void {
  lost ??= lostNote(sock, e, gaveUp, Date.now(), navigator.onLine, document.hidden);
  wire.ws = null;
  channelsClose();
  R.offline = !!R.A;
  status(R.A ? 'Reconnecting…' : '');
  backoff = Math.min(backoff * 2, RETRY_MAX_MS);
  setTimeout(() => {
    if (R.A) connect();
  }, backoff);
}

// Over a dead connection the close handshake never ends.
function liveTick(): void {
  const ws = wire.ws;
  if (!ws || !R.A) return;
  let dead = false;
  if (ws.readyState === 0) dead = ++live.connecting >= LIVE_CONNECT_CHECKS;
  else if (ws.readyState === 1) {
    const act = liveCheck(live, live.heard);
    live.heard = false;
    if (act === 'ask' && !send({ type: 'clock', c: 0 })) live.asked = 0;
    dead = act === 'dead';
  }
  if (!dead) return;
  ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
  try {
    ws.close();
  } catch {}
  backoff = 250;
  gone(null, true);
}

function reconnectNow(): void {
  if (!R.A || wire.ws?.readyState === 1) return;
  backoff = 500;
  if (wire.ws) {
    try {
      wire.ws.close();
    } catch {}
  } else connect();
}

export function watchSocket(): void {
  window.addEventListener('online', reconnectNow);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && wire.ws?.readyState !== 0) reconnectNow();
  });
}
export function keepAlive(): void {
  setInterval(() => {
    if (wire.ws?.readyState === 1) clockPing();
  }, 30000);
  setInterval(liveTick, LIVE_MS);
}
