// The page, for the overlay, the party copies and the telemetry (window.__wpHost: host.ts says what each part is).
import { roomSetting } from '../../shared/room-settings.ts';
import { roomApp } from '../app.ts';
import { openChannel } from './channel.ts';
import { R } from './core.ts';
import { el } from '../dom.ts';
import { copyPref } from './heard.ts';
import type { Host } from '../host.ts';
import { deviceId, item } from './jellyfin.ts';
import { LEVELS } from '../link.ts';
import { median } from '../numbers.ts';
import { cleanBps, piecesHere } from '../play-row.ts';
import { linkSample, pref, setPref } from './prefs.ts';
import { duckSetting } from '../settings.ts';
import { hostPauses } from '../timeline.ts';
import { playerFailed } from './stage.ts';
import { send } from './wire.ts';

const PIPE_S = 120; // how far back the pipe's samples count
let lastPipe: number | null = null;
// the stream's pipe (median of the clean samples of the last PIPE_S; the last such value while
// none come in) and its content rate, bps, for local-copy.js's downloads alongside it
export const stream: ReturnType<Host['stream']> = {
  pipeBps() {
    const tp = R.P?.abr?.tp;
    lastPipe = (tp && median(cleanBps(tp, Date.now() / 1000 - PIPE_S))) || lastPipe;
    return lastPipe;
  },
  contentBps() {
    let bytes = 0,
      secs = 0;
    for (const f of R.P?.abr?.frags.slice(-10) ?? []) {
      bytes += f.bytes;
      secs += f.dur;
    }
    return secs > 0 ? (bytes * 8) / secs : null;
  }
};

/** `config`: the server's /config.json, the one boot read, a promise. */
export const pageHost = (config: Promise<unknown>): Host => ({
  config: () => config,
  group: () => 'room:' + R.roomId,
  user: () => R.A?.name,
  userId: () => R.A?.user,
  token: () => R.A?.token,
  pause() {
    if (hostPauses(R.TL)) send({ type: 'tl-cmd', op: 'pause' });
  },
  deviceId,
  jellyfinUrl: path => R.JF + '/' + path.replace(/^\//, ''), // (a stream's, from Jellyfin, starts with one)
  item,
  nowItem() {
    if (!R.P?.info) return null;
    const { Name, SeriesName, ParentIndexNumber, IndexNumber } = R.P.info;
    return { Id: R.P.item, Name, SeriesName, ParentIndexNumber, IndexNumber };
  },
  source(v) {
    if (!v || R.P?.v !== v || !R.P.roll) return null;
    const end = R.itemEnd();
    return { kind: 'pieces', hereS: piecesHere(R.P.roll.info(), v.currentTime, end), end };
  },
  stream: () => stream,
  roomSetting,
  pref,
  setPref,
  streamOnly: () => R.streamOnly,
  setStreamOnly(on) {
    copyPref(on);
    send({ type: 'copy-pref', streamOnly: on });
  },
  // the overlay's own parts of Settings (Chat, Call, Devices) go in the slot. The page fires 'wp-settings' on
  // window ({open}) as it opens and closes them.
  settingsSlot: () => R.settingsSlot(),
  openSettings: part => R.openSettings(part),
  settingsChanged: () => R.settingsChanged(),
  gifForm: (box, mine, done) => R.gifForm(box, mine, done),
  // where the call's cameras go while the room info view is up (its right half), else null; the
  // page fires 'wp-callslot' on window when that changes (overlay-call.js stages the call there)
  callSlot: () => R.infoSlot(),
  // the info view is up ('wp-infoview' on window when that changes): no movie, so the overlay's dock
  // stays; and where stickers land while there's no <video> (the stage)
  infoUp: () => R.infoShown(),
  picture: () => (R.infoShown() ? el('wp-stage') : null),
  // the call lowers the movie while someone talks (call.js, reading these at call time): is that
  // on in this room, and this far down now, 0..1 (how much that is stays here)
  duckOn: () => duckSetting(R.roomMeta).on,
  duck: depth => R.duckTo(depth),
  socket: openChannel,
  link: () => roomApp().link(),
  linkSample,
  levels: () => LEVELS.slice()
});

/** What the tests ask of the room (window.__wpRoom). */
export const roomDebug = {
  tl: () => R.TL,
  shows: () => R.SHOWS,
  player() {
    const p = R.P;
    if (!p) return null;
    return {
      item: p.item,
      kind: p.kind,
      method: p.method,
      h264: p.h264,
      meta: p.meta,
      sub: p.subNow,
      ass: !!p.octo,
      pgs: !!p.pgs,
      cues: p.cues ? p.cues.length : null,
      t: p.v?.currentTime,
      rs: p.v?.readyState,
      end: R.itemEnd(),
      roll: p.roll ? p.roll.info() : null
    };
  },
  sent: () => ({
    ready: R.sentReadyRev,
    ended: R.sentEndedRev,
    next: R.sentNextRev,
    waitOn: R.waitOn,
    failed: R.failed
  }),
  fail: (why?: string) => playerFailed(why || 'Test failure.')
};
