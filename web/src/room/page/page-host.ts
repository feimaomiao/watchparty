import { roomSetting } from '../../shared/room-settings.ts';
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

const PIPE_S = 120;
let lastPipe: number | null = null;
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
  jellyfinUrl: path => R.JF + '/' + path.replace(/^\//, ''),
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
  settingsSlot: () => R.settingsSlot(),
  openSettings: part => R.openSettings(part),
  settingsChanged: () => R.settingsChanged(),
  gifForm: (box, mine, done) => R.gifForm(box, mine, done),
  callSlot: () => R.infoSlot(),
  infoUp: () => R.infoShown(),
  picture: () => (R.infoShown() ? el('wp-stage') : null),
  duckOn: () => duckSetting(R.roomMeta).on,
  duck: depth => R.duckTo(depth),
  socket: openChannel,
  link: () => R.link(),
  linkSample,
  levels: () => LEVELS.slice()
});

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
