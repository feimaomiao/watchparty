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

function downCaps(peer: Peer): Tier {
  const d = capsIdx(S.caps).down;
  return { v: Math.min(d.v, peer.displayV, receiveCeil(S.pure || S.free)), a: d.a };
}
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
