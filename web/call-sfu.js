/* Call: calls routed through the server: LiveKit, an SFU on the host (spec 2026-09-28).
 * A part of call.js (its header says what a call is), loaded by it once a call can be routed; it shares
 * window.__wpCallApp (C) with it. ES5 only. */
(function () {
  'use strict';
  var C = window.__wpCallApp;
  var AUDIO = C.AUDIO,
    MOVIE_V = C.MOVIE_V,
    S = C.S,
    SFU_CONNECT_MS = C.SFU_CONNECT_MS,
    SFU_RECONNECT_MS = C.SFU_RECONNECT_MS,
    SFU_STATS_MS = C.SFU_STATS_MS,
    VIDEO = C.VIDEO,
    capsIdx = C.capsIdx,
    closePeer = C.closePeer,
    collectStats = C.collectStats,
    emit = C.emit,
    initialAdapt = C.initialAdapt,
    maybeReport = C.maybeReport,
    nextTier = C.nextTier,
    noteAv = C.noteAv,
    own = C.own,
    playAudio = C.playAudio,
    reportError = C.reportError,
    sendTrack = C.sendTrack,
    sfuLost = C.sfuLost,
    shedOrder = C.shedOrder,
    track = C.track,
    wsSend = C.wsSend;

  // ---- routed through the server: LiveKit (an SFU) on the host (spec 2026-09-28) ----
  // Each person publishes ONE simulcast camera (720/360/180) and one mic; server forwards to
  // each viewer the layer their picture needs (setDisplayHeights: not on screen = paused). The
  // people in the room appear as the same S.peers entries the mesh uses (sfu: true, no pc), so
  // the UI, volume, speaker and stats code don't care which it is. Anything wrong -> the server
  // is told (call-sfu-fail) and the whole room drops back to the mesh.
  var lkLoad = null;
  function loadLk() {
    if (window.LivekitClient) return Promise.resolve(window.LivekitClient);
    if (lkLoad) return lkLoad;
    lkLoad = new Promise(function (resolve, reject) {
      var sc = document.createElement('script');
      sc.src = (window.__wpBase || '').replace(/\/+$/, '') + '/livekit-client.umd.js';
      sc.async = true;
      sc.onload = function () {
        if (window.LivekitClient) resolve(window.LivekitClient);
        else {
          lkLoad = null;
          reject(new Error('no LivekitClient'));
        }
      };
      sc.onerror = function () {
        lkLoad = null;
        reject(new Error('livekit-client failed to load'));
      };
      (document.head || document.documentElement).appendChild(sc);
    });
    return lkLoad;
  }
  // wss://<watchparty origin>/sfu: the server proxies it to LiveKit (the page is https)
  function sfuUrl(path) {
    var base = (window.__wpBase || location.origin).replace(/\/+$/, '');
    return base.replace(/^http/, 'ws') + (path || '/sfu');
  }
  function sfuStart(info) {
    var gen = ++S.lkGen;
    var timer = setTimeout(function () {
      if (gen === S.lkGen && !(S.lk && S.lk.connected)) sfuLost('connect timeout', false);
    }, SFU_CONNECT_MS + 2000);
    loadLk()
      .then(function (L) {
        if (gen !== S.lkGen || !S.inCall) return;
        var room = new L.Room({
          adaptiveStream: false, // the overlay owns the <video>s: it reports sizes itself
          dynacast: true,
          stopLocalTrackOnUnpublish: false,
          disconnectOnPageLeave: false,
          publishDefaults: {
            simulcast: true,
            videoSimulcastLayers: [L.VideoPresets.h180, L.VideoPresets.h360],
            // routed calls stay 720p at most (pure call's 1080p is mesh-only in v1)
            videoEncoding: { maxBitrate: VIDEO[MOVIE_V].bps, maxFramerate: 30 },
            dtx: true,
            red: true
          }
        });
        var lk = (S.lk = {
          L: L,
          room: room,
          gen: gen,
          connected: false,
          pub: {},
          busy: {},
          upV: -1,
          upA: -1,
          statsAt: 0
        });
        var E = L.RoomEvent,
          sync = function () {
            if (gen === S.lkGen) {
              sfuSync();
              emit();
            }
          };
        room
          .on(E.ParticipantConnected, sync)
          .on(E.ParticipantDisconnected, sync)
          .on(E.TrackSubscribed, sync)
          .on(E.TrackUnsubscribed, sync)
          .on(E.TrackMuted, sync)
          .on(E.TrackUnmuted, sync)
          .on(E.TrackPublished, sync)
          .on(E.TrackUnpublished, sync)
          // The SDK retries for ~45 s before giving up: too long to sit through with no voices. But
          // signaling alone also drops whenever watchparty restarts (it's proxied) while media
          // keeps flowing -- so after SFU_RECONNECT_MS only give up if media has stopped too.
          .on(E.SignalReconnecting, function () {
            if (gen === S.lkGen) sfuWatchReconnect(lk, gen, false);
          })
          .on(E.Reconnecting, function () {
            if (gen === S.lkGen) sfuWatchReconnect(lk, gen, true);
          })
          .on(E.Reconnected, function () {
            if (gen === S.lkGen) {
              lk.reconnecting = false;
              clearTimeout(lk.rcTimer);
              emit();
            }
          })
          .on(E.Disconnected, function (reason) {
            if (gen !== S.lkGen || !S.inCall) return;
            sfuLost('disconnected' + (reason !== undefined ? ' (' + reason + ')' : ''), lk.everConnected);
          });
        // window.__wpSfuRtc: TEST hook (e2e_sfu.js) to make one client's media path unusable
        return room
          .connect(sfuUrl(info.path), info.token, {
            autoSubscribe: true,
            maxRetries: 1,
            peerConnectionTimeout: SFU_CONNECT_MS,
            websocketTimeout: SFU_CONNECT_MS,
            rtcConfig: window.__wpSfuRtc || undefined
          })
          .then(function () {
            clearTimeout(timer);
            if (gen !== S.lkGen || !S.inCall) {
              room.disconnect(false);
              return;
            }
            lk.connected = true;
            lk.everConnected = true;
            S.lkRetry = 0;
            wsSend({ type: 'call-event', data: { ev: 'sfu-ok' } });
            sfuPublish();
            sfuSync();
            emit();
          });
      })
      .then(null, function (e) {
        clearTimeout(timer);
        if (gen === S.lkGen) sfuLost('connect: ' + ((e && (e.message || e.name)) || e), false);
      });
  }
  function sfuWatchReconnect(lk, gen, media) {
    if (media && !lk.reconnecting) {
      lk.reconnecting = true;
      emit();
    }
    clearTimeout(lk.rcTimer);
    var check = function () {
      if (gen !== S.lkGen || !lk.room || lk.room.state === 'connected') return;
      sfuRxBytes(lk).then(function (b0) {
        setTimeout(function () {
          if (gen !== S.lkGen || !lk.room || lk.room.state === 'connected') return;
          sfuRxBytes(lk).then(function (b1) {
            if (gen !== S.lkGen) return;
            if (b1 > b0) {
              lk.rcTimer = setTimeout(check, SFU_RECONNECT_MS / 2);
              return;
            } // media still arriving
            sfuLost('no media, reconnecting > ' + SFU_RECONNECT_MS / 1000 + ' s', true);
          });
        }, 1500);
      });
    };
    lk.rcTimer = setTimeout(check, SFU_RECONNECT_MS);
  }
  // Bytes received so far over every remote track (does media still arrive through server?).
  function sfuRxBytes(lk) {
    var ps = [];
    lk.room.remoteParticipants.forEach(function (rp) {
      rp.trackPublications.forEach(function (pub) {
        if (pub.track && pub.track.getRTCStatsReport) ps.push(pub.track.getRTCStatsReport());
      });
    });
    return Promise.all(ps).then(
      function (reps) {
        var n = 0;
        reps.forEach(function (r) {
          if (r)
            r.forEach(function (x) {
              if (x.type === 'inbound-rtp') n += x.bytesReceived || 0;
            });
        });
        return n;
      },
      function () {
        return 0;
      }
    );
  }
  // Remote participants -> S.peers entries (identity = their call id).
  function sfuSync() {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var seen = {};
    lk.room.remoteParticipants.forEach(function (rp) {
      var id = rp.identity;
      if (!id || id === S.id) return;
      seen[id] = true;
      var p = S.peers[id];
      if (p && !p.sfu) {
        closePeer(id, 'now routed');
        p = null;
      }
      if (!p) {
        p = S.peers[id] = {
          id: id,
          sfu: true,
          part: rp,
          state: 'connected',
          remote: new MediaStream(),
          audioEl: null,
          applied: { v: -1, a: -1 },
          inTier: null,
          level: 0,
          displayV: S.displayV,
          avFrames: null,
          avLast: null,
          adapt: initialAdapt(),
          videoSid: null
        };
      }
      p.part = rp;
      var want = [],
        vsid = null,
        rx = null;
      rp.trackPublications.forEach(function (pub) {
        if (pub.track && pub.isSubscribed && pub.track.mediaStreamTrack) {
          want.push(pub.track.mediaStreamTrack);
          if (pub.kind === 'video') vsid = pub.trackSid;
          else rx = pub.track.receiver; // (call.js peerDb: the voice's level)
        }
      });
      p.rx = rx;
      if (vsid !== p.videoSid) {
        p.videoSid = vsid;
        p.applied.v = -1;
      } // a new camera track: re-apply
      p.remote.getTracks().forEach(function (t) {
        if (want.indexOf(t) === -1) p.remote.removeTrack(t);
      });
      want.forEach(function (t) {
        if (p.remote.getTracks().indexOf(t) === -1) p.remote.addTrack(t);
      });
      if (p.remote.getAudioTracks().length) playAudio(p);
    });
    for (var id in S.peers) if (own(S.peers, id) && S.peers[id].sfu && !seen[id]) closePeer(id, 'left the sfu room');
    sfuApplySubs(Date.now(), false);
  }
  // Publish (or swap, or withdraw) the mic and camera to match S.local / voice isolation.
  function sfuPublish() {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var L = lk.L,
      lp = lk.room.localParticipant;
    ['audio', 'video'].forEach(function (kind) {
      var want = kind === 'audio' ? sendTrack('audio') : S.cam ? track('video') : null;
      var pub = lk.pub[kind];
      if (lk.busy[kind]) {
        lk.again = true;
        return;
      }
      if (!want) {
        if (pub) {
          lk.pub[kind] = null;
          try {
            lp.unpublishTrack(pub.track, false);
          } catch (e) {}
        }
        return;
      }
      if (pub && pub.track) {
        if (pub.track.mediaStreamTrack !== want)
          pub.track.replaceTrack(want, true).then(null, function (e) {
            reportError('sfu replace', e);
          });
        return;
      }
      lk.busy[kind] = true;
      var opts =
        kind === 'audio'
          ? { source: L.Track.Source.Microphone, dtx: true, red: true }
          : { source: L.Track.Source.Camera, simulcast: true };
      lp.publishTrack(want, opts).then(
        function (np) {
          lk.busy[kind] = false;
          if (lk !== S.lk) return;
          lk.pub[kind] = np;
          if (kind === 'video') {
            clampPublishing(np.track);
            lk.upV = -1;
          } else lk.upA = -1;
          if (lk.again) {
            lk.again = false;
            sfuPublish();
          } else sfuPublish(); // the wanted track may have changed meanwhile
        },
        function (e) {
          lk.busy[kind] = false;
          reportError('sfu publish', e);
        }
      );
    });
  }
  // The highest layer I send, as our tier (0 = none): my upload setting, lowered while my own
  // movie is under pressure. Dynacast (LiveKit turning off layers nobody watches) calls
  // setPublishingLayers; the wrapper keeps anything above this cap off.
  function sfuUpV() {
    return Math.min(capsIdx(S.caps).up.v, shedOrder(S.myPressure).v, MOVIE_V);
  }
  function clampPublishing(t) {
    if (!t || t.__wpClamp || typeof t.setPublishingLayers !== 'function') return;
    var orig = t.setPublishingLayers;
    t.__wpClamp = true;
    t.setPublishingLayers = function (isSvc, qualities) {
      var top = sfuUpV() - 1; // LiveKit LOW=0 MEDIUM=1 HIGH=2; ours low=1 med=2 high=3
      qualities = qualities || [];
      // remember what dynacast ASKED for (before the clamp), to re-apply it when the cap moves
      t.__wpLast = {
        isSvc: isSvc,
        qs: qualities.map(function (q) {
          return { q: q, en: q && q.enabled };
        })
      };
      qualities.forEach(function (q) {
        if (q && q.quality > top) q.enabled = false;
      });
      return orig.call(this, isSvc, qualities);
    };
  }
  // What each remote camera is forwarded to me at: min(my receive setting, the size I show it,
  // movie-pressure adaptation). 0 = paused (not forwarded at all).
  function sfuApplySubs(now, adapt) {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var Q = lk.L.VideoQuality,
      down = capsIdx(S.caps).down;
    for (var id in S.peers) {
      if (!own(S.peers, id) || !S.peers[id].sfu) continue;
      var p = S.peers[id];
      if (adapt) p.adapt = nextTier(p.adapt, S.myPressure, now);
      var v = Math.min(down.v, p.displayV, p.adapt.v, MOVIE_V),
        vp = null; // routed: 720p top (v1)
      p.applied.a = down.a;
      if (v === p.applied.v) continue;
      p.part.trackPublications.forEach(function (pub) {
        if (pub.kind === 'video') vp = pub;
      });
      if (!vp) continue;
      try {
        if (v === 0) vp.setEnabled(false);
        else {
          vp.setEnabled(true);
          vp.setVideoQuality([Q.LOW, Q.LOW, Q.MEDIUM, Q.HIGH][v]);
        }
        p.applied.v = v;
      } catch (e) {
        reportError('sfu subscribe', e);
      }
    }
  }
  function sfuTick(now) {
    var lk = S.lk;
    if (!lk || !lk.connected) return;
    var changed = false,
      id;
    for (id in S.peers) {
      if (!own(S.peers, id) || !S.peers[id].sfu) continue;
      var p = S.peers[id],
        lv = p.part ? p.part.audioLevel || 0 : 0;
      if (Math.abs(lv - p.level) > 0.02) {
        p.level = lv;
        changed = true;
      }
      var st = lk.reconnecting ? 'connecting' : 'connected';
      if (st !== p.state) {
        p.state = st;
        changed = true;
      }
    }
    sfuApplySubs(now, true);
    // my sending: video layer cap, and the audio bitrate cap (a plain sender, not dynacast's)
    var up = sfuUpV(),
      vpub = lk.pub.video,
      apub = lk.pub.audio;
    if (vpub && vpub.track && up !== lk.upV) {
      var was = lk.upV,
        vt = vpub.track,
        last = vt.__wpLast;
      lk.upV = up;
      try {
        // re-apply dynacast's own last request under the new cap (never switch on layers nobody
        // watches); before dynacast has spoken, only ever restrict (or undo our own restriction)
        if (last) {
          last.qs.forEach(function (x) {
            if (x.q) x.q.enabled = x.en;
          });
          vt.setPublishingLayers(
            last.isSvc,
            last.qs.map(function (x) {
              return x.q;
            })
          );
        } else if (up < MOVIE_V || was !== -1) vt.setPublishingQuality(up - 1); // routed top = 720p
      } catch (e) {
        reportError('sfu up', e);
      }
    }
    var upA = Math.min(capsIdx(S.caps).up.a, shedOrder(S.myPressure).a);
    if (apub && apub.track && apub.track.sender && upA !== lk.upA) {
      lk.upA = upA;
      var snd = apub.track.sender,
        prm = snd.getParameters();
      if (prm.encodings && prm.encodings.length) {
        prm.encodings[0].maxBitrate = AUDIO[upA];
        snd.setParameters(prm).then(null, function () {});
      }
    }
    if (now - lk.statsAt >= SFU_STATS_MS) {
      lk.statsAt = now;
      for (id in S.peers) if (own(S.peers, id) && S.peers[id].sfu) sfuStats(S.peers[id]);
    }
    if (changed) emit();
  }
  // Per remote person: their audio + video receivers' stats (what reaches me through server).
  function sfuStats(p) {
    var ps = [];
    p.part.trackPublications.forEach(function (pub) {
      if (pub.track && pub.track.getRTCStatsReport) ps.push(pub.track.getRTCStatsReport());
    });
    if (!ps.length) return;
    Promise.all(ps).then(
      function (reps) {
        var list = [];
        reps.forEach(function (r) {
          if (r)
            r.forEach(function (s) {
              list.push(s);
            });
        });
        var c = collectStats(list);
        p.inTier = c.inH ? { height: c.inH, fps: c.inFps } : null;
        noteAv(p, c);
        maybeReport(p, c, Date.now());
      },
      function () {}
    );
  }

  C.loadLk = loadLk;
  C.sfuStart = sfuStart;
  C.sfuTick = sfuTick;
  C.sfuPublish = sfuPublish;
  C.sfuApplySubs = sfuApplySubs;
  (C.parts = C.parts || {})['sfu'] = true;
})();
