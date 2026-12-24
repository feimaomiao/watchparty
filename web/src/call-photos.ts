/* Call: call photos (spec 2026-10-10 §3).
 * A part of call.js (its header says what a call is), loaded by it at the first photo; it shares
 * window.__wpCallApp (C) with it: what call.js keeps comes from there, never from an import (call/app.ts). */
import type { CallApp, PhotoFrame } from './call/app.ts';
import { newCallId } from './call/pairing.ts';
import { P2P_MAX, blobBase64, readPhotoNote, sendPhotoP2P } from './call/photo-channel.ts';
import { photoSize, photosAllOn } from './call/picture.ts';
import type { Size } from './call/picture.ts';
import { grabStill } from './call/still.ts';
import type { Shot } from './call/still.ts';
import type { Peer, Photo, PhotoOfMe } from './call/types.ts';
import type { PhotoEndIn, PhotoReqIn, PhotoReqOut } from './shared/protocol.gen.ts';

const PHOTO_MAX: Readonly<Size> = { w: 3840, h: 2160 };
const PHOTO_PART = 192 * 1024; // base64 chars per call-photo-part frame (server cap 256 KB)
const PHOTO_WAIT_MS = 20000; // a photo that hasn't arrived by then has failed

/** Why there is no photo, as the overlay reads it. */
class PhotoError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

