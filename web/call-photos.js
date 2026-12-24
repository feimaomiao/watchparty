/* Call: call photos (spec 2026-10-10 §3).
 * A part of call.js (its header says what a call is), loaded by it at the first photo; it shares
 * window.__wpCallApp (C) with it. ES5 only. */
(function () {
  'use strict';
  const C = window.__wpCallApp;
  const PHOTO_MAX = C.PHOTO_MAX,
    PHOTO_PART = C.PHOTO_PART,
    PHOTO_WAIT_MS = C.PHOTO_WAIT_MS,
    S = C.S,
    STILL = C.STILL,
    emit = C.emit,
    log = C.log,
    memberOf = C.memberOf,
    newCallId = C.newCallId,
    own = C.own,
    photoSize = C.photoSize,
    photosAllOn = C.photosAllOn,
    reapplyVideo = C.reapplyVideo,
    reportError = C.reportError,
    sizeConstraints = C.sizeConstraints,
    stillPick = C.stillPick,
    track = C.track,
    wsSend = C.wsSend;

  // ---- call photos (spec 2026-10-10 §3): like FaceTime's, taken by the SUBJECT's browser ----
  // Everyone in the call must have photos on. I ask (call-photo-req); the server checks the room
  // and forwards to the subject, whose browser takes a still from its own camera at the camera's
  // biggest size and sends it back in base64 parts, relayed (never stored) to me only.
  function photoPending(id) {
    for (const r in S.photoReq) if (own(S.photoReq, r) && S.photoReq[r].id === id) return true;
    return false;
  }
  function photoEvent(ev) {
    for (let i = 0; i < S.photoListeners.length; i++) {
      try {
        S.photoListeners[i](ev);
      } catch (e) {
        log('photo listener', e);
      }
    }
  }
  function photoErr(reason) {
    const e = new Error(reason);
    e.reason = reason;
    return e;
  }
  function takePhoto(id) {
    if (!S.inCall || !S.peers[id]) return Promise.reject(photoErr('not-in-call'));
    if (!photosAllOn(S.members)) return Promise.reject(photoErr('not-everyone'));
    if (photoPending(id)) return Promise.reject(photoErr('busy'));
    const rid = 'ph-' + newCallId().slice(1, 24);
    return new Promise(function (resolve, reject) {
      const rq = (S.photoReq[rid] = { id: id, parts: [], resolve: resolve, reject: reject, t0: Date.now() });
      rq.timer = setTimeout(function () {
        endPhotoReq(rid, null, 'timeout');
      }, PHOTO_WAIT_MS);
      const ch = S.peers[id].photoCh,
        req = { type: 'call-photo-req', to: id, rid: rid };
      if (ch && ch.readyState === 'open') req.p2p = true;
      wsSend(req);
      emit();
    });
  }
  // Settle one of my requests: with the photo, or failed (reason).
  function endPhotoReq(rid, shot, reason) {
    const rq = S.photoReq[rid];
    if (!rq) return;
    delete S.photoReq[rid];
    clearTimeout(rq.timer);
    if (shot) rq.resolve(shot);
    else rq.reject(photoErr(reason || 'failed'));
    // + how long from the click until the photo was here (its capture + both transfers)
    wsSend({
      type: 'call-event',
      data: {
        ev: 'photo',
        detail:
          (shot ? 'taken ' + shot.w + 'x' + shot.h : 'no:' + (reason || 'failed')) + ' ' + (Date.now() - rq.t0) + 'ms'
      }
    });
    emit();
  }
  function onPhotoFrame(f) {
    const rq = typeof f.rid === 'string' ? S.photoReq[f.rid] : null;
    if (f.type === 'call-photo-req') {
      answerPhoto(f);
      return;
    }
    if (!rq || f.from !== rq.id) return;
    if (f.type === 'call-photo-no') {
      endPhotoReq(f.rid, null, String(f.reason || 'declined').slice(0, 40));
      return;
    }
    if (f.type === 'call-photo-part') {
      if (f.seq !== rq.parts.length || typeof f.data !== 'string') {
        endPhotoReq(f.rid, null, 'garbled');
        return;
      }
      rq.parts.push(f.data);
      return;
    }
    if (f.type === 'call-photo-end') {
      if (f.p2p) return; // (the bytes come on the photo channel: onPhotoData)
      let blob = null;
      try {
        const bin = atob(rq.parts.join('')),
          bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        blob = new Blob([bytes], { type: 'image/jpeg' });
      } catch (e) {
        endPhotoReq(f.rid, null, 'garbled');
        return;
      }
      const m = memberOf(rq.id),
        p = S.peers[rq.id] || {};
      endPhotoReq(f.rid, {
        blob: blob,
        w: f.w | 0,
        h: f.h | 0,
        id: rq.id,
        user: (m && m.user) || p.user || '',
        name: (m && (m.nick || m.user)) || p.nick || p.user || ''
      });
    }
  }
  // Someone asked for a photo of me. My own setting, the room's and my camera decide; the photo
  // comes from my raw camera track (never what anyone receives), and I'm shown what was taken.
  function answerPhoto(f) {
    const rid = typeof f.rid === 'string' ? f.rid : '';
    const no = function (reason) {
      wsSend({ type: 'call-photo-no', rid: rid, reason: reason });
    };
    if (!rid || !S.inCall) return;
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
      peer = S.peers[f.from],
      ch = f.p2p && peer && peer.photoCh;
    capturePhoto()
      .then(function (shot) {
        const took = Date.now() - t0,
          p2p = !!(ch && ch.readyState === 'open');
        const sent = p2p
          ? sendPhotoP2P(ch, rid, shot)
          : blobBase64(shot.blob).then(function (b64) {
              for (let i = 0, seq = 0; i < b64.length; i += PHOTO_PART, seq++)
                wsSend({ type: 'call-photo-part', rid: rid, seq: seq, data: b64.slice(i, i + PHOTO_PART) });
            });
        return sent.then(function () {
          const end = { type: 'call-photo-end', rid: rid, w: shot.w, h: shot.h };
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
            by: String(f.nick || f.user || 'Someone').slice(0, 64),
            user: String(f.user || ''),
            blob: shot.blob,
            w: shot.w,
            h: shot.h
          });
        });
      })
      .then(null, function (e) {
        no('failed');
        reportError('photo', e);
      });
  }
  // The photo on the pair's photo channel: {t:'photo', rid, w, h, size}, the JPEG in binary
  // chunks, {t:'end', rid}. Held back while the channel's buffer is full (one photo at a time:
  // photoBusy), so a slow link never balloons the browser's send queue.
  const P2P_CHUNK = 64 * 1024,
    P2P_HIGH = 4 << 20,
    P2P_LOW = 1 << 20,
    P2P_MAX = 32 << 20;
  function sendPhotoP2P(ch, rid, shot) {
    return blobBytes(shot.blob).then(function (buf) {
      ch.send(JSON.stringify({ t: 'photo', rid: rid, w: shot.w, h: shot.h, size: buf.byteLength }));
      let off = 0;
      return new Promise(function (resolve, reject) {
        function pump() {
          if (ch.readyState !== 'open') {
            ch.onbufferedamountlow = null;
            reject(new Error('photo channel closed'));
            return;
          }
          try {
            while (off < buf.byteLength && ch.bufferedAmount < P2P_HIGH) {
              ch.send(buf.slice(off, off + P2P_CHUNK));
              off += P2P_CHUNK;
            }
            if (off < buf.byteLength) {
              ch.bufferedAmountLowThreshold = P2P_LOW;
              ch.onbufferedamountlow = pump;
              return;
            }
            ch.onbufferedamountlow = null;
            ch.send(JSON.stringify({ t: 'end', rid: rid }));
            resolve();
          } catch (e) {
            ch.onbufferedamountlow = null;
            reject(e);
          }
        }
        pump();
      });
    });
  }
  function blobBytes(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      const r = new FileReader();
      r.onload = function () {
        resolve(r.result);
      };
      r.onerror = function () {
        reject(r.error || new Error('read'));
      };
      r.readAsArrayBuffer(blob);
    });
  }
  // the requester's side: only for a request of mine to THIS peer
  function onPhotoData(peer, d) {
    const inn = peer.photoIn;
    let j = null;
    if (typeof d === 'string') {
      try {
        j = JSON.parse(d);
      } catch (e) {
        return;
      }
      if (!j || typeof j.rid !== 'string') return;
      if (j.t === 'photo') {
        const rq = S.photoReq[j.rid];
        peer.photoIn =
          rq && rq.id === peer.id && j.size > 0 && j.size <= P2P_MAX
            ? { rid: j.rid, w: j.w | 0, h: j.h | 0, size: j.size, chunks: [], got: 0 }
            : null;
        return;
      }
      if (j.t !== 'end' || !inn || inn.rid !== j.rid) return;
      peer.photoIn = null;
      if (inn.got !== inn.size) {
        endPhotoReq(j.rid, null, 'garbled');
        return;
      }
      const m = memberOf(peer.id);
      endPhotoReq(j.rid, {
        blob: new Blob(inn.chunks, { type: 'image/jpeg' }),
        w: inn.w,
        h: inn.h,
        id: peer.id,
        user: (m && m.user) || peer.user || '',
        name: (m && (m.nick || m.user)) || peer.nick || peer.user || ''
      });
      return;
    }
    if (!inn || !d || typeof d.byteLength !== 'number') return;
    inn.chunks.push(d);
    inn.got += d.byteLength;
    if (inn.got > inn.size) {
      peer.photoIn = null;
      endPhotoReq(inn.rid, null, 'garbled');
    }
  }
  function blobBase64(blob) {
    return new Promise(function (resolve, reject) {
      const r = new FileReader();
      r.onload = function () {
        const s = String(r.result || '');
        resolve(s.slice(s.indexOf(',') + 1));
      };
      r.onerror = function () {
        reject(r.error || new Error('read'));
      };
      r.readAsDataURL(blob);
    });
  }
  function delay(ms) {
    return new Promise(function (r) {
      setTimeout(r, ms);
    });
  }
  // A still at the camera's biggest picture (photoSize): the live track is raised there, a settled
  // frame of the new size is taken (grabStill), then it goes back to the call's capture size
  // (S.capH) and every link's encoding is re-applied. Resolves {blob (JPEG), w, h, dark}.
  function capturePhoto() {
    const vt = track('video');
    if (!vt) return Promise.reject(new Error('no camera'));
    S.photoBusy = true;
    let cur = {},
      caps = {};
    try {
      cur = vt.getSettings() || {};
    } catch (e) {}
    try {
      caps = vt.getCapabilities ? vt.getCapabilities() || {} : {};
    } catch (e) {}
    const big = vt.applyConstraints ? photoSize(cur, caps, PHOTO_MAX) : null;
    let raised = false,
      want = null;
    // Chrome restarts the camera at the bigger size only when no other page holds it (checked
    // 2026-10-10: shared, the track just stays as it was) -- so trust the track, not the promise
    const up = big
      ? vt.applyConstraints({ width: { ideal: big.w }, height: { ideal: big.h }, frameRate: { ideal: 30 } }).then(
          function () {
            let got = {};
            try {
              got = vt.getSettings() || {};
            } catch (e) {}
            raised = got.height > cur.height;
            if (raised) want = { w: got.width, h: got.height };
          },
          function (e) {
            log('photo size', e);
          }
        )
      : Promise.resolve();
    const fin = function () {
      const back =
        raised && track('video') === vt
          ? vt.applyConstraints(sizeConstraints(S.capH)).then(null, function () {})
          : Promise.resolve();
      return back.then(function () {
        S.photoBusy = false;
        if (raised) reapplyVideo();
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
        function (e) {
          return fin().then(function () {
            throw e;
          });
        }
      );
  }
  // One frame of the track -> JPEG, the first one stillPick takes (want: the size the camera was
  // just raised to, if it was). ImageCapture where there is one (Chrome); else an offscreen
  // <video> (WebKit), kept inside a .wp-float so movieVideo() never mistakes it for the movie.
  // A dark ImageCapture result gets one more try through the <video> (grabFrame itself may be what
  // hands back black), and the brighter of the two is kept.
  // Resolves {blob, w, h, dark}: dark = the camera never gave a lit frame in time.
  function grabStill(vt, want) {
    let pick = null;
    const take = function (h, src) {
      const r = stillPick(pick, !want || h >= want.h * 0.95, frameLuma(src), Date.now());
      pick = r.st;
      return r.take;
    };
    const done = function (shot) {
      shot.dark = pick.luma !== null && pick.luma < STILL.black;
      return shot;
    };
    const viaVideo = function () {
      const box = document.createElement('div');
      box.className = 'wp-float';
      box.style.cssText =
        'position:fixed;left:-10000px;top:0;width:4px;height:4px;overflow:hidden;opacity:0;pointer-events:none';
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.autoplay = true;
      box.appendChild(v);
      document.body.appendChild(box);
      v.srcObject = new MediaStream([vt]);
      const pr = v.play();
      if (pr && pr.then) pr.then(null, function () {});
      const t0 = Date.now();
      pick = null;
      const wait = function () {
        if (v.videoWidth > 0 && take(v.videoHeight, v)) return Promise.resolve();
        if (!(v.videoWidth > 0) && Date.now() - t0 > STILL.maxMs) return Promise.reject(new Error('no frame'));
        return delay(80).then(wait);
      };
      return wait()
        .then(function () {
          return encodeStill(v, v.videoWidth, v.videoHeight);
        })
        .then(
          function (shot) {
            box.remove();
            return done(shot);
          },
          function (e) {
            box.remove();
            throw e;
          }
        );
    };
    if (typeof ImageCapture === 'function') {
      let ic = null;
      try {
        ic = new ImageCapture(vt);
      } catch (e) {
        ic = null;
      }
      if (ic && ic.grabFrame) {
        const once = function () {
          return ic.grabFrame().then(function (bmp) {
            if (!take(bmp.height, bmp)) {
              if (bmp.close) bmp.close();
              return delay(80).then(once);
            }
            return encodeStill(bmp, bmp.width, bmp.height).then(function (shot) {
              if (bmp.close) bmp.close();
              return done(shot);
            });
          });
        };
        return once().then(function (shot) {
          if (!shot.dark) return shot;
          const luma = pick.luma;
          return viaVideo().then(
            function (v) {
              return !v.dark || pick.luma > luma ? v : shot;
            },
            function () {
              return shot;
            }
          );
        }, viaVideo);
      }
    }
    return viaVideo();
  }
  // Mean brightness (0..255) of a frame, from a 32x18 copy; null if it can't be read.
  let lumaCanvas = null;
  function frameLuma(src) {
    try {
      if (!lumaCanvas) {
        lumaCanvas = document.createElement('canvas');
        lumaCanvas.width = 32;
        lumaCanvas.height = 18;
      }
      const g = lumaCanvas.getContext('2d', { willReadFrequently: true });
      g.drawImage(src, 0, 0, 32, 18);
      const d = g.getImageData(0, 0, 32, 18).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      return sum / (d.length / 4);
    } catch (e) {
      return null;
    }
  }
  function encodeStill(src, w, h) {
    return new Promise(function (resolve, reject) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d').drawImage(src, 0, 0, w, h);
      c.toBlob(
        function (b) {
          if (b) resolve({ blob: b, w: w, h: h });
          else reject(new Error('encode'));
        },
        'image/jpeg',
        0.92
      );
    });
  }

  C.photoPending = photoPending;
  C.onPhotoData = onPhotoData;
  C.onPhotoFrame = onPhotoFrame;
  C.endPhotoReq = endPhotoReq;
  C.takePhoto = takePhoto;
  (C.parts = C.parts || {})['photos'] = true;
})();
