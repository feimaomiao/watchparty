// What the chat does with each message on the room's socket.
import { neverHeard } from '../../shared/message.ts';
import { dict } from '../../shared/dict.ts';
import { displayName } from '../../shared/person.ts';
import type { ErrorOut, JoinedOut, ProfileOut, ReactOut, ServerMessage } from '../../shared/protocol.gen.ts';
import { renderBadge } from './badge.ts';
import { O, state } from './core.ts';
import { loadEmotes, setGifs, setMyGifs } from './emote-map.ts';
import { get } from './find.ts';
import { addSystemLine, clearNewbar, noteBuild, renderTyping, setPresence } from './lines.ts';
import { notice } from './notices.ts';
import { cancelReply } from './reply.ts';
import { addMessage, gifGone, notePics, renderReacts } from './rows.ts';

// The server is the only keeper of nick/color (profiles.json, per Jellyfin account): the browser
// keeps no copy, so a sign-out leaves nothing of one viewer's profile for the next.
function applyProfile(m: Pick<ProfileOut, 'nick' | 'color'>, announce: boolean): void {
  const prevNick = state.nick,
    prevColor = state.color;
  if (typeof m.nick === 'string') state.nick = m.nick;
  if (typeof m.color === 'string') state.color = m.color;
  if (!announce || !state.panel) return;
  if (state.nick !== prevNick) {
    addSystemLine(state.panel, state.nick ? "— you're now " + state.nick + ' —' : '— nickname reset —');
  }
  if (state.color !== prevColor) {
    addSystemLine(state.panel, state.color ? '— color set —' : '— color reset —');
  }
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
  if (state.authFail !== reason) addSystemLine(state.panel, '— ' + said + ' —');
  state.authFail = reason;
  state.backoff = Math.max(state.backoff, 8000);
}
function onJoined(m: JoinedOut): void {
  if (!state.panel) return; // (made before the socket is opened)
  state.authFail = null;
  renderTyping([]);
  setPresence(m.present ?? []);
  state.pics = dict();
  notePics(m); // (before the history's rows)
  applyProfile(m, false);
  state.reactionSet = m.reactionSet ?? [];
  state.rows.clear();
  state.msgRowCount = 0;
  state.lastMsgMeta = null;
  state.dividerShown = false;
  // A fresh Room's next_id() restarts at 1 (see reply_wire's docstring server-side),
  // so a chip held across a reconnect points at an id that now belongs to some other
  // message, or none at all. The chip lives in the form, not in [data-wp="msgs"], so
  // it survives this reset on its own and must be cleared alongside it.
  cancelReply();
  const box = get(state.panel, 'msgs');
  box.innerHTML = '';
  state.goneGifs = new Set(m.goneGifs);
  setGifs(m.gifs); // (before the history's rows)
  O.gifFilterIs(m.meta?.gifFilter);
  O.gifSearchIs(m.gifSearch);
  setMyGifs(m.myGifs);
  for (const old of m.history ?? []) addMessage(old, true);
  box.scrollTop = box.scrollHeight; // one layout pass for the whole backlog
  state.unread = 0;
  renderBadge();
  clearNewbar(state.panel);
  if (typeof m.emoteRev === 'number' && m.emoteRev !== state.emoteRev) loadEmotes();
  O.toCall({ type: 'joined', room: m.room, call: m.call });
  O.clearStickers();
  for (const x of m.stickers ?? []) O.addSticker({ ...x, replayed: true });
  noteBuild(m.build);
}
function onReact(m: ReactOut): void {
  const row = state.rows.get(String(m.id));
  if (!row) return;
  if (m.users?.length) row.reactions[m.emoji] = m.users;
  else delete row.reactions[m.emoji];
  renderReacts(row);
}

export function onFrame(m: ServerMessage): void {
  switch (m.type) {
    case 'error':
      return onAuthError(m.reason);
    case 'joined':
      return onJoined(m);
    case 'msg':
      return addMessage(m);
    case 'react':
      return onReact(m);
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
      return O.gifSearchIs(m.id);
    case 'room-meta':
      return O.gifFilterIs(m.meta?.gifFilter);
    case 'sticker':
      return O.addSticker(m);
    case 'unsticker':
      return O.removeSticker(m.id, true);
    case 'sticker-no':
      return O.onStickerNo(m);
    // the call's (web/src/call/session.ts)
    case 'call-state':
    case 'call-ok':
    case 'call-error':
    case 'rtc':
    case 'call-photo-req':
    case 'call-photo-part':
    case 'call-photo-end':
    case 'call-photo-no':
      return O.toCall(m);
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
