// What a pair says on its own data channel (`ctl`), and what I ask the others to send me by it.
import type { CtlMessage } from './signal.ts';
import { S, pairs } from './state.ts';
import { capsIdx, receiveCeil } from './tiers.ts';
import type { Tier } from './tiers.ts';
import type { Peer } from './types.ts';

export function ctlSend(peer: Peer, m: CtlMessage): void {
  if (peer.ctl?.readyState === 'open') {
    try {
      peer.ctl.send(JSON.stringify(m));
    } catch {}
  }
}

// What I ask a peer to send me: my receive setting, lowered to what the screen shows of THEM.
function downCaps(peer: Peer): Tier {
  const d = capsIdx(S.caps).down;
  return { v: Math.min(d.v, peer.displayV, receiveCeil(S.pure || S.free)), a: d.a };
}
// One peer, or all of them; only a change is sent (a new ctl channel resets sentDown).
export function sendDownCaps(only?: Peer): void {
  for (const peer of pairs()) {
    if (only && peer !== only) continue;
    const down = downCaps(peer),
      key = down.v + '/' + down.a;
    if (peer.sentDown === key || peer.ctl?.readyState !== 'open') continue;
    peer.sentDown = key;
    ctlSend(peer, { t: 'caps', down });
  }
}
