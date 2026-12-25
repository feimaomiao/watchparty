import { host } from '../../room/host.ts';
import { readServerMessage } from '../../shared/message.ts';
import { accessToken, state } from './core.ts';
import { connStatus, onFrame } from './heard.ts';
import { renderTyping, setStatus } from './lines.ts';
import { stopTypingTimer } from './wire.ts';

export function connect(): void {
  if (state.ws) return;
  setStatus(connStatus('connecting…'), false);
  // a channel on the room page's own socket: one socket per tab
  const ws = host().socket();
  state.ws = ws;
  ws.onopen = function () {
    if (!state.authFail) state.backoff = 1000;
    ws.send(
      JSON.stringify({
        type: 'hello',
        groupId: state.groupId,
        user: state.user || 'guest',
        token: accessToken()
      })
    );
  };
  ws.onmessage = function (e) {
    const m = readServerMessage(e.data);
    if (m) onFrame(m);
  };
  ws.onclose = function () {
    state.ws = null;
    setStatus(connStatus('reconnecting…'), false);
    state.typingActive = false;
    stopTypingTimer();
    renderTyping([]);
    // (invite-only, or deleted: retrying won't change it -- and a retry would re-make a deleted room)
    if (state.authFail === 'not-invited' || state.authFail === 'room-deleted') return;
    state.backoff = Math.min(state.backoff * 2, 15000);
    setTimeout(connect, state.backoff);
  };
  ws.onerror = function () {
    try {
      ws.close();
    } catch {}
  };
}
