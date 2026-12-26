import { host } from '../../room/host.ts';
import { cleanNick } from '../../shared/person.ts';
import type { MsgIn } from '../../shared/protocol.gen.ts';
import type { PickGif } from '../app.ts';
import { gifAsk } from '../gifs.ts';
import type { GifAsk } from '../gifs.ts';
import { formatEpisode, parseColor, parseCommand } from '../words.ts';
import { chat, show } from './chat.ts';
import { state } from './core.ts';
import { focusBox } from './input.ts';
import { clearDivider, say } from './lines.ts';
import { cancelReply } from './reply.ts';
import { sendControl, stopTyping } from './wire.ts';

export function refreshNowPlaying(): void {
  const it = host().nowItem();
  if (it) state.nowPlaying = { season: it.ParentIndexNumber, episode: it.IndexNumber, title: it.Name || '' };
}

function applyNick(arg: string): void {
  if (!sendControl({ type: 'nick', nick: cleanNick(arg) })) say('— not connected; nickname not changed —');
}
function applyColor(arg: string): void {
  const hex = arg ? parseColor(arg) : '';
  if (hex === null) say('— unknown color —');
  else if (!sendControl({ type: 'color', color: hex })) say('— not connected; color not changed —');
}
export function sendMsg(what: { text: string } | { gif: GifAsk }): boolean {
  if (state.ws?.readyState !== 1) return false;
  const m: Omit<MsgIn, 'gif'> & { gif?: GifAsk } = {
    ...what,
    type: 'msg',
    item: formatEpisode(state.nowPlaying)
  };
  const { reply } = chat.get();
  if (reply) m.replyTo = reply.id;
  state.ws.send(JSON.stringify(m));
  cancelReply();
  clearDivider();
  return true;
}
export function sendGif(g: PickGif): void {
  if (!sendMsg('kind' in g ? { gif: gifAsk(g) } : { text: g.name })) say('— not connected; GIF not sent —');
  show({ picker: false });
  focusBox();
}
export function submit(written: string): boolean {
  const text = written.trim();
  if (!text) return false;
  const cmd = parseCommand(text);
  if (cmd) {
    if (cmd.cmd === 'nick') applyNick(cmd.arg);
    else if (cmd.cmd === 'color') applyColor(cmd.arg);
    else say('/nickname <name> (reset with no arg) · /color <name|#hex> (reset with no arg) · /help · ', 'help');
    return true;
  }
  if (sendMsg({ text })) {
    stopTyping();
    return true;
  }
  say('— not connected; message not sent —');
  return false;
}
