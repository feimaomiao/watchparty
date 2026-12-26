import { dict } from '../../shared/dict.ts';
import { neverHeard } from '../../shared/message.ts';
import type {
  CopyStatesOut,
  ErrorOut,
  JoinedOut,
  PresentOut,
  RoomMetaOut,
  ServerMessage,
  ShowsOut,
  SubfileOut,
  SuboffsetOut
} from '../../shared/protocol.gen.ts';
import { channelsClose } from './channel.ts';
import { R } from './core.ts';
import { whoOf } from '../home.ts';
import { SET_KEY, seedRoomSettings } from '../kept.ts';
import { pref, setPref } from './prefs.ts';
import { qualityMenu } from './quality.ts';
import { readRoomMeta, subStyle } from '../settings.ts';
import { forgetAuth, signIn } from './signin.ts';
import { status } from './stage.ts';
import { clockStart, onClock } from './wire.ts';

type FromOlderServer<M, Later extends keyof M> = Omit<M, Later> & Partial<Pick<M, Later>>;
type Joined = FromOlderServer<JoinedOut, 'suboffsets' | 'subfiles' | 'present' | 'who' | 'shows' | 'gifs' | 'myGifs'>;
type Heard =
  | Exclude<ServerMessage, JoinedOut | ShowsOut | PresentOut | CopyStatesOut>
  | Joined
  | FromOlderServer<ShowsOut, 'shows'>
  | FromOlderServer<PresentOut, 'users' | 'who'>
  | FromOlderServer<CopyStatesOut, 'users'>;

export function hear(m: Heard, ws: WebSocket, reconnect: () => void): void {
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
      location.href = R.BASE + '/?deleted=' + encodeURIComponent(m.user || '');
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

function joined(m: Joined): void {
  const on = R.P,
    file = on && R.subfiles[on.item]?.key;
  R.me = m.you;
  R.suboffsets = m.suboffsets ?? dict();
  R.subfiles = m.subfiles ?? dict();
  R.applyOffset();
  R.present = m.present ?? [];
  R.who = whoOf(m.who, R.present);
  R.myName = m.nick || m.you;
  R.roomMeta = readRoomMeta(m.meta);
  R.gifSearch = !!m.gifSearch;
  let took = false;
  try {
    const since = +pref('wp_room_sets_at', '0');
    took = seedRoomSettings(localStorage, R.roomId, R.roomMeta.created ?? 0, since, Date.now());
  } catch {}
  if (took || !R.joined) qualityMenu();
  roomTheme();
  copyPref(m.streamOnly);
  R.renderRoomName();
  R.renderGifs(m.gifs ?? []);
  R.renderMyGifs(m.myGifs ?? []);
  R.renderSubStyle();
  clockStart(m.now);
  R.rejoined();
  R.onShows(m.shows ?? []);
  const want = new URLSearchParams(location.search).get('item');
  if (m.fresh && !want) R.fresh = true;
  R.joined = true;
  R.onTimeline(m.timeline, true);
  if (on && R.P === on && on.subNow != null && R.subfiles[on.item]?.key !== file) R.setSub(on.subNow);
  if (want && /^[0-9a-f]{32}$/.test(want) && !m.timeline?.item) R.startItem(want, true);
}

function shutOut({ name = '', by = '' }: ErrorOut, ws: WebSocket): void {
  ws.onclose = null;
  ws.close();
  window.__wpCall?.leave('not-invited');
  if (window.__wpOverlay?.view().chat) window.__wpOverlay.chat();
  channelsClose();
  R.shut = { name, by };
  R.joined = R.offline = false;
  R.onTimeline(null, true);
  status('');
}
function refused(m: ErrorOut, ws: WebSocket, reconnect: () => void): void {
  switch (m.reason) {
    case 'room-deleted':
      ws.onclose = null;
      location.href = R.BASE + '/?deleted=';
      return;
    case 'not-invited':
      return shutOut(m, ws);
    case 'rooms-full':
      R.notice("This server keeps as many rooms as it can: the name wasn't saved. Delete a room first.");
      return R.renderRoomSet();
    case 'auth':
      R.stopItem();
      R.dropFrame();
      forgetAuth();
      ws.close();
      return signIn(reconnect);
    case 'auth-unavailable':
    case 'bad-hello':
      return;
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
function roomTheme(): void {
  const theme = R.roomMeta.theme ?? null,
    kept = R.keptColors(theme);
  R.showTheme(theme);
  if (pref('wp_room_theme', null) !== kept) setPref('wp_room_theme', kept);
}
export function copyPref(on: boolean): void {
  R.streamOnly = on === true;
  window.__wpLocalCopy?.prefChanged();
}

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
