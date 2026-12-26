import { flag, number, shape, text } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';
import type { IceServer } from '../shared/protocol.gen.ts';

const REJOIN_MS = 120000;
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

// VP9 holds the same picture in ~30-40% fewer bits than Chrome's default VP8.
type Codec = Pick<RTCRtpCodec, 'mimeType' | 'sdpFmtpLine'>;
export function preferCodec<C extends Codec>(codecs: readonly C[] | undefined, mime: string): C[] | null {
  const want: C[] = [],
    rest: C[] = [];
  for (const c of codecs ?? []) (c.mimeType.toLowerCase() === mime.toLowerCase() ? want : rest).push(c);
  if (!want.length) return null;
  const later = (c: C) => (/profile-id=(?!0\b)/.test(c.sdpFmtpLine || '') ? 1 : 0);
  return want.sort((a, b) => later(a) - later(b)).concat(rest);
}

// `usedtx=1` in the Opus fmtp of the description this side SENDS asks the other side's encoder to stop sending
// in silence: a receive preference, so only this side gets DTX.
export function withDtx(sdp: string): string {
  if (typeof sdp !== 'string') return sdp;
  const nl = sdp.includes('\r\n') ? '\r\n' : '\n',
    lines = sdp.split(nl);
  const opus = (line: string) => /^a=rtpmap:(\d+) opus\/48000/i.exec(line)?.[1];
  const said = new Map<string, boolean>();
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

export function rtcConfig(serverIce: IceServer[] | null, relayOnly: boolean): RTCConfiguration {
  const iceServers = Array.isArray(serverIce) ? serverIce : [];
  return relayOnly && iceServers.length ? { iceServers, iceTransportPolicy: 'relay' } : { iceServers };
}
