// What the server says on the room's socket. (`?? []`: a page left open while its server went back to an older build
// hears one that lacks what came later.)
import { dict } from '../../shared/dict.ts';
import { neverHeard } from '../../shared/message.ts';
import type {
  ErrorOut,
  JoinedOut,
  RoomMetaOut,
  ServerMessage,
  SubfileOut,
  SuboffsetOut
} from '../../shared/protocol.gen.ts';
import { channelsClose } from './channel.ts';
import { BASE, R } from './core.ts';
import { el } from '../dom.ts';
import { whoOf } from '../home.ts';
import { SET_KEY, seedRoomSettings } from '../kept.ts';
import { pref, setPref } from './prefs.ts';
import { qualityMenu } from './quality.ts';
import { readRoomMeta, subStyle } from '../settings.ts';
import { forgetAuth, signIn } from './signin.ts';
import { status } from './stage.ts';
import { clockStart, onClock } from './wire.ts';

/** `ws`: the socket it came on; `reconnect`: opens another. */
export function hear(m: ServerMessage, ws: WebSocket, reconnect: () => void): void {
  switch (m.type) {
    case 'joined':
      return joined(m);
    case 'timeline':
      return R.onTimeline(m);
    case 'tl-waiting':
      return R.onWaiting(m);
    case 'shows':
      return R.onShows(m.shows ?? []);
    case 'copy-pref':
      return copyPref(m.streamOnly);
    case 'copy-states':
      R.HOLDERS = m.users ?? [];
      R.holdersAt = Date.now();
      R.heardStates();
      R.renderShows();
      return;
    case 'present':
      R.present = m.users ?? [];
      R.who = whoOf(m.who, R.present);
      return R.renderInfo();
    case 'room-meta':
      return roomChanged(m);
    case 'room-deleted':
      ws.onclose = null;
      setPref(SET_KEY + R.roomId, null);
      location.href = BASE + '/?deleted=' + encodeURIComponent(m.user || '');
      return;
    case 'gif-search':
      R.gifSearch = !!m.id;
      return R.renderRoomSet();
    case 'gifs':
      return R.renderGifs(m.gifs);
    case 'my-gifs':
      return R.renderMyGifs(m.gifs);
    case 'clock':
      return onClock(m);
    case 'suboffset':
      R.suboffsets[m.item] = m.s;
      R.applyOffset();
      return offsetNote(m);
    case 'subfile':
      return subtitleFile(m);
    case 'error':
      return refused(m, ws, reconnect);
    // the overlay's: chat, stickers and the call (channel.ts)
    case 'msg':
    case 'react':
    case 'profile':
    case 'typing':
    case 'emotes':
    case 'sticker':
    case 'unsticker':
    case 'sticker-no':
    case 'gif-gone':
    case 'call-state':
    case 'call-ok':
    case 'call-error':
    case 'rtc':
    case 'call-photo-req':
    case 'call-photo-part':
    case 'call-photo-end':
    case 'call-photo-no':
      return;
    default:
      neverHeard(m);
  }
}

function joined(m: JoinedOut): void {
  const on = R.P, // (a player from before the socket went)
    file = on && R.subfiles[on.item]?.key;
  R.me = m.you;
  R.suboffsets = m.suboffsets ?? dict();
  R.subfiles = m.subfiles ?? dict();
  R.applyOffset(); // (its timing may have changed since)
  R.present = m.present ?? [];
  R.who = whoOf(m.who, R.present);
  R.myName = m.nick || m.you; // (present lists display names)
  R.roomMeta = readRoomMeta(m.meta);
  R.gifSearch = !!m.gifSearch; // (the server has it: its filter is among the room's settings)
  let took = false; // (the settings first: copies and the player read them from here on)
  try {
    const since = +pref('wp_room_sets_at', '0');
    took = seedRoomSettings(localStorage, R.roomId, R.roomMeta.created ?? 0, since, Date.now());
  } catch {}
  if (took || !R.joined) qualityMenu();
  roomTheme(); // (after the seeding: a room with a setting of its own takes nothing over)
  copyPref(m.streamOnly);
  R.renderRoomName();
  R.renderGifs(m.gifs ?? []);
  R.renderMyGifs(m.myGifs ?? []);
  R.renderSubStyle();
  clockStart(m.now);
  R.rejoined();
  R.onShows(m.shows ?? []); // before the timeline: an ended one moves a show on
  const want = new URLSearchParams(location.search).get('item');
  if (m.fresh && !want) R.fresh = true; // (a reconnect finds it there; ?item= is a new room by design: room.ts)
  R.joined = true; // (the info view waits for the timeline: no lobby flashes up first)
  R.onTimeline(m.timeline, true);
  // (and its subtitles been synced, or put back)
  if (on && R.P === on && on.subNow != null && R.subfiles[on.item]?.key !== file) R.setSub(on.subNow);
  if (want && /^[0-9a-f]{32}$/.test(want) && !m.timeline?.item) R.startItem(want, true);
}

