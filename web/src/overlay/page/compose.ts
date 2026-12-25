import { host } from '../../room/host.ts';
import { cleanNick } from '../../shared/person.ts';
import type { MsgIn } from '../../shared/protocol.gen.ts';
import type { GifAsk } from '../gifs.ts';
import { BASE, state } from './core.ts';
import { autoGrow } from './input.ts';
import { addSystemLine, clearDivider } from './lines.ts';
import { cancelReply } from './reply.ts';
import { hideAc } from './suggest.ts';
import { typed } from './find.ts';
import { sendControl, sendTyping, stopTypingTimer } from './wire.ts';
import { formatEpisode, parseColor, parseCommand } from '../words.ts';

// What's playing, for the episode label on a sent message: the room page knows its item.
export function refreshNowPlaying(): void {
  const it = host().nowItem();
  if (it) state.nowPlaying = { season: it.ParentIndexNumber, episode: it.IndexNumber, title: it.Name || '' };
}

// /nickname and /color no longer decide anything: they ask the server, and the answer
// arrives as a `profile` frame (which also carries the server's legibility-corrected
// color, so what you see is what everyone else sees).
function applyNick(p: HTMLElement, arg: string): void {
  if (!sendControl({ type: 'nick', nick: cleanNick(arg) })) {
    addSystemLine(p, '— not connected; nickname not changed —');
  }
}
function applyColor(p: HTMLElement, arg: string): void {
  const hex = arg ? parseColor(arg) : '';
  if (hex === null) {
    addSystemLine(p, '— unknown color —');
    return;
  }
  if (!sendControl({ type: 'color', color: hex })) {
    addSystemLine(p, '— not connected; color not changed —');
  }
}
/** One message, as the reply that's pending if one is. false: not connected. */
export function sendMsg(what: { text: string } | { gif: GifAsk }): boolean {
  if (state.ws?.readyState !== 1) return false;
  const m: Omit<MsgIn, 'gif'> & { gif?: GifAsk } = {
    ...what,
    type: 'msg',
    item: formatEpisode(state.nowPlaying)
  };
  if (state.replyTo) m.replyTo = state.replyTo.id;
  state.ws.send(JSON.stringify(m));
  cancelReply();
  clearDivider(); // you're back in the conversation
  return true;
}
function clearInput(p: HTMLElement): void {
  const inp = typed(p);
  inp.value = '';
  autoGrow(inp);
  hideAc(p);
}
/** /help is local-only, never broadcast. */
function showHelp(p: HTMLElement): void {
  const row = addSystemLine(
    p,
    '/nickname <name> (reset with no arg) · /color <name|#hex> (reset with no arg) · /help · '
  );
  // the viewers' guide (web/help.html); a new tab, so a party room's own tab stays in the room
  const a = document.createElement('a');
  a.href = BASE + '/help.html';
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = 'How Watch Party works';
  a.style.color = 'inherit';
  row?.firstChild?.appendChild(a);
}
export function sendCurrent(p: HTMLElement): void {
  const text = typed(p).value.trim();
  if (!text) return;
  const cmd = parseCommand(text);
  if (cmd) {
    if (cmd.cmd === 'nick') applyNick(p, cmd.arg);
    else if (cmd.cmd === 'color') applyColor(p, cmd.arg);
    else showHelp(p);
    clearInput(p);
    return;
  }
  if (sendMsg({ text })) {
    clearInput(p);
    stopTypingTimer();
    sendTyping(false);
  } else {
    addSystemLine(p, '— not connected; message not sent —'); // keep the text so the user can retry
  }
}