// ---- call photos (spec 2026-10-10 §3): like FaceTime's, taken by the SUBJECT's browser ----
// Everyone in the call must have photos on. I ask (call-photo-req); the server checks the room
// and forwards to the subject, whose browser takes a still from its own camera at the camera's
// biggest size and sends it back in base64 parts, relayed (never stored) to me only.
function addTo(C: CallApp): void {
  const { S, log, emit, memberOf, track, wsSend } = C;

  function photoPending(id: string): boolean {
    return Object.values(S.photoReq).some(rq => rq.id === id);
  }
  function photoEvent(ev: PhotoOfMe): void {
    for (const heard of S.photoListeners) {
      try {
        heard(ev);
      } catch (e) {
        log('photo listener', e);
      }
    }
  }
  function takePhoto(id: string): Promise<Photo> {
    const peer = S.peers[id];
    if (!S.inCall || !peer) return Promise.reject(new PhotoError('not-in-call'));
    if (!photosAllOn(S.members)) return Promise.reject(new PhotoError('not-everyone'));
    if (photoPending(id)) return Promise.reject(new PhotoError('busy'));
    const rid = 'ph-' + newCallId().slice(1, 24);
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        endPhotoReq(rid, null, 'timeout');
      }, PHOTO_WAIT_MS);
      S.photoReq[rid] = { id, parts: [], resolve, reject, t0: Date.now(), timer };
      const req: PhotoReqIn = { type: 'call-photo-req', to: id, rid };
      if (peer.photoCh?.readyState === 'open') req.p2p = true;
      wsSend(req);
      emit();
    });
  }
  // Settle one of my requests: with the photo, or failed (reason).
  function endPhotoReq(rid: string, shot: Photo | null, reason = 'failed'): void {
    const rq = S.photoReq[rid];
    if (!rq) return;
    delete S.photoReq[rid];
    clearTimeout(rq.timer);
    if (shot) rq.resolve(shot);
    else rq.reject(new PhotoError(reason));
    // + how long from the click until the photo was here (its capture + both transfers)
    wsSend({
      type: 'call-event',
      data: {
        ev: 'photo',
        detail: (shot ? 'taken ' + shot.w + 'x' + shot.h : 'no:' + reason) + ' ' + (Date.now() - rq.t0) + 'ms'
      }
    });
    emit();
  }
  /** Whose photo it is. The roster knows them best; one who just left it is as their pair last had them. */
  function whose(id: string, peer: Peer | undefined): Pick<Photo, 'id' | 'user' | 'name'> {
    const m = memberOf(id);
    return {
      id,
      user: m?.user || peer?.user || '',
      name: m?.nick || m?.user || peer?.nick || peer?.user || ''
    };
  }
  function onPhotoFrame(f: PhotoFrame): void {
    if (f.type === 'call-photo-req') {
      answerPhoto(f);
      return;
    }
    const rq = S.photoReq[f.rid];
    if (!rq || f.from !== rq.id) return;
    if (f.type === 'call-photo-no') {
      endPhotoReq(f.rid, null, (f.reason || 'declined').slice(0, 40));
      return;
    }
    if (f.type === 'call-photo-part') {
      if (f.seq === rq.parts.length && typeof f.data === 'string') rq.parts.push(f.data);
      else endPhotoReq(f.rid, null, 'garbled');
      return;
    }
    if (f.p2p) return; // (the bytes come on the photo channel: onPhotoData)
    let blob: Blob;
    try {
      const raw = atob(rq.parts.join('')),
        bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); // (Uint8Array.from: 100 ms for 3 MB)
      blob = new Blob([bytes], { type: 'image/jpeg' });
    } catch {
      endPhotoReq(f.rid, null, 'garbled');
      return;
    }
    endPhotoReq(f.rid, { blob, w: f.w | 0, h: f.h | 0, ...whose(rq.id, S.peers[rq.id]) });
  }
  // Someone asked for a photo of me. My own setting, the room's and my camera decide; the photo
  // comes from my raw camera track (never what anyone receives), and I'm shown what was taken.
  function answerPhoto(f: PhotoReqOut): void {
    const rid = typeof f.rid === 'string' ? f.rid : '';
    if (!rid || !S.inCall) return;
    const no = function (reason: string) {
      wsSend({ type: 'call-photo-no', rid, reason });
    };
    if (!S.photos) {
      no('off');
      return;
    }
    if (!photosAllOn(S.members)) {
      no('not-everyone');
      return;
    }
    if (!S.cam || !track('video')) {
      no('camera-off');
      return;
    }
    if (S.photoBusy) {
      no('busy');
      return;
    }
    const t0 = Date.now(),
      ch = f.p2p ? S.peers[f.from]?.photoCh : undefined;
    capturePhoto()
      .then(function (shot) {
        const took = Date.now() - t0,
          p2p = ch?.readyState === 'open';
        const sent = p2p
          ? sendPhotoP2P(ch, rid, shot)
          : blobBase64(shot.blob).then(function (b64) {
              for (let i = 0, seq = 0; i < b64.length; i += PHOTO_PART, seq++)
                wsSend({ type: 'call-photo-part', rid, seq, data: b64.slice(i, i + PHOTO_PART) });
            });
        return sent.then(function () {
          const end: PhotoEndIn = { type: 'call-photo-end', rid, w: shot.w, h: shot.h };
          if (p2p) end.p2p = true;
          wsSend(end);
          wsSend({
            type: 'call-event',
            data: {
              ev: 'photo',
              detail:
                'of-me ' + shot.w + 'x' + shot.h + ' ' + took + 'ms' + (p2p ? ' p2p' : '') + (shot.dark ? ' dark' : '')
            }
          });
          photoEvent({
            kind: 'of-me',
            by: (f.nick || f.user || 'Someone').slice(0, 64),
            user: f.user || '',
            blob: shot.blob,
            w: shot.w,
            h: shot.h
          });
        });
      })
      .then(null, function (e) {
        no('failed');
        C.reportError('photo', e);
      });
  }
  // the requester's side: only for a request of mine to THIS peer
  function onPhotoData(peer: Peer, d: unknown): void {
    const inn = peer.photoIn;
    if (d instanceof ArrayBuffer) {
      if (!inn) return;
      inn.chunks.push(d);
      inn.got += d.byteLength;
      if (inn.got > inn.size) {
        peer.photoIn = null;
        endPhotoReq(inn.rid, null, 'garbled');
      }
      return;
    }
    const note = typeof d === 'string' ? readPhotoNote(d) : null;
    if (note?.t === 'photo') {
      const { rid, w, h, size } = note;
      peer.photoIn =
        S.photoReq[rid]?.id === peer.id && size > 0 && size <= P2P_MAX ? { rid, w, h, size, chunks: [], got: 0 } : null;
    } else if (note && inn && inn.rid === note.rid) {
      peer.photoIn = null;
      if (inn.got !== inn.size) {
        endPhotoReq(inn.rid, null, 'garbled');
        return;
      }
      const blob = new Blob(inn.chunks, { type: 'image/jpeg' });
      endPhotoReq(inn.rid, { blob, w: inn.w, h: inn.h, ...whose(peer.id, peer) });
    }
  }
  // A still at the camera's biggest picture (photoSize): the live track is raised there, a settled
  // frame of the new size is taken (grabStill), then it goes back to the call's capture size
  // (S.capH) and every link's encoding is re-applied.
  function capturePhoto(): Promise<Shot> {
    const vt = track('video');
    if (!vt) return Promise.reject(new Error('no camera'));
    S.photoBusy = true;
    const settings = function (): MediaTrackSettings {
      try {
        return vt.getSettings();
      } catch {
        return {};
      }
    };
    const cur = settings();
    let caps: MediaTrackCapabilities = {};
    try {
      caps = vt.getCapabilities?.() ?? {};
    } catch {}
    const big = 'applyConstraints' in vt ? photoSize(cur, caps, PHOTO_MAX) : null;
    let want: Size | null = null; // what the camera was raised to, once it was
    // Chrome restarts the camera at the bigger size only when no other page holds it (checked
    // 2026-10-10: shared, the track just stays as it was) -- so trust the track, not the promise
    const up = big
      ? vt.applyConstraints({ width: { ideal: big.w }, height: { ideal: big.h }, frameRate: { ideal: 30 } }).then(
          function () {
            const { width: w = 0, height: h = 0 } = settings();
            if (h > (cur.height ?? 0)) want = { w, h };
          },
          function (e) {
            log('photo size', e);
          }
        )
      : Promise.resolve();
    const fin = function () {
      const back =
        want && track('video') === vt
          ? vt.applyConstraints(C.sizeConstraints(S.capH)).then(null, function () {})
          : Promise.resolve();
      return back.then(function () {
        S.photoBusy = false;
        if (want) C.reapplyVideo();
      });
    };
    return up
      .then(function () {
        return grabStill(vt, want);
      })
      .then(
        function (shot) {
          return fin().then(function () {
            return shot;
          });
        },
        function (e: unknown) {
          return fin().then(function () {
            throw e;
          });
        }
      );
  }

  C.photoPending = photoPending;
  C.onPhotoData = onPhotoData;
  C.onPhotoFrame = onPhotoFrame;
  C.endPhotoReq = endPhotoReq;
  C.takePhoto = takePhoto;
  C.parts = { ...C.parts, photos: true };
}

const C = window.__wpCallApp;
if (C) addTo(C);
else throw new Error('call-photos.js is a part of call.js, which loads it');
