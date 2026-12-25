// What /admin's Calls data (watchparty/call/calltel.py) says, as far as a script here looks at it. A number that a page
// may not have reported is one that may be missing: a check asks for it by name.
import { everyOf, flag, number, shape, text } from '../../web/src/shared/shape.ts';
import { BASE } from './addresses.ts';

const readPair = shape(
  { user: text, peer: text },
  {
    ...{ rttMs: number, chatRttMs: number, inKbps: number, cand: text, avSkewMs: number },
    ...{ chat: text, video: text, prio: text },
    ...{ tierV: number, adaptV: number, peerDownV: number, peerP: number, dispV: number },
    ...{ relayN: number, relayP50: number, relayP99: number, relayMax: number },
    ...{ relayGapMs: number, relayLate: number, relayLost: number, relayReopens: number }
  }
);
const readEvent = shape({ user: text, ev: text }, { err: text, detail: text });
const readCalls = shape(
  {
    live: everyOf(shape({ joins: number, afterRestart: flag, pairs: everyOf(readPair) }, {})),
    recent: everyOf(shape({ joins: number, cut: flag }, {})),
    events: everyOf(readEvent)
  },
  {}
);

export async function calls() {
  const answer = await fetch(BASE + '/admin/calls.json', {
    headers: { Authorization: 'Basic ' + Buffer.from('admin:e2e').toString('base64') }
  });
  const got = readCalls(await answer.json());
  if (!got) throw new Error('/admin/calls.json says something else');
  return got;
}
