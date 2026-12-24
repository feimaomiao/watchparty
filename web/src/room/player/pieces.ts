// The movie in pieces: hls.js plays a byte-range playlist of the server's conversion through the
// roll's loaders (local-copy-roll.js: a fragment here is read from disk, one that isn't from the server's cache). It
// hears where the room is, so the parts ahead come in and the ones played go.
import type { RollSession } from '../../copies/app.ts';
import type { Player } from '../app.ts';
import { hlsRecovery } from '../loading.ts';
import { fromHere } from './asks.ts';
import { R } from './from-room.ts';
import { errorKind, loadHls } from './hls.ts';
import { clearSrc } from './media-src.ts';
import { playDone } from './play-row.ts';

const LOOK_MS = 1000;

export function inPieces(me: Player, v: HTMLVideoElement, roll: RollSession): void {
  clearSrc(me, v);
  me.stage = 'media';
  me.kind = 'hls';
  me.method = 'DirectPlay';
  me.copy = true;
  me.roll = roll;
  me.sound = roll.sound();
  const isOn = (): boolean => R.P === me && me.roll === roll;
  // the room past what the server has converted (a seek far ahead while it converts): the rest streams
  const past = (): boolean => {
    const at = R.curPos();
    if (roll.done() || !(at > roll.front() - roll.frontLead)) return false;
    roll.toStream();
    me.roll = null;
    R.loadItem(me.item, { ...fromHere(me), start: at, noCopy: true, why: 'past-converted', trigger: 'fallback' });
    return true;
  };
  v.addEventListener('timeupdate', () => {
    if (isOn() && !past()) roll.at(v.currentTime);
  });
  v.addEventListener('seeking', () => {
    if (isOn() && !past()) roll.at(R.curPos(), true);
  });
  const looking = setInterval(() => {
    if (!isOn()) clearInterval(looking);
    else past();
  }, LOOK_MS);
  void play(me, v, roll);
}
async function play(me: Player, v: HTMLVideoElement, roll: RollSession): Promise<void> {
  // it won't play (its video refused, the server's file gone, no hls.js, no MediaSource): the same place, streamed
  const streamed = (): void => {
    playDone('failed');
    R.loadItem(me.item, { ...fromHere(me), noCopy: true, why: 'pieces-failed', trigger: 'fallback' });
  };
  const Hls = await loadHls().catch(() => null);
  if (R.P !== me) return;
  if (!Hls?.isSupported()) {
    streamed();
    return;
  }
  // a small buffer: the window on disk is the bank, and a fragment not here comes from the server
  const hls = (me.hls = new Hls({
    startPosition: me.startAt,
    ...roll.loaders(),
    maxBufferLength: 60,
    maxMaxBufferLength: 120,
    backBufferLength: 30
  }));
  const recovered = { net: 0, media: 0, pos: null };
  hls.on(Hls.Events.ERROR, (_, d) => {
    if (!d.fatal || R.P !== me) return;
    const act = hlsRecovery(recovered, errorKind(d, Hls), v.currentTime);
    if (act === 'net') hls.startLoad();
    else if (act === 'media') hls.recoverMediaError();
    else streamed();
  });
  hls.loadSource(roll.url);
  hls.attachMedia(v);
}
