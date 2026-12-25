// Who offers, who gives way, by which way a message goes, and what a pair's descriptions ask for.
import { flag, number, shape, text } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';
import type { IceServer } from '../shared/protocol.gen.ts';

// A reload drops the call (pagehide leaves); the reloaded tab rejoins the SAME room if the
// page went away in a call no more than REJOIN_MS ago. mark = {room, cam, t} from pagehide.
const REJOIN_MS = 120000;
/** What pagehide leaves in the tab's storage. */
export const readMark = shape({ room: text, t: number }, { cam: flag });
export type RejoinMark = Shaped<typeof readMark>;
export function rejoinPlan(mark: RejoinMark | null, room: string, now: number): { cam: boolean } | null {
  if (!mark || !room || mark.room !== room || typeof mark.t !== 'number') return null;
  if (now < mark.t || now - mark.t > REJOIN_MS) return null;
  return { cam: !!mark.cam };
}

export function newCallId(): string {
  let r = '';
  while (r.length < 10) r += Math.random().toString(36).slice(2);
  return 'c' + Date.now().toString(36) + '-' + r.slice(0, 10);
}
export function isOfferer(myId: string, peerId: string): boolean {
  return myId < peerId;
}
// The data channel rides the media path: when ICE is down it can still report "open" while
// every message into it vanishes. Only a CONNECTED pair uses it; recovery goes via the server.
export function sigRoute(ctlState: RTCDataChannelState, connState: RTCPeerConnectionState): 'ctl' | 'ws' {
  return ctlState === 'open' && connState === 'connected' ? 'ctl' : 'ws';
}
export function isPolite(myId: string, peerId: string): boolean {
  return myId < peerId;
}

// The camera's codec (10-31: 2-person calls for now): VP9 first, which holds the same
// picture in ~30-40% fewer bits than Chrome's default VP8 (the most at the small tiers). Profile 0
// before profile 2 (10-bit); everything else (VP8, H.264, AV1, rtx/red/fec) after, in the
// browser's order, so a side without VP9 still settles on a codec both have. null: no VP9 here.
type Codec = Pick<RTCRtpCodec, 'mimeType' | 'sdpFmtpLine'>;
export function preferCodec<C extends Codec>(codecs: readonly C[] | undefined, mime: string): C[] | null {
  const want: C[] = [],
    rest: C[] = [];
  for (const c of codecs ?? []) (c.mimeType.toLowerCase() === mime.toLowerCase() ? want : rest).push(c);
  if (!want.length) return null;
  const later = (c: C) => (/profile-id=(?!0\b)/.test(c.sdpFmtpLine || '') ? 1 : 0);
  return want.sort((a, b) => later(a) - later(b)).concat(rest);
}

// Opus DTX for the call's audio: `usedtx=1` in the Opus fmtp of the
// description this side SENDS asks the other side's encoder to stop sending in silence (a call is
// mostly silent: everyone listens to the movie; the voice gate already outputs near-silence).
// It's a receive preference, so only this side -- which judges lip sync knowing it (sampleStats)
// -- gets DTX; a peer on older code never receives it. No-op for a line that already says so.
export function withDtx(sdp: string): string {
  if (typeof sdp !== 'string') return sdp;
  const nl = sdp.includes('\r\n') ? '\r\n' : '\n',
    lines = sdp.split(nl);
  const opus = (line: string) => /^a=rtpmap:(\d+) opus\/48000/i.exec(line)?.[1];
  const said = new Map<string, boolean>(); // each Opus payload type: has it an fmtp line
  for (const line of lines) {
    const pt = opus(line);
    if (pt) said.set(pt, false);
  }
  const asked = lines.map(line => {
    const [, pt = '', params = ''] = /^a=fmtp:(\d+) (.*)$/.exec(line) ?? [];
    if (!said.has(pt)) return line;
    said.set(pt, true);
    return /(^|;)\s*usedtx=/.test(params) ? line : line + ';usedtx=1';
  });
  const whole = asked.flatMap(line => {
    const pt = opus(line);
    return pt && said.get(pt) === false ? [line, `a=fmtp:${pt} usedtx=1`] : [line];
  });
  return whole.join(nl);
}
export function dtxDesc(d: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
  return d.sdp ? { type: d.type, sdp: withDtx(d.sdp) } : d;
}

// ---- ICE servers for a direct (mesh) pair ----
// What the server handed this caller in call-ok (STUN/TURN for calls off a tailnet: calls.py Turn), then none: on a
// tailnet each browser's own addresses are enough (spike 1), and nothing contacts a STUN server.
// relayOnly: the server's "Always use the relay" (call-ok relay, config turnForce; sent only with a
// TURN server in the list): the browser offers relayed addresses only, so every pair goes through it.
export function rtcConfig(serverIce: IceServer[] | null, relayOnly: boolean): RTCConfiguration {
  const iceServers = Array.isArray(serverIce) ? serverIce : [];
  return relayOnly && iceServers.length ? { iceServers, iceTransportPolicy: 'relay' } : { iceServers };
}
