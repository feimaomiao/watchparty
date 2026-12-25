// What the chat does with each message on the room's socket.
import { toCall } from '../../callview/bridge.ts';
import { dict } from '../../shared/dict.ts';
import { neverHeard } from '../../shared/message.ts';
import { displayName } from '../../shared/person.ts';
import type { ErrorOut, JoinedOut, ProfileOut, ServerMessage } from '../../shared/protocol.gen.ts';
import { addSticker, clearStickers, removeSticker } from '../../stickers/board.ts';
import { onStickerNo } from '../../stickers/drop.ts';
import { renderBadge } from './badge.ts';
import { show, together } from './chat.ts';
import { state } from './core.ts';
import { gifGone } from './draw.ts';
import { loadEmotes, setGifs, setMyGifs } from './emote-map.ts';
import { toEnd } from './follow.ts';
import { gifSearch } from './gif-search.ts';
import { noteBuild, renderTyping, say, setPresence } from './lines.ts';
import { notice } from './notices.ts';
import { cancelReply } from './reply.ts';
import { addMessage, notePics, setReaction, showHistory } from './rows.ts';

// The server is the only keeper of nick/color (profiles.json, per Jellyfin account): the browser
// keeps no copy, so a sign-out leaves nothing of one viewer's profile for the next.
function applyProfile(m: Pick<ProfileOut, 'nick' | 'color'>, announce: boolean): void {
  const prevNick = state.nick,
    prevColor = state.color;
  if (typeof m.nick === 'string') state.nick = m.nick;
  if (typeof m.color === 'string') state.color = m.color;
  if (!announce) return;
  if (state.nick !== prevNick) say(state.nick ? "— you're now " + state.nick + ' —' : '— nickname reset —');
  if (state.color !== prevColor) say(state.color ? '— color set —' : '— color reset —');
}
/** The server's refusal of a hello: it couldn't confirm who this is. (The room's page says the other reasons.) */
const AUTH_TEXT: ReadonlyMap<ErrorOut['reason'], string> = new Map([
  ['not-invited', 'This room is invite-only.'],
  ['room-deleted', 'This room was deleted.'],
  ['auth', "Couldn't confirm your Jellyfin sign-in. Reload the page (sign in again if it keeps happening)."],
  ['auth-unavailable', "Can't reach Jellyfin to confirm your sign-in. Retrying…"]
]);
export function connStatus(otherwise: string): string {
  return state.authFail === 'auth' ? 'not signed in' : state.authFail ? 'waiting for Jellyfin…' : otherwise;
}
function onAuthError(reason: ErrorOut['reason']): void {
  const said = AUTH_TEXT.get(reason);
  if (!said) return;
  // said once per episode, not per retry; the socket closes and retries with backoff
  if (state.authFail !== reason) say('— ' + said + ' —');
  state.authFail = reason;
  state.backoff = Math.max(state.backoff, 8000);
}
function onJoined(m: JoinedOut): void {
  state.authFail = null;
  show({ rows: [], fresh: 0 });
  renderTyping([]);
  setPresence(m.present ?? []);
  state.pics = dict();
  notePics(m); // (before the history's rows)
  applyProfile(m, false);
  state.reactionSet = m.reactionSet ?? [];
  // A fresh Room's next_id() restarts at 1 (see reply_wire's docstring server-side),
  // so a chip held across a reconnect points at an id that now belongs to some other
  // message, or none at all.
  cancelReply();
  state.goneGifs = new Set(m.goneGifs);
  setGifs(m.gifs); // (before the history's rows)
  gifSearch.filterIs(m.meta?.gifFilter);
  gifSearch.keyIs(m.gifSearch);
  setMyGifs(m.myGifs);
  showHistory(m.history ?? []);
  toEnd();
  state.unread = 0;
  renderBadge();
  if (typeof m.emoteRev === 'number' && m.emoteRev !== state.emoteRev) loadEmotes();
  toCall({ type: 'joined', room: m.room, call: m.call });
  clearStickers();
  for (const x of m.stickers ?? []) addSticker({ ...x, replayed: true });
  noteBuild(m.build);
}
/** All that a frame changes in the chat is drawn once, or twice with a pop-up in it (which draws at once). */
export const onFrame = (m: ServerMessage): void => together(() => heard(m));

function heard(m: ServerMessage): void {
  switch (m.type) {
    case 'error':
      return onAuthError(m.reason);
    case 'joined':
      return onJoined(m);
    case 'msg':
      return addMessage(m);
    case 'react':
      return setReaction(String(m.id), m.emoji, m.users ?? []);
    case 'present':
      setPresence(m.users ?? []);
      return notePics(m);
    case 'typing':
      return renderTyping(m.users ?? []);
    case 'profile':
      return applyProfile(m, true);
    case 'room-deleted':
      state.authFail = 'room-deleted';
      return;
    // emotes, GIFs and stickers
    case 'emotes':
      if (m.rev !== state.emoteRev) loadEmotes();
      return;
    case 'gifs': {
      setGifs(m.gifs);
      const who = m.user === state.user ? 'You' : displayName(m.nick, m.user);
      notice(who + (m.op === 'remove' ? ' removed the GIF ' : ' added the GIF ') + m.name, null, 'gif');
      return;
    }
    case 'my-gifs':
      return setMyGifs(m.gifs);
    case 'gif-gone':
      return gifGone(m.id);
    case 'gif-search':
      return gifSearch.keyIs(m.id);
    case 'room-meta':
      return gifSearch.filterIs(m.meta?.gifFilter);
    case 'sticker':
      return addSticker(m);
    case 'unsticker':
      return removeSticker(m.id, true);
    case 'sticker-no':
      return onStickerNo(m);
    // the call's (web/src/call/session.ts)
    case 'call-state':
    case 'call-ok':
    case 'call-error':
    case 'rtc':
    case 'call-photo-req':
    case 'call-photo-part':
    case 'call-photo-end':
    case 'call-photo-no':
      return toCall(m);
    // the room's page's own (web/src/room/page/heard.ts)
    case 'suboffset':
    case 'subfile':
    case 'clock':
    case 'shows':
    case 'copy-pref':
    case 'copy-states':
    case 'timeline':
    case 'tl-waiting':
      return;
    default:
      return neverHeard(m);
  }
}
