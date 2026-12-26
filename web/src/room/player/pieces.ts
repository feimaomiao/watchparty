import type { RollSession } from '../../copies/app.ts';
import type { Player } from '../app.ts';
import { hlsRecovery } from '../loading.ts';
import { R } from '../page/core.ts';
import { errorKind, loadHls } from './hls.ts';
import { clearSrc } from './media-src.ts';
import { playDone } from './play-row.ts';

const LOOK_MS = 1000;

const streamed = (me: Player, why: string): void =>
  R.loadAgain(me, { noCopy: true, why, trigger: 'fallback', tries: 0 });

export function inPieces(me: Player, v: HTMLVideoElement, roll: RollSession): void {
  clearSrc(me, v);
  me.stage = 'media';
  me.kind = 'hls';
  me.method = 'DirectPlay';
  me.copy = true;
  me.roll = roll;
  me.sound = roll.sound();
  const isOn = (): boolean => R.P === me && me.roll === roll;
  const past = (): boolean => {
    const at = R.curPos();
    if (roll.done() || !(at > roll.front() - roll.frontLead)) return false;
    roll.toStream();
    me.roll = null;
    streamed(me, 'past-converted');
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
  const refused = (): void => {
    playDone('failed');
    streamed(me, 'pieces-failed');
  };
  const Hls = await loadHls().catch(() => null);
  if (R.P !== me) return;
  if (!Hls?.isSupported()) {
    refused();
    return;
  }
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
    else refused();
  });
  hls.loadSource(roll.url);
  hls.attachMedia(v);
}