function refused(m: ErrorOut, ws: WebSocket, reconnect: () => void): void {
  switch (m.reason) {
    case 'room-deleted': // moments ago (review R5)
      ws.onclose = null;
      location.href = BASE + '/?deleted=';
      return;
    case 'not-invited':
      ws.onclose = null;
      ws.close();
      R.shut = { name: m.name ?? '', by: m.by ?? '' };
      R.joined = R.offline = false; // (closed on purpose: nothing reconnects)
      // Somebody taken off the list was watching: out of the call and the chat too, as their buttons go (room.css)
      window.__wpCall?.leave('not-invited');
      if (window.__wpOverlay?.view().chat) window.__wpOverlay.chat();
      channelsClose();
      document.body.classList.add('wp-shut');
      el('wp-info-body').role = 'status'; // (read out)
      R.onTimeline(null, true); // (the info view says so)
      return status('');
    case 'rooms-full':
      R.notice("This server keeps as many rooms as it can: the name wasn't saved. Delete a room first.");
      return R.renderRoomSet(); // (its field: no name again)
    case 'auth':
      R.stopItem();
      R.dropFrame();
      forgetAuth();
      ws.close();
      return signIn(reconnect); // (the page is up: only the socket went)
    case 'auth-unavailable':
    case 'bad-hello':
      return; // (the server closes the socket, and the next one may do)
  }
}

function roomChanged(m: RoomMetaOut): void {
  const look = (): string => JSON.stringify(subStyle(R.roomMeta)),
    theme = (): string | undefined => JSON.stringify(R.roomMeta.theme);
  const oldName = R.roomMeta.name || '',
    oldLook = look(),
    oldTheme = theme();
  R.roomMeta = readRoomMeta(m.meta);
  roomTheme();
  if (theme() !== oldTheme) changeNote(m.user, "the room's colors", 'palette');
  R.renderRoomName();
  R.renderGifs();
  if (look() !== oldLook) {
    R.renderSubStyle();
    changeNote(m.user, 'how the subtitles look', 'subtitles');
  }
  const who = m.user === R.me ? 'You' : m.user;
  if ((R.roomMeta.name || '') !== oldName)
    R.notice(
      R.roomMeta.name
        ? who + ' named the room "' + R.roomMeta.name + '"'
        : who + " took the room's name off (it goes once empty for a while)",
      'edit'
    );
}
// The room's colors, from its meta; kept in this browser's settings for the room too, as they are drawn, so
// that a reload starts in them (room.html's first script)
function roomTheme(): void {
  const theme = R.roomMeta.theme ?? null,
    kept = R.keptColors(theme);
  R.showTheme(theme);
  if (pref('wp_room_theme', null) !== kept) setPref('wp_room_theme', kept);
}
// this user's party-copies choice for this room (Streaming only), from the server: undefined until
// joined (local-copy.js starts nothing until then)
export function copyPref(on: boolean): void {
  R.streamOnly = on === true;
  window.__wpLocalCopy?.prefChanged();
}

// the room plays a subtitle from its synced copy, or Jellyfin's again
function subtitleFile(m: SubfileOut): void {
  if (m.key && m.sub !== null && m.fmt !== null) R.subfiles[m.item] = { sub: m.sub, key: m.key, fmt: m.fmt };
  else delete R.subfiles[m.item];
  R.notice(
    (m.user === R.me ? 'You' : m.nick || m.user) +
      (m.key ? ' synced the subtitles to the sound' : ' put the subtitles back as they were'),
    'subtitles'
  );
  if (R.P?.item === m.item && R.P.subNow != null) R.setSub(R.P.subNow);
}

// One pop-up once somebody else is done trying things, not one per step: by who, or by what they change.
const NOTE_MS = 1500,
  notes = new Map<string, number>();
function noteLater(key: string, say: () => void): void {
  clearTimeout(notes.get(key));
  notes.set(key, setTimeout(say, NOTE_MS));
}
function offsetNote({ user, nick, item, s }: SuboffsetOut): void {
  if (!user || user === R.me) return;
  noteLater('offset ' + user, () => {
    if (R.suboffsets[item] === s)
      R.notice(
        (nick || user) + ' set the subtitle offset to ' + (s > 0 ? '+' : s < 0 ? '−' : '') + Math.abs(s) + ' s',
        'subtitles'
      );
  });
}
function changeNote(user: string, what: string, icon: string): void {
  if (!user || user === R.me) return;
  noteLater('change ' + what, () => R.notice(user + ' changed ' + what, icon));
}
