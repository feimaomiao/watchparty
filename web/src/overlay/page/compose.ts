import { host } from '../../room/host.ts';
import { cleanNick } from '../../shared/person.ts';
import type { MsgIn } from '../../shared/protocol.gen.ts';
import type { PickGif } from '../app.ts';
import { gifAsk } from '../gifs.ts';
import type { GifAsk } from '../gifs.ts';
import { formatEpisode, parseColor, parseCommand } from '../words.ts';
import { chat, show } from './chat.ts';
import { state } from './core.ts';
import { typed } from './find.ts';
import { clearDivider, say } from './lines.ts';
import { cancelReply } from './reply.ts';
import { sendControl, stopTyping } from './wire.ts';

// What's playing, for the episode label on a sent message: the room page knows its item.
export function refreshNowPlaying(): void {
  const it = host().nowItem();
  if (it) state.nowPlaying = { season: it.ParentIndexNumber, episode: it.IndexNumber, title: it.Name || '' };
}

// /nickname and /color no longer decide anything: they ask the server, and the answer
// arrives as a `profile` frame (which also carries the server's legibility-corrected
// color, so what you see is what everyone else sees).
function applyNick(arg: string): void {
  if (!sendControl({ type: 'nick', nick: cleanNick(arg) })) say('— not connected; nickname not changed —');
}
function applyColor(arg: string): void {
  const hex = arg ? parseColor(arg) : '';
  if (hex === null) say('— unknown color —');
  else if (!sendControl({ type: 'color', color: hex })) say('— not connected; color not changed —');
}
/** One message, as the reply that's pending if one is. false: not connected. */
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
  clearDivider(); // you're back in the conversation
  return true;
}
/** A GIF is sent as it is picked: what is being typed stays. */
export function sendGif(g: PickGif): void {
  if (!sendMsg('kind' in g ? { gif: gifAsk(g) } : { text: g.name })) say('— not connected; GIF not sent —');
  show({ picker: false });
  if (state.panel) typed(state.panel).focus();
}
/** What was typed, sent or done. false: it wasn't, and stays in the box to try again. */
export function submit(written: string): boolean {
  const text = written.trim();
  if (!text) return false;
  const cmd = parseCommand(text);
  if (cmd) {
    if (cmd.cmd === 'nick') applyNick(cmd.arg);
    else if (cmd.cmd === 'color') applyColor(cmd.arg);
    // local-only, never broadcast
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
