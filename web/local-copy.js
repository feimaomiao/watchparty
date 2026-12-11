/* Party copies — watch a party from a copy downloaded ahead of time instead of streaming it.
 * SyncPlay only ever sends commands (play, pause, seek, with a position); every viewer's player
 * fetches its own video. So a viewer who downloaded the movie can play it from disk and stay in
 * the group: nothing about the sync changes, only where that one player reads its bytes.
 *
 * How the player is pointed at the file: jellyfin-web asks the server how to play an item
 * (POST /Items/{id}/PlaybackInfo, an XHR from its SDK). When this browser holds a complete copy,
 * the answer is rewritten into a plain "direct play from this URL" source whose URL is a blob of
 * the copy. jellyfin-web 10.11 then plays it like any direct-play file (no hls.js, no server
 * stream; the server's session shows DirectPlay), and group seeks are plain currentTime sets.
 * The rewritten source must be the "only way to play it" (SupportsDirectStream and
 * SupportsTranscoding false): otherwise supportsDirectPlay() asks /System/Endpoint whether the
 * host is reachable and an out-of-network viewer (Tailscale) falls back to streaming.
 *
 * What gets downloaded is the server's decision for THIS browser: jellyfin-web's own device
 * profile (captured from its PlaybackInfo requests) with its HLS video targets swapped for one
 * progressive mp4. A file the browser plays as is → the original bytes (/Items/{id}/Download,
 * which honours the account's download permission, and resumes with Range). Anything else
 * (2026-10-13: 39 of 43 movies, mkv with AC3/EAC3/DTS/TrueHD) → Jellyfin's own one-file
 * conversion: picture copied, sound to AAC stereo, fragmented mp4, ~80x real time. Through the
 * server's copy cache it resumes from that very file (canResume); straight from Jellyfin it can't,
 * and starts over if interrupted.
 *
 * "Smaller" (the default quality, wp_lc_quality): the same request with a bitrate cap and a width
 * limit, so Jellyfin re-encodes anything well over the cap to 1080p at ~5 Mbps (its VideoToolbox
 * HEVC on server, ~7x real time; HDR comes out SDR). Measured 2026-10-18 (VMAF on five films):
 * 96-97 on most, 93-95 on grainy ones, ~4.4 GB for two hours instead of the original's ~19 GB.
 *
 * Copies are kept in 32 MiB parts (each committed when full — a stop or a closed tab loses at
 * most one part) in this browser's private storage (OPFS) or a folder the viewer picks (Chrome/Edge), and
 * played as one Blob stitched from the part Files (no copy into memory; seeks measured the same
 * as one file). Streaming only (nothing downloads, no copy plays) is per user: per party room (room.js
 * __wpHost.streamOnly(), kept by the server), else per Jellyfin account (/copies/prefs). Per-browser
 * settings: where copies go (wp_lc_store), whether to use them (wp_lc_play), quality (wp_lc_quality), episodes kept ahead (wp_lc_ahead; also while idle,
 * wp_lc_idle; for series streamed in a party too, wp_lc_follow_streamed; alongside a stream that
 * can spare it, wp_lc_stream_share), what goes once watched
 * (wp_lc_clean for episodes, wp_lc_movie_days for movies).
 * Several tabs share one index file (mergeIndex). On unless the server's config.json says partyCopies false (/admin). Spike + measurements:
 * 2026-10-13 (tests/e2e_syncplay/localcopy.js). ES5 only.
 *
 * Party rooms only since 2026-12-07 (user: "I don't think we should download things in Jellyfin at
 * all"; that afternoon a paused movie on a plain Jellyfin page had downloaded three episodes of a show
 * being watched in a room). On a jellyfin-web page this module only notes what plays (nowItem, for the
 * overlay and stall telemetry): st.enabled stays false, so nothing downloads or plays from a copy, and
 * the copies such a page saved before are deleted at its start (dropPageCopies). The jellyfin-web-only
 * paths below (the details page button, idle and next-episode downloads, the account's Streaming only,
 * copies over SyncPlay) are not reached from then on. */
(function () {
  'use strict';

  // bytes per committed part: a stopped or cut-off download keeps every committed part and resumes
  // after the last, so this is what a stop can cost (256 MiB until 2026-10-28: most of an episode)
  var PART = 32 * 1024 * 1024;
  var FLUSH = 4 * 1024 * 1024; // write to disk in chunks of this size
  var PI_RE = /\/Items\/([0-9a-f]{32})\/PlaybackInfo(\?|$)/i;
  // a TranscodeReason that means the PICTURE is re-encoded (not just repackaged); over a
  // Smaller cap, Jellyfin gives ContainerBitrateExceedsLimit alone
  var VIDEO_REASON = /^(Video|RefFrames|Anamorphic|Interlaced|ContainerBitrate)/;
  // Smaller: the cap (the whole file's bitrate: Jellyfin keeps 384k of it for sound, so 5e6 is
  // 4.6 Mbps of picture) and the width. A file under SMALL_MIN_OVER x the cap comes down as is:
  // re-encoding it would save under a quarter (the 5.7 Mbps H.264 episodes) and cost quality.
  var SMALL_BPS = 5e6,
    SMALL_WIDTH = 1920,
    SMALL_MIN_OVER = 1.33;

  // ---- pure helpers (node-tested in test-localcopy-logic.js) ----

  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  // jellyfin-web's device profile, with the HLS video target(s) swapped for ONE progressive mp4
  // (same codecs), so the server answers "direct play" or gives a single-file conversion URL.
  // Context must stay Streaming: PlaybackInfo ignores Static transcoding profiles.
  // cap {bps, width} (capFor): Smaller; a codec profile with no codec applies the width to every
  // codec (production 2026-10-18: MaxWidth=1920 on the conversion URL, 4K sources included)
  function downloadProfile(profile, cap) {
    var p = clone(profile || {}),
      tps = p.TranscodingProfiles || [],
      src = null,
      i;
    for (i = 0; i < tps.length; i++)
      if (tps[i].Type === 'Video' && tps[i].Container === 'mp4') {
        src = tps[i];
        break;
      }
    for (i = 0; !src && i < tps.length; i++) if (tps[i].Type === 'Video') src = tps[i];
    src = src || { VideoCodec: 'h264', AudioCodec: 'aac', MaxAudioChannels: '2' };
    p.TranscodingProfiles = tps
      .filter(function (t) {
        return t.Type !== 'Video';
      })
      .concat([
        {
          Container: 'mp4',
          Type: 'Video',
          Context: 'Streaming',
          Protocol: 'http',
          VideoCodec: src.VideoCodec,
          AudioCodec: src.AudioCodec,
          MaxAudioChannels: src.MaxAudioChannels || '2'
        }
      ]);
    p.MaxStreamingBitrate = p.MaxStaticBitrate = cap ? cap.bps : 1e9; // 1e9: never shrink the picture for bitrate
    if (cap)
      p.CodecProfiles = (p.CodecProfiles || []).concat([
        {
          Type: 'Video',
          Conditions: [{ Condition: 'LessThanEqual', Property: 'Width', Value: String(cap.width), IsRequired: false }]
        }
      ]);
    return p;
  }
  // the cap for a download at this quality ('small' | 'full'), or null: none for the original
  // quality, nor for a file (sourceBps: its whole bitrate, 0 = unknown) already near the cap, nor
  // when resuming (a stopped original of it is kept: a capped plan would start over without it)
  function capFor(quality, sourceBps, bps, resuming) {
    if (quality !== 'small' || resuming || (sourceBps && sourceBps <= bps * SMALL_MIN_OVER)) return null;
    return { bps: bps, width: SMALL_WIDTH };
  }

  // A profile for a browser that hasn't played anything yet (nothing captured): what it can
  // decode, per canPlayType. Keeps HEVC to the ranges a browser shows right.
  function fallbackProfile(can) {
    var v = ['h264'].concat(can.hevc ? ['hevc'] : [], can.vp9 ? ['vp9'] : [], can.av1 ? ['av1'] : []).join(',');
    var a = 'aac,mp3,opus,flac',
      dp = [{ Container: 'mp4,m4v', Type: 'Video', VideoCodec: v, AudioCodec: a }];
    if (can.mkv) dp.push({ Container: 'mkv', Type: 'Video', VideoCodec: v, AudioCodec: a });
    dp.push({ Container: 'webm', Type: 'Video', VideoCodec: 'vp8,vp9,av1', AudioCodec: 'vorbis,opus' });
    return {
      MaxStreamingBitrate: 1e9,
      MaxStaticBitrate: 1e9,
      DirectPlayProfiles: dp,
      TranscodingProfiles: [
        {
          Container: 'mp4',
          Type: 'Video',
          Context: 'Streaming',
          Protocol: 'hls',
          VideoCodec: v,
          AudioCodec: 'aac',
          MaxAudioChannels: '2'
        }
      ],
      ContainerProfiles: [],
      ResponseProfiles: [],
      CodecProfiles: [
        {
          Type: 'Video',
          Codec: 'hevc',
          Conditions: [
            {
              Condition: 'EqualsAny',
              Property: 'VideoRangeType',
              IsRequired: false,
              Value: 'SDR|HDR10|HDR10Plus|HLG|DOVIWithHDR10|DOVIWithHDR10Plus|DOVIWithHLG|DOVIWithSDR|DOVIWithEL'
            }
          ]
        }
      ],
      SubtitleProfiles: [
        { Format: 'vtt', Method: 'External' },
        { Format: 'ass', Method: 'External' },
        { Format: 'ssa', Method: 'External' }
      ]
    };
  }

  function query(url) {
    var out = {},
      q = String(url || '').split('?')[1] || '';
    q.split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('='),
        k = i < 0 ? kv : kv.slice(0, i),
        v = i < 0 ? '' : kv.slice(i + 1);
      try {
        out[decodeURIComponent(k)] = decodeURIComponent(v);
      } catch (e) {
        out[k] = v;
      }
    });
    return out;
  }
  // set (or add) query parameters, case-insensitively on the name
  function setParams(url, params) {
    var u = String(url || '');
    Object.keys(params).forEach(function (k) {
      var re = new RegExp('([?&])' + k + '=[^&]*', 'i'),
        v = encodeURIComponent(params[k]);
      u = re.test(u) ? u.replace(re, '$1' + k + '=' + v) : u + (u.indexOf('?') < 0 ? '?' : '&') + k + '=' + v;
    });
    return u;
  }
  function normContainer(c) {
    c = String(c || '').toLowerCase();
    if (/mp4|m4v|mov/.test(c)) return 'mp4';
    if (/webm/.test(c) && !/mkv|matroska/.test(c)) return 'webm';
    if (/mkv|matroska/.test(c)) return 'mkv';
    return c.split(',')[0] || 'mp4';
  }
  function mimeOf(container) {
    return container === 'mkv' ? 'video/x-matroska' : container === 'webm' ? 'video/webm' : 'video/mp4';
  }
  function streamsOf(ms, type) {
    return ((ms && ms.MediaStreams) || []).filter(function (s) {
      return s.Type === type;
    });
  }
  // The track a file played as is sounds like, or null when that isn't known. Chrome plays an MKV's
  // FIRST audio track whatever the default flags say, but an MP4's default-flagged one (two-tone
  // files, Chrome 154, 2026-11-10: Show A S2's dual-audio MKVs, Japanese first and English flagged default,
  // played Japanese under "English"). Known only when the two agree (one track, or none flagged).
  // (A copy of room.js's directSound: test-room-logic.js checks they agree.)
  function directSound(ms) {
    var a = ((ms && ms.MediaStreams) || []).filter(function (s) {
      return s.Type === 'Audio' && !s.IsExternal;
    });
    var d = a.filter(function (s) {
      return s.IsDefault;
    })[0];
    return a.length && (!d || d === a[0]) ? a[0] : null;
  }
  // What an original copy sounds like, for one made before 2026-11-10 (recorded with the default-
  // flagged track): directSound(), else by its container as measured (MKV/WebM: the first; MP4: the
  // default-flagged one).
  function originalSound(ms, container) {
    var t = directSound(ms);
    if (t) return t;
    var a = ((ms && ms.MediaStreams) || []).filter(function (s) {
      return s.Type === 'Audio' && !s.IsExternal;
    });
    if (!a.length) return null;
    return /^(mkv|webm|matroska)/i.test(String(container || ''))
      ? a[0]
      : a.filter(function (s) {
          return s.IsDefault;
        })[0] || a[0];
  }
  // An original copy's record says the track it sounds like (ms: the item's source, from Jellyfin).
  // True if it was put right (it said another).
  function fixOwnSound(rec, ms) {
    if (!rec || rec.kind !== 'original' || !ms || String(ms.Id).toLowerCase() !== String(rec.msId).toLowerCase())
      return false;
    var t = originalSound(ms, rec.container);
    if (!t || (rec.audio && rec.audio.index === t.Index)) return false;
    rec.audio = {
      index: t.Index,
      codec: t.Codec,
      channels: t.Channels || 2,
      lang: t.Language || '',
      name: trackName(byIndex(audioTracks(ms), t.Index))
    };
    return true;
  }
  // a media source's audio tracks: Jellyfin's index, language, label, and pos = the track's place
  // among the FILE's audio streams (ffmpeg -map 0:a:<pos>). Jellyfin numbers an external
  // subtitle first (production Show A: Index 0), so its Index is not ffmpeg's.
  function audioTracks(ms) {
    var pos = 0;
    return streamsOf(ms, 'Audio').map(function (s) {
      var t = {
        index: s.Index,
        lang: s.Language || '',
        title: s.DisplayTitle || s.Title || s.Language || 'Track ' + s.Index,
        codec: s.Codec || '',
        channels: s.Channels || 2,
        isDefault: !!s.IsDefault,
        external: !!s.IsExternal,
        pos: s.IsExternal ? -1 : pos
      };
      if (!s.IsExternal) pos++;
      return t;
    });
  }
  // the track a remembered language picks (the first in it), or null
  function pickAudio(tracks, lang) {
    for (var i = 0; lang && i < tracks.length; i++)
      if (!tracks[i].external && tracks[i].lang === lang) return tracks[i].index;
    return null;
  }
  function byIndex(tracks, index) {
    for (var i = 0; tracks && i < tracks.length; i++) if (tracks[i].index === index) return tracks[i];
    return null;
  }
  // a track's short name: its language in words (jpn -> Japanese), else its label's first part
  function trackName(t) {
    if (!t) return '';
    try {
      var n = t.lang && t.lang !== 'und' && new Intl.DisplayNames(['en'], { type: 'language' }).of(t.lang);
      if (n && n !== t.lang) return n;
    } catch (e) {}
    return String(t.title || '').split(' - ')[0] || t.lang;
  }
  // a language a show's sound can be set to: a code, not "undetermined"
  function realLang(l) {
    return !!l && l !== 'und';
  }
  // the languages a show's episodes have sound in, from Shows/{id}/Episodes?Fields=MediaStreams:
  // {total: episodes with known streams, langs: [{lang, n}], most episodes first}
  function showLangs(eps) {
    var n = {},
      total = 0;
    (eps || []).forEach(function (e) {
      if (e.LocationType === 'Virtual' || !e.MediaStreams) return;
      total++;
      var seen = {};
      e.MediaStreams.forEach(function (s) {
        if (s.Type !== 'Audio' || s.IsExternal || !realLang(s.Language) || seen[s.Language]) return;
        seen[s.Language] = true;
        n[s.Language] = (n[s.Language] || 0) + 1;
      });
    });
    return {
      total: total,
      langs: Object.keys(n)
        .map(function (l) {
          return { lang: l, n: n[l] };
        })
        .sort(function (a, b) {
          return b.n - a.n || (a.lang < b.lang ? -1 : 1);
        })
    };
  }
  // the original's track a copy plays live for the show's language, or null: none set, the copy's
  // own sound (own: rec.audio) already in it, or no track of the file in it
  function showTrack(tracks, lang, own) {
    if (!realLang(lang) || !own || own.lang === lang) return null;
    var i = pickAudio(tracks, lang);
    return i == null ? null : byIndex(tracks, i);
  }

  // What to download, from the server's answer to a downloadProfile() PlaybackInfo.
  // {how:'original'|'convert'|'refuse', url (server path), expected (exact bytes or null),
  //  estimate (bytes or null), container, audio {index, codec, channels} (the one track the copy
  //  plays), reencode (picture re-encoded), cap (the Smaller cap it is re-encoded to, else null),
  //  hdr (an HDR picture that cap makes SDR), reasons, msId, sourceSize, why}. opt.cap: capFor()'s.
  function planDownload(itemId, ms, opt) {
    opt = opt || {};
    if (!ms) return { how: 'refuse', why: 'nosource' };
    var audios = streamsOf(ms, 'Audio'),
      video = streamsOf(ms, 'Video')[0] || null,
      a;
    var secs = (opt.runTicks || ms.RunTimeTicks || 0) / 1e7;
    if (ms.SupportsDirectPlay) {
      // a file sounds like directSound()'s track, whatever the account prefers; mixed: which one isn't
      // known (its first and default-flagged tracks differ), so getPlan converts it instead
      a = directSound(ms);
      return {
        how: 'original',
        url: '/Items/' + itemId + '/Download',
        expected: ms.Size || null,
        estimate: ms.Size || null,
        container: normContainer(ms.Container),
        audio: a ? { index: a.Index, codec: a.Codec, channels: a.Channels || 2, lang: a.Language || '' } : null,
        mixed:
          !a &&
          audios.some(function (s) {
            return !s.IsExternal;
          }),
        audios: audioTracks(ms),
        reencode: false,
        cap: null,
        reasons: [],
        msId: ms.Id,
        sourceSize: ms.Size || null
      };
    }
    if (!ms.TranscodingUrl || ms.TranscodingSubProtocol === 'hls' || /\.m3u8/i.test(ms.TranscodingUrl)) {
      return { how: 'refuse', why: 'noconvert', msId: ms.Id };
    }
    var q = query(ms.TranscodingUrl);
    var reasons = String(q.TranscodeReasons || '')
      .split(',')
      .filter(Boolean);
    // DV with an HDR10/SDR/HLG base layer is copied with the DV part dropped (measured: Sample Film!,
    // DOVIWithHDR10 → HEVC Main 10 PQ, -codec:v copy); only a range with no fallback re-encodes
    var fallback = /^DOVIWith/.test((video && video.VideoRangeType) || '');
    var reencode = reasons.some(function (r) {
      return VIDEO_REASON.test(r) && !(r === 'VideoRangeTypeNotSupported' && fallback);
    });
    var cap = reencode && opt.cap ? opt.cap : null;
    // VideoToolbox makes it SDR even for a browser that says it shows HDR (production 2026-10-18)
    var hdr = !!cap && !!video && !!video.VideoRangeType && video.VideoRangeType !== 'SDR';
    var audioConv = reasons.some(function (r) {
      return /^Audio/.test(r);
    });
    var ai = q.AudioStreamIndex != null && q.AudioStreamIndex !== '' ? +q.AudioStreamIndex : ms.DefaultAudioStreamIndex;
    a =
      audios.filter(function (s) {
        return s.Index === ai;
      })[0] ||
      audios[0] ||
      null;
    var maxCh = +(q.TranscodingMaxAudioChannels || q.MaxAudioChannels || 2);
    // capped, the sound is converted too unless Jellyfin can copy it (its codec asked for, few enough
    // channels): F1's AC3 5.1 came out AAC stereo with ContainerBitrateExceedsLimit the only reason
    if (cap && a && !audioConv) {
      audioConv =
        String(q.AudioCodec || 'aac')
          .toLowerCase()
          .split(',')
          .indexOf(String(a.Codec || '').toLowerCase()) < 0 || (a.Channels || 2) > maxCh;
    }
    var audio = a
      ? {
          index: a.Index,
          codec: audioConv ? String(q.AudioCodec || 'aac').split(',')[0] : a.Codec,
          channels: audioConv ? Math.min(a.Channels || 2, maxCh) : a.Channels || 2,
          lang: a.Language || ''
        }
      : null;
    var abps = audioConv ? 128000 * (audio ? audio.channels : 2) : (a && a.BitRate) || 256000;
    // the video stream's own bitrate, unless the file's minus its audio is lower (an mkv without
    // per-stream tags reports the whole file's bitrate on the video stream)
    var rest =
      (ms.Bitrate || 0) -
      audios.reduce(function (n, s) {
        return n + (s.BitRate || 0);
      }, 0);
    var vbps = Math.min((video && video.BitRate) || Infinity, rest > 0 ? rest : Infinity);
    if (!isFinite(vbps)) vbps = 0;
    if (cap) vbps = Math.min(+q.VideoBitrate || cap.bps, cap.bps); // the encoder's target
    var estimate = (reencode && !cap) || !vbps || !secs ? null : Math.round(((vbps + abps) / 8) * secs);
    var dl = { device: (opt.deviceId || 'wp') + '-wpcopy', session: opt.playSessionId || 'wpcopy' };
    var url = setParams(ms.TranscodingUrl, { DeviceId: dl.device, PlaySessionId: dl.session });
    return {
      how: 'convert',
      url: url,
      expected: null,
      estimate: estimate,
      container: 'mp4',
      audio: audio,
      audios: audioTracks(ms),
      reencode: reencode,
      cap: cap,
      hdr: hdr,
      reasons: reasons,
      msId: ms.Id,
      sourceSize: ms.Size || null,
      dl: dl
    };
  }

  // jellyfin-web's PlaybackInfo answer → "direct play this blob URL" for the copied source.
  // stale: the library file changed since the copy was made (positions may no longer match).
  // opt.keepTracks: the server can play the other tracks live (config.json liveAudio), so every
  // audio track stays offered; opt.audioIndex: the track this playback is on (a live one)
  function rewritePlaybackInfo(pi, rec, url, opt) {
    opt = opt || {};
    var used = false,
      stale = false;
    ((pi && pi.MediaSources) || []).forEach(function (ms) {
      if (ms.Id !== rec.msId) return;
      if (rec.sourceSize && ms.Size && ms.Size !== rec.sourceSize) {
        stale = true;
        return;
      }
      ms.Path = url;
      ms.Protocol = 'Http';
      ms.IsRemote = false;
      ms.Container = rec.container;
      ms.Size = rec.bytes;
      ms.SupportsDirectPlay = true;
      ms.SupportsDirectStream = false; // the "only way to play it": no reachability probe
      ms.SupportsTranscoding = false;
      // jellyfin-web plays Path only when ITS flag says so: a first play sets it after its own
      // reachability check, but a stream change (another audio track) skips that check and,
      // without the flag, builds /Videos/{id}/stream.<container>?Static=true -- streaming the
      // original instead of the copy (seen 2026-10-16, live audio e2e)
      ms.enableDirectPlay = true;
      ms.RequiredHttpHeaders = {};
      delete ms.TranscodingUrl;
      delete ms.TranscodingSubProtocol;
      delete ms.TranscodingContainer;
      if (rec.audio) {
        // The copy has one audio track. Without live audio, offer only it (picking another would
        // only reload the copy); the others are retyped, not removed — jellyfin-web looks streams
        // up by ARRAY POSITION (htmlVideoPlayer: MediaStreams[DefaultSubtitleStreamIndex]), so a
        // removed track shifts the subtitles and a server-chosen subtitle silently never shows.
        ms.MediaStreams = (ms.MediaStreams || []).map(function (s) {
          if (s.Type !== 'Audio') return s;
          var c = clone(s);
          if (s.Index === rec.audio.index) {
            c.Codec = rec.audio.codec;
            c.Channels = rec.audio.channels;
          } else if (!opt.keepTracks) c.Type = 'Data';
          return c;
        });
        ms.DefaultAudioStreamIndex = opt.audioIndex != null ? opt.audioIndex : rec.audio.index;
      }
      used = true;
    });
    return { json: pi, used: used, stale: stale };
  }

  function pad3(n) {
    return ('00' + n).slice(-3);
  }
  function partName(i) {
    return 'part-' + pad3(i) + '.bin';
  }
  // a copy's own: one that came in pieces (local-copy-roll.js settle) keeps their names (rec.pre)
  function recPart(rec, i) {
    return rec.pre ? rec.pre + i : partName(i);
  }
  // the copy's folder name: readable in a folder store, unique by the item id
  function cleanName(n) {
    return String(n || '')
      .replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '');
  }
  function dirName(item) {
    var n =
      item.Type === 'Episode' && item.SeriesName
        ? item.SeriesName +
          ' - S' +
          ('0' + (item.ParentIndexNumber || 0)).slice(-2) +
          'E' +
          ('0' + (item.IndexNumber || 0)).slice(-2) +
          ' - ' +
          (item.Name || '')
        : (item.Name || 'Item') + (item.ProductionYear ? ' (' + item.ProductionYear + ')' : '');
    n = cleanName(n).slice(0, 110);
    return (n || 'Item') + ' [' + String(item.Id).slice(0, 8) + ']';
  }
  // What a copy is: {kind: 'episode'|'movie', seriesId, series, season, episode, title}. Records
  // from before 2026-10-19 carry no type: an episode's folder (dirName) still says it. Anything
  // not recognisably an episode counts as a movie -- kept by default, never swept as an episode.
  var EP_DIR_RE = /^(.+) - S(\d{2,})E(\d{2,}) - (.*) \[[0-9a-f]{8}\]$/;
  function copyMeta(rec) {
    if (rec.type === 'Episode')
      return {
        kind: 'episode',
        seriesId: rec.seriesId || null,
        series: rec.series || '',
        season: rec.season || 0,
        episode: rec.episode || 0,
        title: rec.title || ''
      };
    var m = !rec.type && EP_DIR_RE.exec(rec.dir || '');
    return m
      ? { kind: 'episode', seriesId: null, series: m[1], season: +m[2], episode: +m[3], title: m[4] }
      : { kind: 'movie', title: rec.name || '' };
  }
  // The copies list: movies by name, then series by name -> seasons -> episodes in order. A series
  // is its (folder-safe) name, so an old record (named only by its folder) joins its new ones.
  function groupCopies(recs) {
    var movies = [],
      by = {};
    recs.forEach(function (rec) {
      var m = copyMeta(rec);
      if (m.kind !== 'episode') {
        movies.push(rec);
        return;
      }
      var key = cleanName(m.series).toLowerCase();
      var g = by[key] || (by[key] = { key: key, name: m.series, bytes: 0, count: 0, seasons: {} });
      if (rec.series) g.name = rec.series; // the record's own name over a folder's
      var s = g.seasons[m.season] || (g.seasons[m.season] = { season: m.season, bytes: 0, rows: [] });
      s.rows.push({ rec: rec, episode: m.episode, title: m.title });
      s.bytes += rec.bytes || 0;
      g.bytes += rec.bytes || 0;
      g.count++;
    });
    var byName = function (a, b) {
      return a.localeCompare(b, undefined, { sensitivity: 'base' });
    };
    return {
      movies: movies.sort(function (a, b) {
        return byName(a.name || '', b.name || '');
      }),
      series: Object.keys(by)
        .map(function (k) {
          var g = by[k];
          g.seasons = Object.keys(g.seasons)
            .map(function (n) {
              var s = g.seasons[n];
              s.rows.sort(function (a, b) {
                return a.episode - b.episode;
              });
              return s;
            })
            .sort(function (a, b) {
              return a.season - b.season;
            });
          return g;
        })
        .sort(function (a, b) {
          return byName(a.name, b.name);
        })
    };
  }
  // whether a watched copy is due for deletion: an episode once off screen for graceMs (if clean),
  // a movie once off screen for movieMs (0: movies are kept). An outdated copy (the library file
  // changed: never played again) goes STALE_MS after it was found out.
  var STALE_MS = 2 * 86400000;
  function dueForDrop(rec, now, o) {
    if (rec.stale) return !!rec.staleAt && now - rec.staleAt >= (o.staleMs || STALE_MS);
    if (!rec.watched) return false;
    if (o.roomItems && o.roomItems[rec.itemId]) return false; // a party room is still on it (/copies/rooms)
    var off = now - (rec.seen || rec.watched);
    return copyMeta(rec).kind === 'episode' ? !!o.clean && off >= o.graceMs : o.movieMs > 0 && off >= o.movieMs;
  }
  // Every open tab holds the index in memory and writes it whole, so a save merges with the file
  // instead of overwriting it. base: each copy as this tab last read or wrote it (JSON by id). A copy
  // this tab changed, added or deleted since: this tab's version; any other: the file's (another
  // tab's change, addition or deletion). done (episode copies deleted here: itemId -> when; not
  // fetched again by themselves; -when: cleared, fetched by hand since) and follow (series watched
  // from copies: seriesId -> {name, at, off: no longer, its copies deleted}) keep the latest entry of
  // both -- so an entry is never removed, only overtaken. -> {copies, done, follow, base}: base for
  // what this tab hasn't written yet keeps its old value, so its own changes still count next time.
  // rolls (movies in pieces, local-copy-roll.js) merge the same way, their base under 'roll:' + id.
  function mergeIndex(disk, mem, base) {
    var out = { copies: {}, rolls: {}, done: {}, follow: {}, base: {} };
    [
      ['copies', ''],
      ['rolls', 'roll:']
    ].forEach(function (f) {
      var dc = (disk && disk[f[0]]) || {},
        mc = mem[f[0]] || {},
        ids = {},
        pre = f[1];
      [dc, mc].forEach(function (o) {
        Object.keys(o).forEach(function (k) {
          ids[k] = 1;
        });
      });
      Object.keys(base).forEach(function (k) {
        if (pre ? k.indexOf(pre) === 0 : k.indexOf('roll:') !== 0) ids[k.slice(pre.length)] = 1;
      });
      Object.keys(ids).forEach(function (k) {
        var m = mc[k],
          b = base[pre + k],
          d = dc[k];
        var mine = m ? JSON.stringify(m) !== b : b !== undefined;
        var r = mine ? m : d && m && JSON.stringify(d) === JSON.stringify(m) ? m : d; // (an unchanged copy keeps its object)
        if (r) out[f[0]][k] = r;
        if (mine) {
          if (b !== undefined) out.base[pre + k] = b;
        } else if (d) out.base[pre + k] = JSON.stringify(d);
      });
    });
    var at = function (v) {
      return typeof v === 'number' ? Math.abs(v) : (v && v.at) || 0;
    };
    ['done', 'follow'].forEach(function (f) {
      [disk && disk[f], mem[f]].forEach(function (o) {
        Object.keys(o || {}).forEach(function (k) {
          if (!(k in out[f]) || at(o[k]) > at(out[f][k])) out[f][k] = o[k];
        });
      });
    });
    return out;
  }
  function fmtBytes(n) {
    if (n == null || isNaN(n)) return '?';
    if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e11 ? 0 : 1) + ' GB';
    if (n >= 1e6) return Math.round(n / 1e6) + ' MB';
    return Math.max(0, Math.round(n / 1e3)) + ' KB';
  }
  function fmtRate(bps) {
    return bps >= 1e6 ? +(bps / 1e6).toFixed(1) + ' Mbps' : Math.round(bps / 1e3) + ' kbps';
  }
  function fmtEta(s) {
    if (!(s > 0) || !isFinite(s)) return '';
    if (s < 90) return Math.round(s) + ' s';
    if (s < 5400) return Math.round(s / 60) + ' min';
    return (s / 3600).toFixed(1) + ' h';
  }
  // the record's state for the UI: none | partial | done | stale
  function recState(rec) {
    if (!rec) return 'none';
    if (rec.stale) return 'stale';
    return rec.complete ? 'done' : 'partial';
  }
  // a copy played as far as maxPos (s) of duration (s) counts as watched at pct (0..1)
  function watchedEnough(maxPos, duration, pct) {
    return duration > 0 && maxPos >= duration * pct;
  }
  // the episode after itemId in a Shows/{id}/Episodes?StartItemId= answer (Jellyfin's own order,
  // the current episode first), skipping ones with no file; null at the series' end
  function nextEpisodeOf(items, itemId) {
    return nextEpisodesOf(items, itemId, 1)[0] || null;
  }
  // up to n of them (from itemId itself if inclusive: the Next Up episode is the next to watch)
  function nextEpisodesOf(items, itemId, n, inclusive) {
    var i,
      at = -1,
      out = [];
    for (i = 0; i < (items || []).length; i++)
      if (String(items[i].Id).toLowerCase() === itemId) {
        at = i;
        break;
      }
    if (at < 0) return out;
    for (i = inclusive ? at : at + 1; i < items.length && out.length < n; i++) {
      var it = items[i];
      if (it.LocationType !== 'Virtual' && !(it.MediaSources && !it.MediaSources.length)) out.push(it);
    }
    return out;
  }
  // the plan in a sentence
  function planText(plan) {
    if (!plan) return '';
    if (plan.how === 'refuse') return 'Jellyfin has no single-file version of this for this browser.';
    if (plan.how === 'original') return 'The original file — this browser plays it as is.';
    if (plan.cap)
      return (
        'Smaller: the server re-encodes it to 1080p at ' +
        fmtRate(plan.cap.bps) +
        (plan.hdr ? ', in SDR (the HDR is lost)' : '') +
        ' as it downloads, so it takes longer than a plain copy.'
      );
    if (plan.reencode)
      return "This browser can't play the picture as is, so the server re-encodes it: slower, lower quality, size unknown.";
    var a =
      plan.audio &&
      plan.reasons.some(function (r) {
        return /^Audio/.test(r);
      });
    return a
      ? 'The picture as is; the sound converted to ' +
          String(plan.audio.codec).toUpperCase() +
          ' ' +
          (plan.audio.channels > 2 ? plan.audio.channels + 'ch' : 'stereo') +
          ' so this browser can play it.'
      : 'Repackaged as one MP4 file; picture and sound as is.';
  }

  // Writes a byte stream into committed parts: each full part is closed (committed) and recorded
  // in rec.parts / rec.bytes before onCommit runs. dir is a FileSystemDirectoryHandle (or a fake).
  function PartSink(dir, rec, onCommit, partSize) {
    this.dir = dir;
    this.rec = rec;
    this.onCommit = onCommit;
    this.part = partSize || PART;
    this.buf = [];
    this.bufLen = 0;
    this.partLen = 0;
    this.w = null;
  }
  PartSink.prototype.bytes = function () {
    return this.rec.bytes + this.partLen + this.bufLen;
  };
  PartSink.prototype.writer = function () {
    var self = this;
    if (self.w) return Promise.resolve(self.w);
    return self.dir
      .getFileHandle(partName(self.rec.parts.length), { create: true })
      .then(function (h) {
        return h.createWritable();
      })
      .then(function (w) {
        self.w = w;
        return w;
      });
  };
  PartSink.prototype.flush = function () {
    var self = this;
    if (!self.bufLen) return Promise.resolve();
    var blob = new Blob(self.buf),
      n = self.bufLen;
    self.buf = [];
    self.bufLen = 0;
    return self
      .writer()
      .then(function (w) {
        return w.write(blob);
      })
      .then(function () {
        self.partLen += n;
      });
  };
  PartSink.prototype.commit = function () {
    var self = this;
    return self.flush().then(function () {
      if (!self.w) return null;
      return self.w.close().then(function () {
        self.rec.parts.push(self.partLen);
        self.rec.bytes += self.partLen;
        self.w = null;
        self.partLen = 0;
        return self.onCommit();
      });
    });
  };
  PartSink.prototype.push = function (chunk) {
    var self = this,
      room = self.part - self.partLen - self.bufLen;
    if (chunk.length < room) {
      self.buf.push(chunk);
      self.bufLen += chunk.length;
      return self.bufLen >= FLUSH ? self.flush() : Promise.resolve();
    }
    self.buf.push(chunk.subarray(0, room));
    self.bufLen += room;
    return self.commit().then(function () {
      return chunk.length > room ? self.push(chunk.subarray(room)) : null;
    });
  };
  PartSink.prototype.end = function () {
    return this.partLen || this.bufLen ? this.commit() : Promise.resolve();
  };
  // a cut-off download that can resume: what came down is kept as a (short) last part, so the resume
  // starts after it instead of losing up to a whole part (2026-11-09: ~a minute of a 4 Mbps link)
  PartSink.prototype.keep = function () {
    var self = this;
    return (self.partLen || self.bufLen ? self.commit() : Promise.resolve()).then(null, function () {
      return self.abort();
    });
  };
  PartSink.prototype.abort = function () {
    var w = this.w;
    this.w = null;
    this.buf = [];
    this.bufLen = 0;
    this.partLen = 0;
    return w ? w.abort().catch(function () {}) : Promise.resolve();
  };

  // The details-page button. Deliberately unlike jellyfin-web's own Download (⋯ menu,
  // file_download icon, saves the original to the Downloads folder): the "offline" icon family and
  // a "Party copy" label, so nobody looks for the copy in Downloads.
  // state: none | downloading | partial | done | stale; pct only while downloading (or null)
  function buttonLook(state, pct) {
    var not = " Kept in this browser (or your copies folder), not in Downloads — that is Jellyfin's ⋯ → Download.";
    if (state === 'downloading')
      return {
        icon: 'downloading',
        label: 'Party copy' + (pct != null ? ' ' + pct + '%' : ' …'),
        // the % in the tooltip too: a theme's narrow row can leave the button icon only (fitButton)
        title:
          'Party copy: downloading' + (pct != null ? ' (' + pct + '%)' : '') + ' — click to see progress or stop it.'
      };
    if (state === 'done')
      return {
        icon: 'offline_pin',
        label: 'Party copy ✓',
        title: 'Party copy saved: playing this, alone or in a watch party, uses your copy — nothing streams.' + not
      };
    if (state === 'partial')
      return {
        icon: 'download_for_offline',
        label: 'Party copy · stopped',
        title: 'Party copy stopped part-way — click to resume or delete it.'
      };
    // kept while streaming only: outside a party it's the way back to the dialog (the dock is a party's)
    if (state === 'streamonly')
      return {
        icon: 'cloud',
        label: 'Streaming only',
        title: 'Party copies: streaming only is on, so nothing downloads here and no copy plays — click to change it.'
      };
    if (state === 'stale')
      return {
        icon: 'sync_problem',
        label: 'Party copy · outdated',
        title: "Party copy outdated: the library file changed, so it isn't used — click to download it again."
      };
    return {
      icon: 'download_for_offline',
      label: 'Party copy',
      title:
        'Party copy: download this ahead and play your own copy in watch parties, in sync, with nothing streaming.' +
        not
    };
  }
  // the series (and season) page's button: the show's sound
  function showLook(lang) {
    var nm = realLang(lang) ? trackName({ lang: lang }) : '';
    return {
      icon: 'download_for_offline',
      label: 'Party copies' + (nm ? ' · ' + nm : ''),
      title:
        'Party copies of this show: ' +
        (nm ? 'episodes come with the ' + nm + ' sound' : 'episodes come with the sound the server picks') +
        ' — click to change it.'
    };
  }
  // Some themes make the details buttons a fixed-width bar (Finimalism: ~17em under the poster), and
  // a labelled button there pushes jellyfin-web's own buttons past its edge. True when a shown
  // button ends past the row's right edge (a row that wraps instead never overflows).
  function rowOverflows(row) {
    var right = row.getBoundingClientRect().right;
    for (var i = 0; i < row.children.length; i++) {
      var r = row.children[i].getBoundingClientRect();
      if (r.width > 0 && r.right > right + 1) return true;
    }
    return false;
  }
  // Show just the icon (the title still says it all) when the label would overflow the row.
  // Measured again only when the label or the row changes: jellyfin-web unhides its buttons late.
  function fitButton(row, b) {
    var shown = 0;
    for (var i = 0; i < row.children.length; i++) if (row.children[i].offsetWidth) shown++;
    var key = b.querySelector('.wp-lc-lbl').textContent + '|' + row.clientWidth + '|' + shown;
    if (b.getAttribute('data-fit') === key) return;
    b.setAttribute('data-fit', key);
    b.classList.remove('wp-lc-compact');
    if (rowOverflows(row)) b.classList.add('wp-lc-compact');
  }

  // the conversion URL as the server is told it: without the token Jellyfin may have put in it
  // (the server asks with the viewer's token as a header; a URL ends up in access logs)
  function slotSrc(url) {
    return String(url || '')
      .replace(/([?&])(api_key|ApiKey)=[^&]*&?/gi, '$1')
      .replace(/[?&]$/, '');
  }
  // Someone else holds the server's one conversion slot (watchparty /copies/slot).
  function slotText(busy) {
    var mins = busy && busy.secs >= 60 ? Math.round(busy.secs / 60) : 0;
    return (
      ((busy && busy.user) || 'Someone') +
      ' is converting ' +
      ((busy && busy.name) || 'a movie') +
      ' right now' +
      (mins ? ' (for ' + mins + ' min)' : '') +
      '. The server converts one movie at a time, so this one can start when theirs is done.'
    );
  }

  // A record whose tab died mid-conversion still names its slot booking (rec.lease): the reloaded
  // page frees it now instead of waiting out the server's 90 s TTL, during which the dead booking
  // reads as someone else's and keeps Download off. -> the /copies/slot body, or null; clears it.
  function reloadFree(rec) {
    var lease = rec && rec.lease;
    if (rec) delete rec.lease;
    return typeof lease === 'string' && lease
      ? { op: 'free', lease: lease, outcome: 'stopped', why: 'page reloaded' }
      : null;
  }

  // A download that stopped part-way resumes after its last committed part: an original from
  // Jellyfin's /Download with a Range header; a conversion from the server's copy cache only from
  // that very file (the ver /copies/slot gave: the cache may have fetched it again since, and a
  // conversion run twice is not the same bytes); anything else starts over.
  function canResume(rec) {
    return !!rec && (rec.kind === 'original' || !!rec.ver);
  }
  // A download cut by the network resumes on its own. tries: failures in a row that brought nothing
  // (bytes since the last one start the count again, so a long download over a link that drops every
  // few minutes never runs out); -> the wait before the next try, or -1 to give up.
  var RETRY_TRIES = 8,
    RETRY_MAX_MS = 30000;
  function retryWait(tries) {
    return tries > RETRY_TRIES ? -1 : Math.min(3000 * tries, RETRY_MAX_MS);
  }
  // a failure the network may be to blame for (not a refusal, a full disk, a bad copy)
  function netFailure(e) {
    return !e || !e.code || /^http5/.test(e.code) || e.code === 'stall';
  }

  // A deadline that counts only time the tab is in front: onLate() once `ms` run out while it is.
  // Chrome doesn't load media in a hidden tab that hasn't played any, so the copy check's <video>
  // never answered in a background tab and every check failed as 'probe' though the copy was whole
  // (2026-11-08, bob's room tab). A tab that has played answers hidden too, so the check
  // starts at once either way; run out while hidden -> onWait() (once), then a fresh `ms` from the
  // moment the tab is shown. -> cancel(). tm: { set, clear } (tests).
  function visibleDeadline(doc, ms, onLate, onWait, tm) {
    tm = tm || {
      set: function (f, n) {
        return setTimeout(f, n);
      },
      clear: function (t) {
        clearTimeout(t);
      }
    };
    var t = null,
      onVis = null,
      waited = false;
    function arm() {
      t = tm.set(up, ms);
    }
    function up() {
      t = null;
      if (!doc.hidden) return onLate();
      if (!waited) {
        waited = true;
        if (onWait) onWait();
      }
      onVis = function () {
        if (doc.hidden) return;
        doc.removeEventListener('visibilitychange', onVis);
        onVis = null;
        arm();
      };
      doc.addEventListener('visibilitychange', onVis);
    }
    arm();
    return function cancel() {
      if (t !== null) tm.clear(t);
      if (onVis) doc.removeEventListener('visibilitychange', onVis);
      t = null;
      onVis = null;
    };
  }
  // The server's word for a copy read from its cache, for a tab that can't check the copy itself yet
  // (/copies/index: the server indexed that very file as it fetched it from Jellyfin). j: its answer;
  // rec: the copy here; want: the item's length in seconds (0: not known). True only when it is that
  // file, whole (its closing mfra is in), every byte of it is here and it is the item's length, with
  // the tolerance the tab's own check has. Anything else is "can't say", never "bad": the tab's own
  // check decides then, once it can.
  function cacheVouches(j, rec, want) {
    if (!j || j.ok !== true || j.done !== true || !rec || !rec.ver || j.ver !== rec.ver) return false;
    if (
      j.bad ||
      j.init == null ||
      j.whole !== true ||
      typeof j.secs !== 'number' ||
      j.size !== rec.bytes ||
      !(rec.bytes > 0)
    )
      return false;
    return !want || Math.abs(j.secs - want) <= Math.max(5, want * 0.01);
  }
  // prev: the saved record; plan: what this download is now; ver: the server file's, if from the cache
  function keepPartial(prev, plan, ver) {
    if (!prev || prev.stale || prev.complete || !prev.bytes || prev.kind !== plan.how || prev.msId !== plan.msId)
      return false;
    return plan.how === 'original' || (!!ver && prev.ver === ver);
  }
  // -> where the bytes come from: { url, range: 'bytes=N-' | undefined, from }
  function fetchFrom(rec, url, ver) {
    if (!rec.bytes) return { url: url, from: 0 };
    if (rec.kind === 'original') return { url: url, range: 'bytes=' + rec.bytes + '-', from: rec.bytes };
    if (rec.ver && rec.ver === ver)
      return { url: url + '&from=' + rec.bytes + '&ver=' + encodeURIComponent(ver), from: rec.bytes };
    return { url: url, from: 0 };
  }

  // How far ahead of the picture a live track's (re)start asks for sound, from how long the last
  // answer took (ffmpeg opens the original through Jellyfin first). A start whose sound came after
  // the picture passed it used to restart at once -- ending the ffmpeg still opening, so the next
  // start missed too: 2026-10-26, 7 starts ~0.75 s apart and never a sound. 1.5x + 0.2 s margin.
  var LIVE_LEAD_MIN_S = 0.5,
    LIVE_LEAD_MAX_S = 6;
  function liveLeadFor(tookS) {
    var s = Number(tookS);
    if (!(s >= 0)) return LIVE_LEAD_MIN_S;
    return Math.min(LIVE_LEAD_MAX_S, Math.max(LIVE_LEAD_MIN_S, s * 1.5 + 0.2));
  }

  // Whether streaming item (in a party) makes its series followed -- downloaded ahead while idle like
  // one watched from copies: an episode of a series, unless that series' copies were all deleted
  // (prev.off: this viewer said no to it). 2026-10-29: a viewer streamed a whole season of a show,
  // copies on, and never got one ahead: only a copy played or saved used to follow a series.
  function streamFollows(item, prev) {
    return !!(item && item.Type === 'Episode' && item.SeriesId) && !(prev && prev.off);
  }

  // -- downloading ahead while streaming (wp_lc_stream_share, on by default) --
  // When the stream can spare the connection, judged by the stream's own bank rather than a speed
  // test: bob's measured pipe swung 1.2-10 Mbps within minutes (2026-10-29) while the stream
  // needed 0.7-1.5. Two windows:
  //  tail: the stream holds the rest of the item, so hls.js loads nothing more: full speed. With
  //        the deep-buffer patch's 600 s bank, the last ~10 min of each episode (2026-10-29: every
  //        long quiet stretch in bob's samples was this -- pos + ahead = the runtime).
  //  mid:  a bank too deep for abr-lite to act on (its step-downs all need under 150 s ahead):
  //        starts at startS, stops under stopS, or once the bank keeps falling (mid-item hls.js
  //        tops it up to ~600 s, so a steady fall means the stream isn't keeping up); paced.
  // s: {ahead, toEnd (s of the item past the bank), calmMs (since the stream last started, stalled
  // or seeked out of its bank), fall (s the bank lost over the last minute), sharing} -> {go, mode, why}
  function shareGate(s, p) {
    if (!(s.calmMs >= p.calmMs)) return { go: false, why: 'settling' };
    if (s.toEnd <= p.tailS) return { go: true, mode: 'tail' };
    if (!(s.ahead >= (s.sharing ? p.stopS : p.startS))) return { go: false, why: s.sharing ? 'low' : 'thin' };
    if (s.fall > p.fallS) return { go: false, why: 'falling' };
    return { go: true, mode: 'mid' };
  }
  // the mid window's pace, bits/s: a share of the pipe less what the stream itself takes; the floor
  // while either is unknown (no abr-lite -- an unpatched jellyfin-web -- or no estimate yet)
  function sharePace(pipeBps, contentBps, p) {
    if (!(pipeBps > 0) || !(contentBps > 0)) return p.floorBps;
    return Math.max(p.floorBps, Math.min(p.maxBps, pipeBps * p.frac - contentBps));
  }
  // What the two windows can bring down before each of the next episodes is needed, bytes: the
  // rest of this item (leftS), then each episode before it (runs: their runtimes, s). Per item: its
  // tail (the last capS s -- the deepest bank seen -- at tailBps) and, if a bank that deep reaches
  // the mid window's start, what's left of the item less the calm, at midBps. Counting the whole
  // time left at the pipe instead had the download chase the next episode and never finish one
  // (bob's numbers: ~355 MB arrives in a 24-min episode, a copy is 430-740 MB).
  // -> budgets[k], for runs[k] (null: tailBps unknown -- try it)
  function shareBudget(leftS, runs, o) {
    if (!(o.tailBps > 0))
      return runs.map(function () {
        return null;
      });
    var item = function (t) {
      var tail = Math.min(t, o.capS),
        mid = o.capS >= o.startS ? Math.max(0, t - o.capS - o.calmS) : 0;
      return (tail * o.tailBps + mid * (o.midBps || 0)) / 8;
    };
    var got = item(leftS);
    return runs.map(function (t) {
      var b = got;
      got += item(t);
      return b;
    });
  }
  // Identical copy in abr-lite.js and stall-telemetry.js (test-abr-logic.js checks they agree).
  function bufferAhead(buffered, t) {
    try {
      for (var i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= t + 0.25 && t < buffered.end(i)) return Math.max(0, buffered.end(i) - t);
      }
    } catch (e) {}
    return 0;
  }

  // -- the party room's player: whether a whole copy plays, and if not why (the `reason` of its play row) --
  // o: {enabled (null until config.json answers), idx (the index is read), streamOnly, playOff, rec,
  //     downloading, deleted (by hand here), gaveUp (tried out), listed (on the room's list)}. '': it can
  function copyWhy(o) {
    if (o.enabled === false) return 'off';
    if (!o.enabled || !o.idx) return 'not-ready';
    if (o.streamOnly) return 'streaming-only';
    if (o.playOff) return 'play-off';
    var state = recState(o.rec);
    if (state === 'done') return '';
    if (o.downloading) return 'downloading';
    if (state !== 'none') return state; // (stale, partial)
    return o.deleted ? 'deleted-here' : o.gaveUp ? 'gave-up' : o.listed ? 'queued' : 'not-listed';
  }
  // What changed about the file a copy was made of, by its PlaybackInfo source: 'size' (the file itself:
  // the same test rewritePlaybackInfo does, stale), 'id' (another source of the item: only not this
  // copy's), '' (nothing)
  function sourceDiff(rec, ms) {
    if (String(ms.Id).toLowerCase() !== String(rec.msId).toLowerCase()) return 'id';
    return rec.sourceSize && ms.Size && ms.Size !== rec.sourceSize ? 'size' : '';
  }
  // whether a copy plays the sound asked for (want: a track's index; null or negative: none asked for).
  // What it plays is its own track, not Jellyfin's default: a show's sound can be set to another
  function soundFits(rec, ms, want) {
    return want == null || want < 0 || want === (rec.audio ? rec.audio.index : ms.DefaultAudioStreamIndex);
  }
  // a copy that can't be read is lost only if a part is the wrong size or isn't there: anything else
  // (the folder's permission, a busy disk) may pass, and a stale copy is deleted in 2 days
  function copyGone(e) {
    return !!e && (e.code === 'damaged' || e.name === 'NotFoundError');
  }
  // What roomTick serves now: the episodes on the list before its movies, whose first window can be the
  // whole movie at the default budget and would starve them. wanted(ep): autoFetch would fetch it.
  function roomOrder(eps, movies, wanted) {
    return eps.some(wanted) ? 'eps' : movies.length ? 'movies' : '';
  }

  // -- why a download was cut (the copy row's `cuts`; 2026-11-10: 37 retries in one download and no
  // word on what ended each) --
  // What ended one attempt: 'stall' (ours: no bytes for STALL_MS), 'http503', or where the attempt was
  // when the browser's error came -- 'connect' (no answer yet), 'body' (the answer broke off), 'write'
  // (saving a chunk: the disk, not the network) -- with the error's name when it says more than the
  // plain network TypeError.
  function cutKind(e, phase) {
    var code = e && typeof e.code === 'string' ? e.code : '';
    if (code === 'stall' || /^http\d/.test(code)) return code;
    var name =
      e && e.name && e.name !== 'TypeError' && e.name !== 'Error'
        ? '/' +
          String(e.name)
            .replace(/[^A-Za-z]/g, '')
            .slice(0, 20)
        : '';
    return (phase || 'connect') + name;
  }
  // How this server's own connection was when asked right after a cut, from the request's Resource
  // Timing entry: 'n' a new one had to be opened (the browser had dropped that one too: Chrome closes
  // every HTTP/2 connection when the OS reports a network change), 'r' the old one was reused (only
  // the download's went), '' the entry doesn't say (no timing across origins, an old browser).
  // (stall-telemetry.js has a copy for its probe: keep them the same.)
  function connKind(entry) {
    if (!entry || !(entry.connectEnd > 0)) return '';
    return entry.connectEnd > entry.connectStart ? 'n' : 'r';
  }
  // The cuts of one download run, "t+ran:kind:MB:flags;…": seconds into the run, seconds the attempt
  // lasted, cutKind, MB it saved, and flags -- h the tab was hidden, o the browser said offline, e an
  // online/offline event in the seconds before, then connKind's letter or x (this server didn't
  // answer either: the link was down). The first CUTS_MAX only; `retries` counts them all.
  var CUTS_MAX = 30;
  function cutsNote(cuts) {
    return (cuts || [])
      .map(function (c) {
        return (
          Math.round(c.t / 1000) +
          '+' +
          Math.round(c.ran / 1000) +
          ':' +
          c.kind +
          ':' +
          Math.round(c.got / 1e5) / 10 +
          ':' +
          (c.hidden ? 'h' : '') +
          (c.offline ? 'o' : '') +
          (c.net ? 'e' : '') +
          (c.conn || '')
        );
      })
      .join(';');
  }

  // A `storage` row's sizes, MB (storageReport). est: navigator.storage.estimate()'s; a folder store's
  // copies are outside it, so there only the budget limits them.
  function storageRow(est, copies, budget, store) {
    var mb = function (b) {
      return b == null ? null : Math.round(b / 1e6);
    };
    var quota = est && est.quota > 0 ? est.quota : null,
      used = est && est.usage >= 0 ? est.usage : null;
    var free = quota != null && used != null ? Math.max(0, quota - used) : null,
      left = Math.max(0, budget - copies);
    if (store !== 'folder' && free != null) left = Math.min(left, free);
    return {
      quotaMb: mb(quota),
      usedMb: mb(used),
      freeMb: mb(free),
      copiesMb: mb(copies),
      budgetMb: mb(budget),
      leftMb: mb(left)
    };
  }
  // What a browser holds, for its `copies` row: counts, MB, and each copy as "label:state:MB[:w]"
  // (state d done, p partial, s stale, r a movie in pieces; w marked watched), oldest first, as many
  // whole entries as fit in max chars. copies/rolls: the index's records.
  function copyLabel(rec) {
    var m = copyMeta(rec);
    if (m.kind === 'episode')
      return (m.series ? String(m.series).slice(0, 14) + ' ' : '') + 'S' + m.season + 'E' + m.episode;
    return String(m.title || rec.name || '?').slice(0, 24);
  }
  function heldSummary(copies, rolls, max) {
    var out = { copies: 0, complete: 0, partials: 0, stales: 0, watchedN: 0, rolls: 0, bytes: 0, held: '' };
    var rows = [],
      mb = function (b) {
        return Math.round((b || 0) / 1e6);
      };
    Object.keys(copies || {}).forEach(function (k) {
      var r = copies[k],
        state = recState(r);
      out.copies++;
      out.bytes += r.bytes || 0;
      if (state === 'done') out.complete++;
      else if (state === 'stale') out.stales++;
      else out.partials++;
      if (r.watched) out.watchedN++;
      rows.push({
        at: r.added || r.done || 0,
        s: copyLabel(r).replace(/[:;]/g, ' ') + ':' + state.charAt(0) + ':' + mb(r.bytes) + (r.watched ? ':w' : '')
      });
    });
    Object.keys(rolls || {}).forEach(function (k) {
      var r = rolls[k],
        b = r.init || 0,
        p = r.parts || {};
      Object.keys(p).forEach(function (i) {
        b += p[i] || 0;
      });
      out.rolls++;
      out.bytes += b;
      rows.push({
        at: r.at || 0,
        s:
          String(r.name || '?')
            .slice(0, 24)
            .replace(/[:;]/g, ' ') +
          ':r:' +
          mb(b)
      });
    });
    rows.sort(function (a, b) {
      return a.at - b.at;
    });
    var parts = [],
      len = 0,
      cap = max || 1400;
    for (var i = 0; i < rows.length; i++) {
      if (len + rows[i].s.length + 1 > cap) {
        parts.push('+' + (rows.length - i));
        break;
      }
      parts.push(rows[i].s);
      len += rows[i].s.length + 1;
    }
    out.held = parts.join(';');
    return out;
  }

  var helpers = {
    copyWhy: copyWhy,
    heldSummary: heldSummary,
    copyLabel: copyLabel,
    sourceDiff: sourceDiff,
    soundFits: soundFits,
    copyGone: copyGone,
    roomOrder: roomOrder,
    cutKind: cutKind,
    connKind: connKind,
    cutsNote: cutsNote,
    CUTS_MAX: CUTS_MAX,
    downloadProfile: downloadProfile,
    streamFollows: streamFollows,
    shareGate: shareGate,
    sharePace: sharePace,
    shareBudget: shareBudget,
    bufferAhead: bufferAhead,
    reloadFree: reloadFree,
    capFor: capFor,
    SMALL_BPS: SMALL_BPS,
    fmtRate: fmtRate,
    liveLeadFor: liveLeadFor,
    canResume: canResume,
    retryWait: retryWait,
    netFailure: netFailure,
    RETRY_TRIES: RETRY_TRIES,
    visibleDeadline: visibleDeadline,
    cacheVouches: cacheVouches,
    keepPartial: keepPartial,
    fetchFrom: fetchFrom,
    PART_SIZE: PART,
    fallbackProfile: fallbackProfile,
    query: query,
    setParams: setParams,
    normContainer: normContainer,
    mimeOf: mimeOf,
    planDownload: planDownload,
    rewritePlaybackInfo: rewritePlaybackInfo,
    freshSession: freshSession,
    storageRow: storageRow,
    partName: partName,
    dirName: dirName,
    fmtBytes: fmtBytes,
    fmtEta: fmtEta,
    recState: recState,
    planText: planText,
    buttonLook: buttonLook,
    slotText: slotText,
    nextEpisodeOf: nextEpisodeOf,
    nextEpisodesOf: nextEpisodesOf,
    watchedEnough: watchedEnough,
    copyMeta: copyMeta,
    groupCopies: groupCopies,
    dueForDrop: dueForDrop,
    STALE_MS: STALE_MS,
    mergeIndex: mergeIndex,
    audioTracks: audioTracks,
    pickAudio: pickAudio,
    trackName: trackName,
    byIndex: byIndex,
    showLangs: showLangs,
    showTrack: showTrack,
    showLook: showLook,
    rowOverflows: rowOverflows,
    fitButton: fitButton,
    PartSink: PartSink,
    PART: PART,
    slotSrc: slotSrc
  };
  helpers.directSound = directSound;
  helpers.originalSound = originalSound;
  helpers.fixOwnSound = fixOwnSound;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = helpers;
  }
  if (typeof window === 'undefined') return; // node import stops here
  if (window.__wpLcStarted) return;
  window.__wpLcStarted = true;

  // ---- browser half ----
  // The manager dialog is a part of this file, local-copy-dialog.js, loaded beside it at its first
  // open; they share window.__wpLocalCopyApp (LC). part(name) loads one once.
  var LC = (window.__wpLocalCopyApp = {});
  var partLoads = {};
  function part(name) {
    if (!partLoads[name])
      partLoads[name] = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = BASE + '/local-copy-' + name + '.js';
        s.onload = function () {
          if (LC.parts && LC.parts[name]) resolve();
          else reject(new Error(name));
        };
        s.onerror = function () {
          reject(new Error(name));
        };
        (document.head || document.documentElement).appendChild(s);
      });
    partLoads[name].then(null, function () {
      delete partLoads[name];
    }); // (a later open tries again)
    return partLoads[name];
  }
  function ownScriptBase() {
    try {
      var s = document.currentScript,
        src = (s && s.src) || '';
      if (!src) {
        var all = document.querySelectorAll('script[src]');
        for (var i = 0; i < all.length; i++) {
          if (/local-copy\.js(\?|$)/.test(all[i].src)) {
            src = all[i].src;
            break;
          }
        }
      }
      return src ? src.replace(/\/[^\/]*(\?.*)?$/, '') : '';
    } catch (e) {
      return '';
    }
  }
  var BASE = (window.__WATCHPARTY_BASE || ownScriptBase() || '').replace(/\/+$/, '');
  // a party room's setting is that room's alone (room.js keeps it); anything else, this browser's
  function ofRoom(k) {
    var h = window.__wpHost;
    return h && h.kind === 'room' && h.roomSetting && h.roomSetting(k) ? h : null;
  }
  function pref(k, d) {
    var h = ofRoom(k);
    if (h) return h.pref(k, d);
    try {
      var v = localStorage.getItem(k);
      return v === null ? d : v;
    } catch (e) {
      return d;
    }
  }
  function setPref(k, v) {
    var h = ofRoom(k);
    if (h) {
      h.setPref(k, v);
      return;
    }
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }
  function storeKind() {
    return pref('wp_lc_store', 'browser') === 'folder' ? 'folder' : 'browser';
  }
  // Streaming only (off by default): no download of any kind starts (by hand, ahead, idle, alongside a
  // stream, the room's list), no series is followed, and no copy plays. The other settings are left as
  // they were, for when it's turned off; copies already saved stay listed. Each user's own choice: in a
  // party room, for that room (room.js; not known until it has joined: nothing starts till then);
  // elsewhere, for their Jellyfin account (the server's answer; this browser's last one until it comes).
  function streamOnly() {
    if (inRoom()) {
      var h = host(),
        v = h.streamOnly ? h.streamOnly() : false;
      return v === undefined || !!v;
    }
    return userPref.on != null ? userPref.on : pref(soKey(), 'off') === 'on';
  }
  function setStreamOnly(on) {
    if (inRoom()) {
      if (host().setStreamOnly) host().setStreamOnly(on);
    } // (room.js calls prefChanged)
    else {
      userPref.on = on;
      setPref(soKey(), on ? 'on' : 'off');
      postPref(on);
      prefChanged();
    }
  }
  function prefChanged() {
    if (streamOnly()) {
      stop('stream-only');
      if (room) {
        clearTimeout(room.waitT);
        room.waitT = null;
        room.waited = false;
      }
    }
    share.retryAt = 0;
    emit();
  }
  // the account's choice: asked of the server at start, when the dialog opens, when the tab comes back,
  // and before an automatic download (at most every PREF_AGE_MS); kept here per account (soKey)
  var PREF_AGE_MS = 60000,
    userPref = { on: null, at: 0, ask: null };
  function soKey() {
    var a = api(),
      id = a && a.getCurrentUserId ? a.getCurrentUserId() : '';
    return 'wp_lc_stream_only' + (id ? ':' + id : '');
  }
  function userName() {
    var a = api();
    return (a && a._currentUser && a._currentUser.Name) || '';
  } // (only with Jellyfin checks off)
  function postPref(on) {
    var body = { token: token(), user: userName() };
    if (on != null) body.streamOnly = on;
    return fetch(BASE + '/copies/prefs', { method: 'POST', body: JSON.stringify(body), cache: 'no-store' })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(
        function (j) {
          if (!j || !j.ok) return;
          userPref.at = Date.now();
          // never chosen on the server: this browser's choice from before it was per account (wp_lc_stream_only) seeds it
          if (!j.set && on == null && pref('wp_lc_stream_only', 'off') === 'on') {
            try {
              localStorage.removeItem('wp_lc_stream_only');
            } catch (e) {} // (once: not another account's)
            setStreamOnly(true);
            return;
          }
          var was = streamOnly();
          userPref.on = !!j.streamOnly;
          setPref(soKey(), userPref.on ? 'on' : 'off');
          if (streamOnly() !== was) prefChanged();
        },
        function () {}
      );
  }
  function syncPref(maxAge) {
    if (inRoom() || !st.enabled || !token()) return resolved();
    if (Date.now() - userPref.at < (maxAge == null ? 0 : maxAge)) return resolved();
    if (!userPref.ask)
      userPref.ask = postPref(null).then(function () {
        userPref.ask = null;
      });
    return userPref.ask;
  }
  function playCopies() {
    return !streamOnly() && pref('wp_lc_play', 'copy') !== 'stream';
  }
  // smaller parts for tests only (localcopy.js resumes a 62 MB movie mid-way)
  function partSize() {
    var n = +pref('wp_lc_partsize', 0);
    return n >= 1048576 ? n : PART;
  }
  function quality() {
    return pref('wp_lc_quality', 'small') === 'full' ? 'full' : 'small';
  }
  // episodes kept downloaded ahead (wp_lc_ahead 0-9; before 2026-10-19 wp_lc_next=off meant none).
  // 2 by default since 2026-10-28: on a ~5 Mbps link one copy takes most of an episode to come down,
  // so with only the next one kept, any slow spell meant streaming it
  var AHEAD_DEFAULT = 2;
  function ahead() {
    return streamOnly() ? 0 : aheadSet();
  }
  function aheadSet() {
    // (the setting itself, for the dialog)
    var v = pref('wp_lc_ahead', '');
    if (v === '') return pref('wp_lc_next', 'on') === 'off' ? 0 : AHEAD_DEFAULT;
    var n = Math.floor(+v);
    return n >= 0 && n <= 9 ? n : AHEAD_DEFAULT;
  }
  function idleOn() {
    return pref('wp_lc_idle', 'on') !== 'off';
  }
  // series streamed in a party are followed too (wp_lc_follow_streamed, on by default; followStreamed)
  function followStreamedOn() {
    return pref('wp_lc_follow_streamed', 'on') !== 'off';
  }
  // also while streaming, when the stream can spare it (wp_lc_stream_share, on by default since
  // 2026-11-14; shareTick). Off, a viewer who streamed one episode only got the next during pauses,
  // so streamed that one too and never caught up (bob, Show A S2E9/E10: each copy cut by the play).
  // room.js reads the same pref for its checkbox: keep the default the same there.
  function shareOn() {
    return pref('wp_lc_stream_share', 'on') !== 'off';
  }
  // What party copies may use (wp_lc_budget_gb, the copies dialog and the room's panel; 10 GB by
  // default): all of this browser's, every party room's together (shared browser storage). A movie held in pieces (local-copy-roll.js) keeps as much of itself
  // as the rest leaves, and downloading ahead stops short of it once the viewer has picked a size. Never more than ~80% of what the
  // browser lets this site keep (navigator.storage.estimate, a folder store aside).
  var BUDGET_GB_DEFAULT = 10,
    quota = { at: 0, bytes: 0 };
  function budgetSet() {
    var g = +pref('wp_lc_budget_gb', BUDGET_GB_DEFAULT);
    return g > 0 && g <= 100000 ? g : BUDGET_GB_DEFAULT;
  }
  function budget() {
    var b = budgetSet() * 1073741824,
      now = Date.now();
    if (storeKind() === 'browser' && navigator.storage && navigator.storage.estimate && now - quota.at > 60000) {
      quota.at = now;
      navigator.storage.estimate().then(
        function (e) {
          quota.bytes = e && e.quota ? e.quota * 0.8 : 0;
        },
        function () {}
      );
    }
    return storeKind() === 'browser' && quota.bytes > 0 ? Math.min(b, quota.bytes) : b;
  }
  // bytes the copies here hold: whole ones (as far as they got) and movies in pieces
  function usedBytes() {
    var t = 0;
    if (st.idx)
      Object.keys(st.idx.copies).forEach(function (k) {
        var r = st.idx.copies[k];
        t += st.job && st.job.itemId === k && st.job.sink ? st.job.sink.bytes() : r.bytes || 0;
      });
    return t + rollHeld();
  }
  // the budget changed (its controls): what didn't fit before is tried again
  function budgetChanged() {
    next.tries = {};
    idle.hardAt = 0;
    if (LC.rollForget) LC.rollForget();
    emit();
  }
  // bytes the movies in pieces hold (idx.rolls: local-copy-roll.js), whether or not that part is loaded
  function rollHeld() {
    var t = 0,
      r = (st.idx && st.idx.rolls) || {};
    Object.keys(r).forEach(function (k) {
      t += rollBytes(r[k]);
    });
    return t;
  }
  function rollBytes(roll) {
    var t = roll.init || 0,
      p = roll.parts || {};
    Object.keys(p).forEach(function (i) {
      t += p[i] || 0;
    });
    return t;
  }
  // a movie in pieces deleted (the copies dialog): its parts, its record
  function removeRoll(itemId) {
    var id = String(itemId || '').toLowerCase(),
      r = st.idx && st.idx.rolls && st.idx.rolls[id];
    var rec = r ? { itemId: id, name: r.name || '', bytes: rollBytes(r) } : null;
    return part('roll')
      .then(function () {
        return LC.rollRemove(itemId);
      })
      .then(function () {
        if (rec) copyEvent('deleted', rec, 'hand');
      });
  }
  // a movie in pieces' folder: its own, beside a whole copy of it (OWN_DIR_RE: swept if orphaned)
  // (not the one a whole copy of it has kept from when it came in pieces: that one goes with the copy)
  function rollDir(item) {
    var d = dirName(item),
      c = st.idx && st.idx.copies[String(item.Id).toLowerCase()],
      mk = function (t) {
        return d.replace(/ \[([0-9a-f]{8})\]$/, ' (' + t + ') [$1]');
      };
    return c && c.dir === mk('in pieces') ? mk('in pieces 2') : mk('in pieces');
  }
  // watched movies: deleted after wp_lc_movie_days (0, the default: kept); wp_lc_movie_ms for tests
  function movieMs() {
    var t = +pref('wp_lc_movie_ms', 0);
    if (t > 0) return t;
    var d = +pref('wp_lc_movie_days', 0);
    return d > 0 ? d * 86400000 : 0;
  }
  // a lower Smaller cap for tests only (the throwaway's movies are ~1 Mbps)
  function smallBps() {
    var n = +pref('wp_lc_cap', 0);
    return n >= 1e5 ? n : SMALL_BPS;
  }
  // The page this runs in (window.__wpHost: room.js or the overlay sets it before loading this; read
  // at call time, see chat-overlay.js). None (a harness): jellyfin-web's ApiClient, and no party.
  var NO_HOST = {
    kind: 'jellyfin',
    group: function () {
      return null;
    },
    apiClient: function () {
      return window.ApiClient || null;
    },
    nowItem: function () {
      return undefined;
    },
    stream: function () {
      return null;
    }
  };
  function host() {
    return window.__wpHost || NO_HOST;
  }
  function api() {
    return host().apiClient() || null;
  }
  function inRoom() {
    return host().kind === 'room';
  }
  function partyGroup() {
    try {
      return host().group() || null;
    } catch (e) {
      return null;
    }
  }
  function err(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }
  function resolved(v) {
    return Promise.resolve(v);
  }

  var st = {
    enabled: null, // null until config.json answers
    idx: null, // { v, copies: { itemId: rec } } of the current store, or null
    idxErr: null, // why the store can't be read (permission, unsupported)
    job: null, // the download in progress
    urls: {}, // itemId → { url, sig } blob URLs for playback
    plans: {}, // itemId → plan (or {how:'refuse', ...}); cleared on download
    items: {}, // itemId → item (details page)
    itemAsk: {}, // itemId → a lookup was started
    lastItem: null, // the item jellyfin-web last asked PlaybackInfo for
    playing: null, // itemId currently playing from a copy
    served: null, // { itemId, index } the sound track the last copy served was said to be on
    liveAudio: false, // the server plays other tracks live beside a copy (config.json)
    live: null, // the live track playing now (see liveArm)
    tickets: {}, // itemId -> { t, exp } for /copies/audio
    shows: {}, // seriesId -> showLangs() of its episodes (the series page's Sound menu)
    watch: null, // { id, url, max, dur, miss, episode } the copy on screen, how far it got
    slot: null, // { at, v } the server's conversion slot as last seen (GET /copies/slot)
    note: '' // a one-off message for the manager
  };
  window.__WP_LC_TEST__ = { helpers: helpers, st: st };

  // -- the PlaybackInfo hook: installed at once, decides per request once ready --
  var RT = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText');
  var RESP = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'response');
  var nOpen = XMLHttpRequest.prototype.open,
    nSend = XMLHttpRequest.prototype.send;
  var readyResolve,
    ready = new Promise(function (r) {
      readyResolve = r;
    });
  setTimeout(function () {
    readyResolve();
  }, 4000); // never hold playback up for long
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__wpLcUrl = String(u || '');
    return nOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    var xhr = this,
      args = arguments,
      m = PI_RE.exec(xhr.__wpLcUrl || '');
    if (m) notePlayed(m[1].toLowerCase(), body);
    if (!m || st.enabled === false || !inRoom()) return nSend.apply(xhr, args); // (a Jellyfin page: no copies, never held up)
    var go = function () {
      try {
        nSend.apply(xhr, args);
      } catch (e) {}
    }; // (aborted meanwhile: nothing to send)
    ready
      .then(function () {
        return decide(xhr, m[1].toLowerCase(), body);
      })
      .then(function (copy) {
        if (copy) hookResponse(xhr, copy.rec, copy.url, copy.live, copy.menuPick);
        else streaming(body);
        go();
        if (!copy) followStreamed(m[1].toLowerCase(), body); // (after go: never holds the request up)
      }, go);
  };

  // What's playing, for the chat's episode label and stall telemetry (nowItem: the jellyfin-web host's), with
  // party copies on or off: the item jellyfin-web last asked PlaybackInfo for to play, while its
  // player shows a video. Without the patched jellyfin-web's __jfPM (a copy, a direct play, a
  // reload) both used to ask /Sessions every minute, and a playing session there is ~670 KB;
  // this asks for the item once (getItem's cache).
  var nowPlayed = null;
  function notePlayed(itemId, body) {
    try {
      if (body && JSON.parse(body).IsPlayback === false) return;
    } catch (e) {}
    nowPlayed = itemId;
    waitApi(function () {
      getItem(itemId).then(null, function () {});
    });
  }
  function playerVideo() {
    var vs = document.querySelectorAll('video');
    for (var i = 0; i < vs.length; i++) {
      if (!vs[i].srcObject && (vs[i].currentSrc || vs[i].src) && !vs[i].closest('.wp-panel, .wp-float')) return vs[i];
    }
    return null;
  }
  function nowItem() {
    return nowPlayed && st.items[nowPlayed] && st.items[nowPlayed].Id && playerVideo() ? st.items[nowPlayed] : null;
  }

  function decide(xhr, itemId, body) {
    if (!st.enabled) return null;
    var req = null;
    try {
      req = JSON.parse(body || 'null');
    } catch (e) {}
    if (req && req.DeviceProfile) saveProfile(req.DeviceProfile);
    var was = st.playing,
      q = query(xhr.__wpLcUrl);
    var want =
      req && req.AudioStreamIndex != null
        ? +req.AudioStreamIndex
        : q.AudioStreamIndex != null && q.AudioStreamIndex !== ''
          ? +q.AudioStreamIndex
          : null;
    st.lastItem = itemId;
    st.playing = null;
    if (!st.idx && st.idxErr === 'permission' && playCopies()) {
      toast('Your copies folder needs permission again — open Party copies to allow it.');
      return null;
    }
    var rec = st.idx && st.idx.copies[itemId];
    if (!playCopies() || !rec || !rec.complete || rec.stale) return null;
    if (req && req.MediaSourceId && String(req.MediaSourceId).toLowerCase() !== String(rec.msId).toLowerCase())
      return null;
    // A pick in jellyfin-web's audio menu: a request naming another track than the one this
    // playback is on, while its copy is on screen here. It becomes the show's sound (hookResponse),
    // and goes live if it isn't the copy's own. (The other tracks requests name are jellyfin-web's:
    // any stream change -- a subtitle burned in -- restates the current one; the details page's Play
    // sends its Audio menu, the server's pick, and its next-track carries the last one over, but
    // by then no video shows this copy.) A re-request on the live track (a rejoin) stays on it;
    // anything else plays the show's sound, live when the copy has another.
    var shown = was === itemId && st.urls[itemId] && videoOn(st.urls[itemId].url);
    var on = st.served && st.served.itemId === itemId ? st.served.index : null;
    var menuPick = rec.audio && shown && want != null && want !== on ? want : null,
      live = null;
    if (st.liveAudio && rec.audio) {
      if (menuPick != null) {
        if (menuPick !== rec.audio.index) live = menuPick;
      } else if (was === itemId && st.live && st.live.itemId === itemId && (want == null || want === st.live.index))
        live = st.live.index;
    }
    return Promise.race([
      copyUrl(rec),
      new Promise(function (r, j) {
        setTimeout(function () {
          j(err('slow'));
        }, 4000);
      })
    ]).then(
      function (url) {
        return { rec: rec, url: url, live: live, menuPick: menuPick };
      },
      function (e) {
        if (e && e.code === 'permission')
          toast('Your copies folder needs permission again — open Party copies to allow it.');
        return null;
      }
    );
  }

  function hookResponse(xhr, rec, url, live, menuPick) {
    var memo,
      done = false;
    function apply(pi) {
      var ms = ((pi && pi.MediaSources) || []).filter(function (m) {
        return m.Id === rec.msId;
      })[0];
      if (fixOwnSound(rec, ms)) saveIndex();
      var tracks = audioTracks(ms),
        key = recLangKey(rec);
      var tr = live != null ? byIndex(tracks, live) : null,
        picked = menuPick != null ? byIndex(tracks, menuPick) : null;
      if (picked && realLang(picked.lang))
        setPref(key, picked.lang); // the show's sound from now on
      else if (menuPick == null && live == null && st.liveAudio) tr = showTrack(tracks, pref(key, ''), rec.audio);
      if (tr && tr.pos < 0) tr = null; // (an external audio file: not in the original)
      var out = rewritePlaybackInfo(pi, rec, url, { keepTracks: st.liveAudio, audioIndex: tr ? tr.index : null });
      if (out.stale) markStale(rec);
      if (out.used) {
        st.playing = rec.itemId;
        st.playingAt = Date.now();
        st.served = { itemId: rec.itemId, index: tr ? tr.index : rec.audio ? rec.audio.index : null }; // the track jellyfin-web is told it's on
        getItem(rec.itemId).then(
          function (item) {
            if (item.Type === 'Episode') {
              follow(item);
              saveIndex();
            }
          },
          function () {}
        );
        toast(
          tr ? 'Your copy, with ' + trackName(tr) + ' live from the server' : 'Playing your downloaded copy',
          'play_arrow'
        );
        emit();
        scheduleNext(rec.itemId);
        if (tr) liveArm(rec, tr, url);
        else liveDisarm();
      } else streaming(null);
      return out.json;
    }
    function text() {
      var raw = RT.get.call(xhr);
      if (xhr.readyState !== 4) return raw;
      if (done) return memo;
      done = true;
      memo = raw;
      if (xhr.status === 200) {
        try {
          memo = JSON.stringify(apply(JSON.parse(raw)));
        } catch (e) {
          memo = raw;
        }
      }
      return memo;
    }
    try {
      Object.defineProperty(xhr, 'responseText', { configurable: true, get: text });
      Object.defineProperty(xhr, 'response', {
        configurable: true,
        get: function () {
          var t = xhr.responseType;
          if (t === '' || t === 'text') return text();
          if (t === 'json' && xhr.readyState === 4 && xhr.status === 200) {
            if (!done) {
              done = true;
              var o = RESP.get.call(xhr);
              try {
                memo = apply(o);
              } catch (e) {
                memo = o;
              }
            }
            return memo;
          }
          return RESP.get.call(xhr);
        }
      });
    } catch (e) {}
  }

  function saveProfile(p) {
    try {
      var s = JSON.stringify(p);
      if (s.length < 200000 && pref('wp_lc_profile', '') !== s) setPref('wp_lc_profile', s);
    } catch (e) {}
  }
  function probeCan() {
    var v = document.createElement('video'),
      c = function (t) {
        try {
          return !!v.canPlayType(t).replace(/no/, '');
        } catch (e) {
          return false;
        }
      };
    return {
      hevc: c('video/mp4; codecs="hvc1.1.6.L120.90"'),
      vp9: c('video/webm; codecs="vp9"'),
      av1: c('video/mp4; codecs="av01.0.08M.08"'),
      mkv: c('video/x-matroska') || c('video/mkv')
    };
  }
  function deviceProfile() {
    try {
      var p = JSON.parse(pref('wp_lc_profile', '') || 'null');
      if (p && p.TranscodingProfiles) return p;
    } catch (e) {}
    return fallbackProfile(probeCan());
  }

  // -- storage: this browser's private storage (OPFS) or a picked folder --
  function idb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('wp-local-copy', 1);
      r.onupgradeneeded = function () {
        r.result.createObjectStore('kv');
      };
      r.onsuccess = function () {
        res(r.result);
      };
      r.onerror = function () {
        rej(r.error);
      };
    });
  }
  function idbDo(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction('kv', mode),
          out = fn(tx.objectStore('kv'));
        tx.oncomplete = function () {
          db.close();
          res(out && 'result' in out ? out.result : undefined);
        };
        tx.onerror = function () {
          db.close();
          rej(tx.error);
        };
      });
    });
  }
  function folderHandle() {
    return idbDo('readonly', function (s) {
      return s.get('folder');
    });
  }
  function supports(kind) {
    return kind === 'folder'
      ? typeof window.showDirectoryPicker === 'function'
      : !!(navigator.storage && navigator.storage.getDirectory);
  }
  // the store's root directory; interactive (a click) may ask for folder permission
  function root(interactive, kind) {
    kind = kind || storeKind();
    if (!supports(kind)) return Promise.reject(err('unsupported'));
    if (kind === 'browser')
      return navigator.storage.getDirectory().then(function (d) {
        return d.getDirectoryHandle('watchparty-copies', { create: true });
      });
    return folderHandle().then(function (h) {
      if (!h) throw err('nofolder');
      return h.queryPermission({ mode: 'readwrite' }).then(function (p) {
        if (p === 'granted') return h;
        if (!interactive) throw err('permission');
        return h.requestPermission({ mode: 'readwrite' }).then(function (p2) {
          if (p2 !== 'granted') throw err('permission');
          return h;
        });
      });
    });
  }
  // strict (a merge): only a missing file is an empty index; anything else unreadable rejects, as
  // an empty one would make every copy look deleted by another tab
  function readIndex(dir, strict) {
    return dir
      .getFileHandle('index.json')
      .then(function (h) {
        return h.getFile();
      })
      .then(function (f) {
        return f.text();
      })
      .then(function (t) {
        var j = JSON.parse(t);
        if (j && j.copies) return j;
        throw err('badindex');
      })
      .then(null, function (e) {
        if (strict && !(e && e.name === 'NotFoundError')) throw e;
        return { v: 1, copies: {} };
      });
  }
  // Other tabs write the same index (mergeIndex): a save reads it first, under a lock all tabs
  // share, and then tells them (BroadcastChannel) so they take it in before their next save.
  var idxWrites = resolved(),
    idxBase = {},
    chan = null;
  function snapBase() {
    idxBase = {};
    Object.keys(st.idx.copies).forEach(function (k) {
      idxBase[k] = JSON.stringify(st.idx.copies[k]);
    });
    Object.keys(st.idx.rolls || {}).forEach(function (k) {
      idxBase['roll:' + k] = JSON.stringify(st.idx.rolls[k]);
    });
  }
  function withLock(name, fn) {
    return navigator.locks && navigator.locks.request ? navigator.locks.request(name, fn) : fn();
  }
  function takeMerged(m) {
    st.idx.copies = m.copies;
    st.idx.done = m.done;
    st.idx.follow = m.follow;
    st.idx.rolls = m.rolls;
    var j = st.job; // a download under way keeps writing to its own record
    if (j && j.rec && m.copies[j.itemId] && m.copies[j.itemId] !== j.rec) m.copies[j.itemId] = j.rec;
    var r = LC.liveRoll && LC.liveRoll(); // (and so does the movie held in pieces now)
    if (r && m.rolls[r.itemId] !== r) m.rolls[r.itemId] = r;
    Object.keys(st.idx.done).forEach(function (k) {
      if (Date.now() - Math.abs(st.idx.done[k]) > 180 * 86400000) delete st.idx.done[k];
    });
  }
  function saveIndex() {
    var kind = storeKind();
    idxWrites = idxWrites
      .then(function () {
        if (!st.idx) return;
        return withLock('wp-lc-index', function () {
          return root(false, kind).then(function (dir) {
            return readIndex(dir, true)
              .then(null, function () {
                return null;
              })
              .then(function (disk) {
                if (!st.idx || storeKind() !== kind) return; // (switched stores meanwhile)
                if (disk) takeMerged(mergeIndex(disk, st.idx, idxBase)); // (unreadable: this tab's index, as is)
                snapBase();
                var snap = JSON.stringify(st.idx);
                return dir
                  .getFileHandle('index.json', { create: true })
                  .then(function (h) {
                    return h.createWritable();
                  })
                  .then(function (w) {
                    return w.write(snap).then(function () {
                      return w.close();
                    });
                  })
                  .then(function () {
                    tell({ idx: kind });
                  });
              });
          });
        });
      })
      .catch(function () {});
    return idxWrites;
  }
  // another tab saved: take its changes in (this tab's own unsaved ones stay its own)
  function refreshIndex() {
    var kind = storeKind();
    idxWrites = idxWrites
      .then(function () {
        if (!st.idx) return;
        return root(false, kind)
          .then(function (dir) {
            return readIndex(dir, true);
          })
          .then(function (disk) {
            if (!st.idx || storeKind() !== kind) return;
            var m = mergeIndex(disk, st.idx, idxBase);
            takeMerged(m);
            idxBase = m.base;
            Object.keys(st.urls).forEach(function (k) {
              if (!st.idx.copies[k]) revoke(k);
            });
            emit();
          });
      })
      .catch(function () {});
    return idxWrites;
  }
  function tell(msg) {
    try {
      if (chan) chan.postMessage(msg);
    } catch (e) {}
  }
  function heard(msg) {
    if (!msg) return;
    if (msg.idx && msg.idx === storeKind()) refreshIndex();
    if (msg.streaming) {
      // another tab streams: give it the bandwidth too
      idle.streamAt = Date.now();
      if (shareJob()) share.why = 'other-tab';
      if (st.job && st.job.auto && st.job.state !== 'verifying') {
        stop('other-tab');
        toast('Stopped downloading ahead: another tab is streaming.');
      }
    }
  }
  function useIndex(j) {
    j.done = j.done || {};
    j.follow = j.follow || {};
    j.rolls = j.rolls || {};
    st.idx = j;
    st.idxErr = null;
    snapBase();
  }
  // Start-up cleanup, for records no tab is downloading (heldJobs: another tab's download is left
  // alone entirely -- even a changed `active` would make this tab's next save overwrite its record).
  // A download that was running when its tab closed is a partial now; a conversion cut off that way
  // can't resume, so its parts go (and its file in the server's transcode cache). The folders are
  // listed BEFORE the locks are asked: a download starting meanwhile takes its lock before it makes
  // its folder, so a folder seen here either has a record or a lock by now, or is an orphan (a
  // record replaced or deleted while its folder stayed). Only names dirName() makes are touched --
  // a folder store is the viewer's own folder.
  var JOB_LOCK = 'wp-lc-job:',
    OWN_DIR_RE = / \[[0-9a-f]{8}\]$/;
  function loadIndex(interactive) {
    var dir, names;
    return root(interactive)
      .then(function (d) {
        dir = d;
        return listDirs(d);
      })
      .then(function (n) {
        names = n;
        return heldJobs();
      })
      .then(function (held) {
        // strict, and under the lock saves take (a save landing mid-read leaves the read unreadable):
        // an index that can't be read isn't an empty one, which the cleanup below takes for no copies
        return withLock('wp-lc-index', function () {
          return readIndex(dir, true);
        }).then(function (j) {
          useIndex(j);
          var changed = false,
            used = {},
            busy = {};
          Object.keys(held).forEach(function (k) {
            busy[k.slice(0, 8)] = true;
          });
          Object.keys(j.copies).forEach(function (k) {
            var r = j.copies[k];
            used[r.dir] = true;
            if (held[k]) return;
            if (r.active) {
              delete r.active;
              changed = true;
            }
            var free = reloadFree(r);
            if (free) {
              changed = true;
              slotCall(free).then(refreshSlot.bind(null, true), function () {});
            }
            if (r.dl)
              waitApi(function () {
                freeServerCopy(r);
              });
            if (r.stale && !r.staleAt) {
              r.staleAt = Date.now();
              changed = true;
            }
            if (!r.complete && !canResume(r)) {
              delete j.copies[k];
              changed = true;
              dir.removeEntry(r.dir, { recursive: true }).catch(function () {});
              copyEvent('cleaned', r, 'cant-resume', null, true);
            }
          });
          Object.keys(j.rolls).forEach(function (k) {
            used[j.rolls[k].dir] = true;
          });
          names.forEach(function (n) {
            var m = OWN_DIR_RE.exec(n);
            if (m && !used[n] && !busy[n.slice(-9, -1)]) {
              dir.removeEntry(n, { recursive: true }).catch(function () {});
              copyEvent('cleaned', { name: n.slice(0, 120) }, 'orphan', null, true);
            }
          });
          if (changed) saveIndex();
          heldSoon('start');
        });
      })
      .then(null, function (e) {
        st.idx = null;
        st.idxErr = e.code || 'error';
      })
      .then(emit);
  }
  // the names of the folders in dir ([] when the browser can't list it)
  function listDirs(dir) {
    var out = [],
      it;
    try {
      it = dir.values();
    } catch (e) {
      return resolved(out);
    }
    function step() {
      return it.next().then(function (r) {
        if (r.done) return out;
        if (r.value && r.value.kind === 'directory') out.push(r.value.name);
        return step();
      });
    }
    return step().then(null, function () {
      return out;
    });
  }
  function markStale(rec) {
    if (rec.stale) return;
    rec.stale = true;
    rec.staleAt = Date.now();
    revoke(rec.itemId);
    saveIndex();
    emit();
  }

  // -- playback: one Blob stitched from the part files --
  function revoke(itemId) {
    var u = st.urls[itemId];
    if (u) {
      try {
        URL.revokeObjectURL(u.url);
      } catch (e) {}
      delete st.urls[itemId];
    }
  }
  function isCopyUrl(u) {
    u = String(u || '').split('#')[0];
    for (var k in st.urls) if (st.urls[k].url === u) return true;
    return false;
  }
  function copyUrl(rec) {
    var sig = storeKind() + ':' + rec.parts.join(',');
    var have = st.urls[rec.itemId];
    if (have && have.sig === sig) return resolved(have.url);
    return root(false)
      .then(function (dir) {
        return dir.getDirectoryHandle(rec.dir);
      })
      .then(function (d) {
        return Promise.all(
          rec.parts.map(function (n, i) {
            return d
              .getFileHandle(recPart(rec, i))
              .then(function (h) {
                return h.getFile();
              })
              .then(function (f) {
                if (f.size !== n) throw err('damaged', recPart(rec, i) + ' is ' + f.size + ' bytes, expected ' + n);
                return f;
              });
          })
        );
      })
      .then(function (files) {
        revoke(rec.itemId);
        var url = URL.createObjectURL(new Blob(files, { type: mimeOf(rec.container) }));
        st.urls[rec.itemId] = { url: url, sig: sig };
        return url;
      });
  }

  // -- downloading --
  function token() {
    var a = api();
    return a ? a.accessToken() : '';
  }
  function waitApi(fn, n) {
    var a = api();
    if (a && a.accessToken && a.accessToken()) return fn();
    if ((n || 0) < 120)
      setTimeout(function () {
        waitApi(fn, (n || 0) + 1);
      }, 500);
  }
  function serverUrl(path) {
    var a = api();
    return a.getUrl(String(path).replace(/^\//, ''));
  }
  function getItem(itemId) {
    if (st.items[itemId]) return resolved(st.items[itemId]);
    var a = api();
    return a.getItem(a.getCurrentUserId(), itemId).then(function (it) {
      st.items[itemId] = it;
      return it;
    });
  }
  // where the language picked for a series (or a movie) is remembered: the show's sound, set on
  // the series page, in an episode's dialog or by a pick in the player over a copy
  function langKey(item) {
    return 'wp_lc_lang:' + (item.SeriesId || item.Id);
  }
  function recLangKey(rec) {
    var it = st.items[rec.itemId];
    return langKey({ Id: rec.itemId, SeriesId: rec.seriesId || (it && it.SeriesId) });
  }
  // the series a series or season page is about
  function showId(item) {
    return item.Type === 'Series' ? item.Id : item.SeriesId;
  }
  // The plan for this browser. want = the audio track (Jellyfin index) the copy should carry; else
  // the series' remembered language; else the server's own pick for this account (its language
  // preference or remembered choice: the item's DefaultAudioStreamIndex). Always asked for by
  // index: left to the server, a file could come back "plays as is" judged on the account's track
  // while the browser plays directSound()'s. A file that would come down as is but sounds like another
  // track, or whose sound isn't known (plan.mixed: Show A S2's dual-audio MKVs), is converted instead (the
  // picture copied: DirectPlayError only, measured 2026-11-10), so the copy holds the wanted track.
  // At the Smaller quality the request carries capFor()'s cap.
  function getPlan(itemId, want) {
    var have = st.plans[itemId],
      qual = quality();
    // (the same test the dialog applies: a cached plan it rejects here would ask again forever)
    if (have && have.how !== 'refuse' && (want == null || have.want === want) && planCurrent(have))
      return resolved(have);
    var a = api();
    return getItem(itemId).then(function (item) {
      var ms0 = (item.MediaSources || [])[0],
        lang = pref(langKey(item), '');
      if (want == null) want = pickAudio(audioTracks(ms0), lang);
      if (
        want == null &&
        ms0 &&
        ms0.DefaultAudioStreamIndex != null &&
        byIndex(audioTracks(ms0), ms0.DefaultAudioStreamIndex)
      )
        want = ms0.DefaultAudioStreamIndex;
      var resuming = resumable(itemId, ms0);
      var cap = capFor(qual, ms0 && ms0.Bitrate, smallBps(), resuming);
      var ask = function (direct) {
        var body = {
          UserId: a.getCurrentUserId(),
          StartTimeTicks: 0,
          IsPlayback: false,
          AutoOpenLiveStream: false,
          MaxStreamingBitrate: cap ? cap.bps : 1e9,
          EnableDirectStream: false,
          SubtitleStreamIndex: -1,
          MediaSourceId: ms0 ? ms0.Id : undefined,
          DeviceProfile: downloadProfile(deviceProfile(), cap)
        };
        if (want != null) body.AudioStreamIndex = want;
        if (!direct) body.EnableDirectPlay = false;
        return fetch(serverUrl('Items/' + itemId + '/PlaybackInfo'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Emby-Token': token() },
          body: JSON.stringify(body)
        })
          .then(function (r) {
            if (!r.ok) throw err('http' + r.status);
            return r.json();
          })
          .then(function (pi) {
            var ms =
              (pi.MediaSources || []).filter(function (s) {
                return !ms0 || s.Id === ms0.Id;
              })[0] || (pi.MediaSources || [])[0];
            return planDownload(itemId, ms, {
              runTicks: item.RunTimeTicks,
              deviceId: a.deviceId(),
              playSessionId: 'wpcopy' + Date.now().toString(36),
              cap: cap
            });
          });
      };
      return ask(true)
        .then(function (plan) {
          return plan.how === 'original' && (plan.mixed || (want != null && plan.audio && plan.audio.index !== want))
            ? ask(false)
            : plan;
        })
        .then(function (plan) {
          plan.item = item;
          plan.want = want;
          plan.quality = qual;
          plan.bps = smallBps();
          plan.itemId = itemId;
          plan.ms0 = ms0;
          plan.resuming = resuming;
          plan.lang = lang;
          if (plan.audio) plan.audio.name = trackName(byIndex(plan.audios, plan.audio.index));
          if (planCurrent(plan)) st.plans[itemId] = plan; // (not one the quality changed under)
          return plan;
        });
    });
  }
  // a stopped original of this item, same source: it resumes, whatever the quality
  function resumable(itemId, ms0) {
    var prev = st.idx && st.idx.copies[itemId];
    return !!(prev && prev.kind === 'original' && !prev.complete && !prev.stale && ms0 && prev.msId === ms0.Id);
  }
  // (lang: the show's sound it was planned with -- changed since, it plans again in the new one)
  function planCurrent(plan) {
    return (
      plan.how === 'refuse' ||
      (plan.quality === quality() &&
        plan.bps === smallBps() &&
        plan.resuming === resumable(plan.itemId, plan.ms0) &&
        plan.lang === pref(langKey(plan.item), ''))
    );
  }
  // The dialog's item asks for its plan whenever it's shown without a current one (opened, the store
  // switched, its copy deleted, the quality changed): one request at a time; force (a new pick of
  // sound or quality) supersedes the one under way, whose answer is then ignored.
  var planAsk = {},
    planSeq = 0;
  function askPlan(id, want, force) {
    if (!id || (planAsk[id] && !force)) return;
    var n = (planAsk[id] = ++planSeq);
    resolved()
      .then(function () {
        return getPlan(id, want);
      })
      .then(null, function (e) {
        if (planAsk[id] === n) st.plans[id] = { how: 'refuse', why: explain(e) };
      })
      .then(function () {
        if (planAsk[id] === n) delete planAsk[id];
        managerChanged();
      });
  }
  // -- the server's one conversion slot (watchparty /copies/slot; see the server for why) --
  // text/plain bodies: a simple cross-origin request, no preflight (like /telemetry)
  function slotCall(body) {
    return fetch(BASE + '/copies/slot', { method: 'POST', body: JSON.stringify(body), cache: 'no-store' }).then(
      function (r) {
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (j) {
            j.status = r.status;
            return j;
          });
      }
    );
  }
  function itemName(item) {
    return item.Type === 'Episode' && item.SeriesName ? item.SeriesName + ' — ' + item.Name : item.Name;
  }
  // With the server's copy cache (watchparty /copies/file), the answer may carry a file ticket: the
  // server fetches this conversion from Jellyfin itself (source jellyfin, with a booking), another
  // viewer's fetch of the very same one is under way (shared), or it's all there (cache) -- the
  // last two need no booking at all. Without a ticket: from Jellyfin, as before.
  // Each booking asks Jellyfin with a play session of its own: one with the session of a conversion just
  // stopped got that dying encode's file, which ended short (2026-11-25: a second fetch came back at
  // 2:56 of 1:55:28, so the server refused the movie for 10 min). The cache key leaves the session out.
  function freshSession(plan) {
    if (!plan || !plan.dl || plan.how !== 'convert') return;
    plan.dl = {
      device: plan.dl.device,
      session: 'wpcopy' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    };
    plan.url = setParams(plan.url, { PlaySessionId: plan.dl.session });
  }
  function bookSlot(job, plan) {
    freshSession(plan);
    var take = {
      op: 'take',
      token: token(),
      item: job.itemId,
      name: itemName(plan.item),
      size: plan.estimate,
      dl: plan.dl,
      auto: !!job.auto,
      src: slotSrc(plan.url),
      sourceSize: plan.sourceSize,
      runTicks: plan.item.RunTimeTicks || 0
    };
    return slotCall(take).then(
      function (j) {
        if (j.ok && j.file) {
          job.file = j.file;
          job.ver = typeof j.ver === 'string' ? j.ver : null;
          job.source = j.source || 'jellyfin';
        }
        if (j.ok && !j.lease && j.file) return;
        if (j.ok && j.lease) {
          job.lease = j.lease;
          job.renewT = setInterval(function () {
            // a closed tab stops this: the booking lapses
            if (!job.lease) return;
            renew(0);
          }, 30000);
          // one renewal lost to a network drop is tried again soon: a background tab's timers may wait a
          // minute, and two missed renewals would let the booking lapse (90 s)
          var renew = function (n) {
            if (!job.lease) return;
            slotCall({ op: 'renew', lease: job.lease }).then(
              function (k) {
                // lapsed meanwhile (a sleeping laptop): book again if it's free; keep downloading either way
                if (!k.ok && job.lease)
                  slotCall(take).then(
                    function (m) {
                      if (!(m.ok && m.lease)) return;
                      job.lease = m.lease;
                      if (job.rec) {
                        job.rec.lease = m.lease;
                        saveIndex();
                      }
                    },
                    function () {}
                  );
              },
              function () {
                if (n < 3)
                  setTimeout(function () {
                    renew(n + 1);
                  }, 5000);
              }
            );
          };
          return;
        }
        if (j.status === 409 && j.busy) {
          st.slot = { at: Date.now(), v: j.busy };
          var e = err('slot');
          e.busy = j.busy;
          throw e;
        }
        throw err('slotdown', j.error);
      },
      function () {
        throw err('slotdown');
      }
    );
  }
  // outcome (done | stopped | failed, + why) is for the server's notices only
  function releaseSlot(job, outcome, why) {
    clearInterval(job.renewT);
    var lease = job.lease;
    job.lease = null;
    if (job.rec && job.rec.lease) {
      delete job.rec.lease;
      saveIndex();
    }
    if (lease)
      slotCall({
        op: 'free',
        lease: lease,
        outcome: outcome,
        why: why || '',
        bytes: job.rec ? job.rec.bytes : null
      }).then(refreshSlot.bind(null, true), function () {});
  }
  // what the dialog shows for a conversion: who holds the slot, and whether the server already has
  // this one (ready: no slot needed) -- fetched at most every 4 s
  function refreshSlot(force, plan) {
    var now = Date.now(),
      src = plan && plan.how === 'convert' ? slotSrc(plan.url) : '';
    if (!force && st.slot && now - st.slot.at < 4000 && st.slot.src === src) return;
    st.slot = { at: now, v: st.slot ? st.slot.v : null, src: src };
    fetch(BASE + '/copies/slot' + (src ? '?src=' + encodeURIComponent(src) : ''), { cache: 'no-store' })
      .then(function (r) {
        return r.json();
      })
      .then(
        function (v) {
          var was = JSON.stringify(st.slot && st.slot.v);
          st.slot = { at: Date.now(), v: v, src: src };
          if (JSON.stringify(v) !== was) managerChanged();
        },
        function () {}
      );
  }
  function slotBusy() {
    var v = st.slot && st.slot.v;
    return v && v.busy && !v.ready && !(st.job && st.job.lease) ? v : null;
  }
  function freeSpace() {
    if (storeKind() !== 'browser' || !navigator.storage || !navigator.storage.estimate) return resolved(null);
    return navigator.storage.estimate().then(
      function (e) {
        return Math.max(0, (e.quota || 0) - (e.usage || 0));
      },
      function () {
        return null;
      }
    );
  }

  // An automatic download (episodes ahead) during a call is paced: a bulk download fills the
  // connection's queue, and the call's own congestion control backs off for it -- the call's
  // pressure logic can't see it either (the movie plays from the copy). Half the fastest this tab
  // has downloaded unpaced, at most CALL_PACE_MAX; a download picked by hand stays at full speed.
  var CALL_PACE_MAX = 2e6,
    CALL_PACE_SHARE = 0.5,
    CALL_PACE_FLOOR = 2.5e5; // bytes/s
  var peakBps = 0,
    callSeen = { at: 0, on: false };
  function callOn() {
    var now = Date.now();
    if (now - callSeen.at < 1000) return callSeen.on;
    var c = window.__wpCall,
      on = false;
    try {
      if (c && c.inCall) on = !!c.inCall();
      else {
        var ms = document.querySelectorAll('video, audio');
        for (var i = 0; i < ms.length && !on; i++) on = !!ms[i].srcObject;
      }
    } catch (e) {}
    callSeen = { at: now, on: on };
    return on;
  }
  function paceRate() {
    return Math.max(CALL_PACE_FLOOR, Math.min(CALL_PACE_MAX, peakBps ? peakBps * CALL_PACE_SHARE : CALL_PACE_MAX));
  }
  // bytes/s an automatic download is held to (0: not paced): the call's limit, and alongside a stream
  // the mid window's (sharePace; the tail window is the stream's idle time: full speed)
  function paceLimit(job) {
    var call = job.auto && callOn() ? paceRate() : 0;
    var mid = job.share && share.mode === 'mid' ? share.rateBps / 8 : 0;
    return call && mid ? Math.min(call, mid) : call || mid;
  }
  function pace(job, n) {
    if (job.share) job.shareBytes = (job.shareBytes || 0) + n;
    var lim = paceLimit(job);
    if (!lim) {
      if (job.pace) {
        job.pace = null;
        job.samples = [];
      } else if (job.speed > peakBps) peakBps = job.speed;
      return resolved();
    }
    var now = Date.now(),
      p = job.pace;
    if (!p || p.rate !== lim) {
      // (a new limit: the budget starts over)
      if (!job.callToast && job.auto && callOn()) {
        job.callToast = true;
        toast("Downloading ahead more slowly while you're in the call.");
      }
      p = job.pace = { at: now, bytes: 0, rate: lim };
      job.paced = true; // (the copy row: its rate was held down on purpose)
    }
    p.bytes += n;
    return paceWait(job);
  }
  // Waits out the budget, in steps of at most 5 s so a stop or a new limit (the tail window, a call
  // ending) takes effect within one. One step per chunk used to be all: a chunk can be MBs on a fast
  // link, so a 62.5 kB/s pace ran at ~420 kB/s (2026-10-30, localcopy.js step 11).
  function paceWait(job) {
    var p = job.pace;
    if (!p || job.ctrl.signal.aborted || paceLimit(job) !== p.rate) return resolved(); // (a new limit: pace() starts over)
    var wait = p.at + (p.bytes / p.rate) * 1000 - Date.now();
    if (wait <= 20) return resolved();
    return new Promise(function (r) {
      setTimeout(r, Math.min(wait, 5000));
    }).then(function () {
      return paceWait(job);
    });
  }
  function pump(reader, sink, job) {
    job.reading = true;
    job.lastByteAt = Date.now();
    return reader.read().then(function (r) {
      job.reading = false;
      if (r.done) return null;
      var n = r.value.length,
        att = job.att;
      if (att) att.phase = 'write';
      return sink
        .push(r.value)
        .then(function () {
          if (att) att.phase = 'body';
          tickSpeed(job);
          return pace(job, n);
        })
        .then(function () {
          return pump(reader, sink, job);
        });
    });
  }
  function tickSpeed(job) {
    var now = Date.now(),
      b = job.sink ? job.sink.bytes() : job.rec.bytes;
    job.samples.push([now, b]);
    while (job.samples.length > 2 && now - job.samples[0][0] > 8000) job.samples.shift();
    var s0 = job.samples[0];
    job.speed = now > s0[0] + 500 ? (b - s0[1]) / ((now - s0[0]) / 1000) : job.speed;
    if (now - (job.lastEmit || 0) > 500) {
      job.lastEmit = now;
      emitProgress();
    }
  }
  // an empty folder for the copy (whatever an earlier attempt left there goes)
  function freshDir(job) {
    var rec = job.rec;
    rec.parts = [];
    rec.bytes = 0;
    return job.root
      .removeEntry(rec.dir, { recursive: true })
      .catch(function () {})
      .then(function () {
        return job.root.getDirectoryHandle(rec.dir, { create: true });
      })
      .then(function (d) {
        job.dir = d;
        return d;
      });
  }
  function transfer(job) {
    var rec = job.rec,
      src = fetchFrom(rec, job.url, job.ver),
      ranged = src.from > 0;
    if (ranged && rec.expected && rec.bytes >= rec.expected) return resolved(); // all there (closed before the check)
    if (rec.bytes && !ranged)
      return freshDir(job)
        .then(saveIndex)
        .then(function () {
          return transfer(job);
        });
    var headers = job.file ? {} : { 'X-Emby-Token': token() }; // (the ticket is the key: a simple request, no preflight)
    if (src.range) headers.Range = src.range;
    // A connection the network dropped can hang instead of failing: nothing for STALL_MS while
    // waiting on the network (not on the pace) ends this fetch, and the download resumes. Only one
    // that can resume: a conversion straight from Jellyfin would start over, and Jellyfin can be
    // quiet a while before a re-encode's first byte -- that one waits, as it always did.
    var tc = new AbortController(),
      outer = job.ctrl.signal,
      stalled = false,
      watched = canResume(rec);
    var att = (job.att = { at: Date.now(), bytes0: rec.bytes, phase: 'connect' }); // (noteCut)
    function onStop() {
      tc.abort();
    }
    outer.addEventListener('abort', onStop);
    job.reading = true;
    job.lastByteAt = Date.now();
    var watch = setInterval(function () {
      if (watched && job.reading && Date.now() - job.lastByteAt > stallMs()) {
        stalled = true;
        tc.abort();
      }
    }, 5000);
    function over() {
      clearInterval(watch);
      outer.removeEventListener('abort', onStop);
      job.reading = false;
    }
    return fetch(src.url, { headers: headers, signal: tc.signal, cache: 'no-store' })
      .then(function (res) {
        if (res.status === 403 || res.status === 401) throw err('forbidden');
        if (ranged && res.status !== 206) throw err('norange');
        if (!res.ok) throw err('http' + res.status);
        if (!res.body) throw err('nostream');
        att.phase = 'body';
        var sink = (job.sink = new PartSink(
          job.dir,
          rec,
          function () {
            return saveIndex();
          },
          partSize()
        ));
        return pump(res.body.getReader(), sink, job)
          .then(function () {
            att.phase = 'write';
            return sink.end();
          })
          .catch(function (e) {
            return (canResume(rec) && !outer.aborted ? sink.keep() : sink.abort()).then(function () {
              throw e;
            });
          });
      })
      .then(
        function (v) {
          over();
          return v;
        },
        function (e) {
          over();
          if (stalled && !outer.aborted) {
            job.stalls = (job.stalls || 0) + 1;
            throw err('stall', 'no data for ' + Math.round(stallMs() / 1000) + ' s');
          }
          throw e;
        }
      );
  }
  var STALL_MS = 45000;
  function stallMs() {
    var n = +pref('wp_lc_stall_ms', 0);
    return n >= 1000 ? n : STALL_MS;
  } // (a test's shorter one)
  // the copy really is the movie: exact size, or (a conversion, size unknown) the right length.
  // The length check gets PROBE_MS of the tab in front (visibleDeadline); onWait() runs if it has to
  // wait for the tab, and the signal (the job's Stop) ends a wait.
  // ask (a copy read from the server's cache): -> the server's /copies/index answer for that file.
  // While the tab is hidden it stands in for the <video> (cacheVouches), so a tab in the background
  // that never played media saves the copy and goes on to the next one, instead of every download
  // queued behind it waiting for the tab to be looked at (2026-11-09). onServer() runs if it did.
  // An answer that can't vouch (the server asked during a network drop, another file by now) is asked
  // for again a few times; the tab's own check stays the fallback throughout.
  var PROBE_MS = 30000,
    ASK_AGAIN_MS = 20000,
    ASK_TRIES = 10;
  function verify(rec, runTicks, signal, onWait, ask, onServer) {
    if (rec.expected) return rec.bytes === rec.expected ? resolved() : Promise.reject(err('short'));
    var want = (runTicks || 0) / 1e7;
    return copyUrl(rec).then(function (url) {
      return new Promise(function (res, rej) {
        if (signal && signal.aborted) return rej(err('stopped'));
        var v = document.createElement('video'),
          over = false,
          asks = 0,
          asking = false,
          askT = null;
        var cancel = visibleDeadline(
          document,
          PROBE_MS,
          function () {
            done(err('probe', 'no answer in ' + PROBE_MS / 1000 + ' s'));
          },
          onWait
        );
        function onAbort() {
          done(err('stopped'));
        }
        if (signal) signal.addEventListener('abort', onAbort);
        function askServer() {
          if (over || asking || !ask || !document.hidden || asks >= ASK_TRIES) return;
          asks++;
          asking = true;
          var again = function () {
            asking = false;
            if (!over) {
              clearTimeout(askT);
              askT = setTimeout(askServer, ASK_AGAIN_MS);
            }
          };
          ask().then(function (j) {
            if (over) return;
            if (cacheVouches(j, rec, want)) {
              if (onServer) onServer();
              done();
            } else again();
          }, again);
        }
        if (ask) document.addEventListener('visibilitychange', askServer);
        function done(e) {
          if (over) return;
          over = true;
          cancel();
          clearTimeout(askT);
          if (ask) document.removeEventListener('visibilitychange', askServer);
          if (signal) signal.removeEventListener('abort', onAbort);
          v.removeAttribute('src');
          try {
            v.load();
          } catch (x) {}
          if (e) rej(e);
          else res();
        }
        v.preload = 'metadata';
        v.muted = true;
        v.onloadedmetadata = function () {
          done(
            !want || Math.abs(v.duration - want) <= Math.max(5, want * 0.01)
              ? null
              : err('short', 'copy is ' + Math.round(v.duration) + ' s, the movie ' + Math.round(want) + ' s')
          );
        };
        v.onerror = function () {
          done(
            err('probe', "the browser can't read it" + (v.error && v.error.code ? ', media error ' + v.error.code : ''))
          );
        };
        v.src = url;
        askServer();
      });
    });
  }

  // One cut of a download that resumes (cutsNote has the row's format). The check of this server's
  // own connection goes out at once: a moment later any request would have reopened it.
  var netEventAt = 0,
    NET_EVENT_NEAR_MS = 10000;
  function netEvent() {
    netEventAt = Date.now();
  }
  try {
    window.addEventListener('online', netEvent);
    window.addEventListener('offline', netEvent);
  } catch (e) {}
  function noteCut(job, e) {
    var now = Date.now(),
      att = job.att || { at: now, bytes0: job.rec.bytes, phase: 'connect' };
    var cut = {
      t: now - job.t0,
      ran: now - att.at,
      got: Math.max(0, job.rec.bytes - att.bytes0),
      kind: cutKind(e, att.phase),
      hidden: !!document.hidden,
      offline: navigator.onLine === false,
      net: !!netEventAt && now - netEventAt < NET_EVENT_NEAR_MS,
      conn: ''
    };
    job.cuts = job.cuts || [];
    if (job.cuts.length >= CUTS_MAX) return;
    job.cuts.push(cut);
    connCheck(function (c, proto) {
      cut.conn = c;
      if (proto) job.proto = proto;
    });
  }
  // cb(connKind's letter | 'x' no answer in CONN_CHECK_MS, the protocol the request went over)
  var CONN_CHECK_MS = 5000;
  function connCheck(cb) {
    var url = BASE + '/healthz?c=' + Date.now() + Math.random().toString(36).slice(2, 8),
      abs = url;
    var done = false,
      po = null,
      entry = null,
      answered = false,
      t = null,
      ctrl = null;
    try {
      abs = new URL(url, location.href).href;
    } catch (e) {}
    function finish(v) {
      if (done) return;
      done = true;
      clearTimeout(t);
      try {
        if (po) po.disconnect();
      } catch (e) {}
      cb(v, entry && entry.nextHopProtocol ? String(entry.nextHopProtocol) : '');
    }
    try {
      po = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (en) {
          if (en.name === abs) entry = en;
        });
        if (answered && entry) finish(connKind(entry));
      });
      po.observe({ type: 'resource' });
    } catch (e) {
      po = null;
    }
    try {
      ctrl = new AbortController();
    } catch (e) {}
    t = setTimeout(function () {
      try {
        if (ctrl) ctrl.abort();
      } catch (e) {}
      finish(answered ? connKind(entry) : 'x');
    }, CONN_CHECK_MS);
    try {
      fetch(url, { cache: 'no-store', mode: 'no-cors', signal: ctrl ? ctrl.signal : undefined }).then(
        function () {
          answered = true;
          if (entry || !po) finish(connKind(entry)); // (else the entry follows the answer by a moment: the observer, or the timer)
        },
        function () {
          finish('x');
        }
      );
    } catch (e) {
      finish('');
    }
  }

  // ms, then (the browser says it's offline) until it's back, OFFLINE_MAX_MS at most; a Stop ends it
  var OFFLINE_MAX_MS = 15 * 60000;
  function netWait(ms, signal) {
    return new Promise(function (res) {
      var t = null,
        until = Date.now() + ms + OFFLINE_MAX_MS;
      function end() {
        clearTimeout(t);
        window.removeEventListener('online', check);
        signal.removeEventListener('abort', end);
        res();
      }
      function check() {
        if (navigator.onLine !== false || Date.now() >= until || signal.aborted) end();
        else t = setTimeout(check, 5000);
      }
      signal.addEventListener('abort', end);
      window.addEventListener('online', check);
      t = setTimeout(check, ms);
    });
  }
  // Start (or resume) a download. Call from a click: a folder store may need permission (an auto
  // download -- the next episode -- never asks). Resolves with the failure's code, or nothing.
  // The item's job lock is held for all of it: another tab's start-up cleanup (loadIndex) leaves a
  // record alone while its lock is held, and two tabs never download one item into one folder.
  function download(itemId, auto) {
    if (streamOnly()) {
      st.note = 'Streaming only is on, so nothing downloads.';
      emit();
      return resolved('streamonly');
    }
    if (st.job) return Promise.reject(err('busy'));
    var job = {
      itemId: itemId,
      ctrl: new AbortController(),
      samples: [],
      speed: 0,
      state: 'planning',
      auto: !!auto,
      t0: Date.now(),
      hidden0: !!document.hidden
    };
    st.job = job;
    st.note = '';
    emit();
    return holdJob(
      itemId,
      function () {
        return run(job, itemId, auto);
      },
      function () {
        st.job = null;
        st.note = 'This one is already downloading in another tab.';
        emit();
        return 'elsewhere';
      }
    );
  }
  function holdJob(itemId, fn, busy) {
    if (!(navigator.locks && navigator.locks.request)) return resolved().then(fn);
    return navigator.locks.request(JOB_LOCK + itemId, { ifAvailable: true }, function (lock) {
      return lock ? fn() : busy();
    });
  }
  // the item ids some tab (this one too) is downloading now: {itemId: true}
  function heldJobs() {
    var out = {};
    if (st.job) out[st.job.itemId] = true;
    if (!(navigator.locks && navigator.locks.query)) return resolved(out);
    return navigator.locks.query().then(
      function (s) {
        (s.held || []).concat(s.pending || []).forEach(function (l) {
          if (l.name && l.name.indexOf(JOB_LOCK) === 0) out[l.name.slice(JOB_LOCK.length)] = true;
        });
        return out;
      },
      function () {
        return out;
      }
    );
  }
  function run(job, itemId, auto) {
    var plan,
      dir,
      tries = 0,
      lastBytes = -1;
    return root(!auto)
      .then(function (r) {
        job.root = r;
        if (!st.idx) return readIndex(r).then(useIndex);
      })
      .then(function () {
        delete st.plans[itemId];
        return getPlan(itemId);
      })
      .then(function (p) {
        plan = p;
        if (plan.how === 'refuse') throw err('refuse');
        var prev = st.idx.copies[itemId];
        return freeSpace().then(function (free) {
          var have = prev && prev.kind === plan.how && prev.msId === plan.msId && !prev.stale ? prev.bytes : 0;
          var need = (plan.expected || plan.estimate || 0) - have;
          if (free != null && need > free * 0.95)
            throw err('space', 'needs ' + fmtBytes(need) + ", this browser's storage has " + fmtBytes(free) + ' free');
          // (episodes only once a size was picked: one set by default would stop what downloaded ahead before it existed)
          if (
            auto &&
            (pref('wp_lc_budget_gb', '') !== '' || plan.item.Type === 'Movie') &&
            usedBytes() + need > budget()
          )
            throw err(
              'budget',
              'needs ' +
                fmtBytes(need) +
                ', and party copies here may use ' +
                fmtBytes(budget()) +
                ' (' +
                fmtBytes(usedBytes()) +
                ' used)'
            );
          if (navigator.storage && navigator.storage.persist) return navigator.storage.persist().catch(function () {});
        });
      })
      .then(function () {
        return plan.how === 'convert' ? bookSlot(job, plan) : null;
      })
      .then(function () {
        var item = plan.item,
          prev = st.idx.copies[itemId];
        var keep = keepPartial(prev, plan, job.file ? job.ver : null);
        var rec = keep
          ? prev
          : {
              itemId: itemId,
              msId: plan.msId,
              name: itemName(item),
              kind: plan.how,
              reencode: plan.reencode,
              cap: plan.cap ? plan.cap.bps : 0,
              container: plan.container,
              audio: plan.audio,
              expected: plan.expected,
              estimate: plan.estimate,
              bytes: 0,
              parts: [],
              complete: false,
              sourceSize: plan.sourceSize,
              runTicks: item.RunTimeTicks || 0,
              dir: dirName(item),
              added: Date.now(),
              dl: plan.dl || null,
              ver: plan.how === 'convert' && job.file && job.ver ? job.ver : null,
              type: item.Type || '',
              title: item.Name || ''
            };
        if (item.Type === 'Episode') {
          rec.seriesId = item.SeriesId || null;
          rec.series = item.SeriesName || '';
          rec.season = item.ParentIndexNumber || 0;
          rec.episode = item.IndexNumber || 0;
        }
        rec.active = true;
        if (job.lease) rec.lease = job.lease;
        else delete rec.lease; // (reloadFree)
        job.rec = rec;
        job.url = job.file ? BASE + '/copies/file?t=' + encodeURIComponent(job.file) : serverUrl(plan.url);
        // from the server's cache, no encoding of Jellyfin's is this copy's to stop (the server stops its own)
        if (job.file) rec.dl = null;
        // an earlier copy of it in another folder (its name follows Jellyfin's metadata): gone too
        if (prev && prev !== rec && prev.dir && prev.dir !== rec.dir) {
          revoke(itemId);
          job.root.removeEntry(prev.dir, { recursive: true }).catch(function () {});
        }
        st.idx.copies[itemId] = rec;
        return (
          rec.bytes
            ? job.root.getDirectoryHandle(rec.dir, { create: true }).then(function (d) {
                job.dir = d;
              })
            : freshDir(job)
        ).then(function () {
          dir = job.dir;
          return saveIndex();
        });
      })
      .then(function () {
        job.state = 'downloading';
        job.from = job.rec.bytes;
        lastBytes = job.rec.bytes;
        emit();
        var go = function () {
          return transfer(job).catch(function (e) {
            if (job.ctrl.signal.aborted) throw err('stopped');
            if (e && e.code === 'norange') return freshDir(job).then(saveIndex).then(go); // server ignored Range: from the top
            if (!canResume(job.rec) || !netFailure(e)) throw e;
            job.drops = (job.drops || 0) + 1;
            noteCut(job, e);
            if (job.rec.bytes > lastBytes) {
              tries = 0;
              lastBytes = job.rec.bytes;
            } // it got somewhere: count again
            var wait = retryWait(++tries);
            if (wait < 0) throw e;
            job.state = 'retrying';
            emit(); // resumes after what's kept
            var waitAt = Date.now();
            return netWait(wait, job.ctrl.signal).then(function () {
              job.waitMs = (job.waitMs || 0) + Date.now() - waitAt;
              job.state = 'downloading';
              emit();
              return go();
            });
          });
        };
        return go();
      })
      .then(function () {
        job.state = 'verifying';
        emit();
        freeServerCopy(job.rec);
        // a check waiting for this tab to be shown can wait for hours: Jellyfin's conversion is over,
        // so the server's one slot goes now (as 'done': a copy that came out short is rare, and the
        // dialog still says so) instead of keeping everyone else's conversions waiting
        var file = job.file && job.rec.ver ? job.file : null;
        return verify(
          job.rec,
          job.rec.runTicks,
          job.ctrl.signal,
          function () {
            job.waitShown = true;
            releaseSlot(job, 'done');
            emit();
          },
          file &&
            function () {
              return fetch(BASE + '/copies/index?t=' + encodeURIComponent(file) + '&from=999999999', {
                cache: 'no-store'
              }).then(function (r) {
                return r.json();
              });
            },
          function () {
            job.serverCheck = true;
          }
        );
      })
      .then(function () {
        var rec = job.rec;
        releaseSlot(job, 'done'); // after verify, so "ready" means it plays
        rec.complete = true;
        rec.done = Date.now();
        delete rec.active;
        delete rec.stale;
        follow(plan.item);
        if (!auto && st.idx.done[itemId] > 0) st.idx.done[itemId] = -Date.now(); // fetched by hand: ahead again
        st.job = null;
        st.note = 'Saved ' + rec.name + ' (' + fmtBytes(rec.bytes) + ').';
        copyReport(job, plan, 'done');
        return saveIndex().then(emit);
      })
      .catch(function (e) {
        var rec = job.rec,
          code = e && e.code;
        st.job = null;
        if (code === 'stopped') releaseSlot(job, 'stopped');
        else releaseSlot(job, 'failed', explain(e));
        if (rec) {
          delete rec.active;
          freeServerCopy(rec);
          // what can resume keeps its committed parts; a conversion straight from Jellyfin can't
          if (!canResume(rec) || code === 'short') {
            delete st.idx.copies[rec.itemId];
            copyEvent('deleted', rec, code === 'short' ? 'incomplete' : 'cant-resume', null, !!job.auto);
            (dir ? job.root.removeEntry(rec.dir, { recursive: true }).catch(function () {}) : resolved()).then(
              saveIndex
            );
          } else saveIndex();
        }
        st.note =
          code === 'stopped'
            ? 'Stopped.'
            : code === 'slot'
              ? "Can't start yet: " + explain(e)
              : 'Download failed: ' + explain(e);
        if (code !== 'slot') copyReport(job, plan, code === 'stopped' ? 'stopped' : 'failed', e);
        if (code === 'space' || code === 'budget' || (e && e.name === 'QuotaExceededError')) storageReport('full');
        emit();
        return code || 'error';
      });
  }

  // -- episodes ahead: playing episode x from a copy keeps x+1 .. x+ahead() downloaded, one at a
  // time, starting NEXT_DELAY_MS in (wp_lc_ahead 0: only what the viewer picks). Waits while the
  // slot is someone else's or another download runs, rechecking while x is still what plays from a
  // copy; streaming anything (any tab) stops an automatic download, which would otherwise split this
  // viewer's bandwidth with the stream. Never fetched by themselves: copies deleted here, watched or
  // by hand (idx.done). One automatic download at a time across tabs (a lock).
  var NEXT_DELAY_MS = 15000,
    NEXT_RETRY_MS = 60000,
    NEXT_GIVE_UP_MS = 30 * 60000,
    NEXT_TRIES = 2;
  var NEXT_HARD = { refuse: 1, space: 1, forbidden: 1, permission: 1, nofolder: 1, unsupported: 1, budget: 1 };
  var next = { from: null, since: 0, t: null, tries: {} };
  function withLockIfFree(name, fn, busy) {
    if (!(navigator.locks && navigator.locks.request)) return resolved().then(fn);
    return navigator.locks.request(name, { ifAvailable: true }, function (lock) {
      return lock ? fn() : busy;
    });
  }
  // The first of eps that isn't saved, deleted here, or tried out, downloaded automatically while
  // still() holds. -> 'none' (nothing to do, or stopped), 'more' (one saved: look again), 'later'.
  function autoWanted(ep) {
    var id = String(ep.Id).toLowerCase(),
      rec = st.idx && st.idx.copies[id];
    return !(
      (rec && recState(rec) === 'done') ||
      (st.idx && st.idx.done && st.idx.done[id] > 0) ||
      (next.tries[id] || 0) >= NEXT_TRIES
    );
  }
  function autoFetch(eps, still, shared) {
    var ep = eps.filter(autoWanted)[0] || null,
      id = ep && String(ep.Id).toLowerCase();
    if (!ep) return resolved('none');
    if (st.job) return resolved('later');
    return syncPref(PREF_AGE_MS).then(function () {
      return streamOnly()
        ? 'none'
        : withLockIfFree(
            'wp-lc-auto',
            function () {
              if (!still() || st.job) return 'later';
              next.tries[id] = (next.tries[id] || 0) + 1;
              toast(
                shared
                  ? 'Downloading ahead alongside the stream: ' + itemName(ep)
                  : 'Downloading ahead: ' + itemName(ep)
              );
              var had = heldOf(id),
                dl = download(id, true);
              if (shared && st.job && st.job.itemId === id) st.job.share = true; // (download sets st.job at once)
              return dl.then(function (code) {
                if (!code) return 'more';
                if (code === 'stopped' || code === 'streamonly') return 'none';
                if (code === 'slot' || code === 'slotdown' || code === 'elsewhere') {
                  next.tries[id]--;
                  return 'later';
                }
                if (NEXT_HARD[code]) {
                  idle.hardAt = Date.now();
                  toast('Not downloaded ahead — ' + st.note);
                  return 'none';
                }
                if (heldOf(id) > had) next.tries[id]--; // it got further (kept to resume): not a wasted try
                return 'later';
              });
            },
            'later'
          );
    });
  }
  function heldOf(id) {
    var r = st.idx && st.idx.copies[id];
    return r && !r.complete ? r.bytes || 0 : 0;
  }
  function follow(item) {
    if (!item || item.Type !== 'Episode' || !item.SeriesId || !st.idx) return;
    st.idx.follow[item.SeriesId] = { name: item.SeriesName || '', at: Date.now() };
    idle.quietUntil = 0;
  }
  // An episode streamed in a party (no copy here): its series is followed, so the idle spell after
  // it fetches Next Up on (streamFollows). Not while streaming: that bandwidth is the stream's.
  // The group is asked once the item is in: the overlay finds it on a 4 s poll, so a play right
  // after a join or a reload can come before it.
  function followStreamed(itemId, body) {
    if (!st.enabled || !followStreamedOn() || streamOnly()) return;
    try {
      if (body && JSON.parse(body).IsPlayback === false) return;
    } catch (e) {}
    waitApi(function () {
      getItem(itemId)
        .then(function (item) {
          if (!st.idx || !partyGroup() || !streamFollows(item, st.idx.follow[item.SeriesId])) return;
          follow(item);
          return saveIndex();
        })
        .then(null, function () {});
    });
  }
  function scheduleNext(fromId) {
    if (next.from === fromId) return; // once per item: a rejoin or a track change asks again
    next.from = fromId;
    next.since = Date.now();
    clearTimeout(next.t);
    next.t = setTimeout(function () {
      nextCheck(fromId);
    }, NEXT_DELAY_MS);
  }
  function nextLater(fromId) {
    clearTimeout(next.t);
    if (Date.now() - next.since < NEXT_GIVE_UP_MS)
      next.t = setTimeout(function () {
        nextCheck(fromId);
      }, NEXT_RETRY_MS);
  }
  function jget(path, q) {
    return fetch(setParams(serverUrl(path), q), { headers: { 'X-Emby-Token': token() } }).then(function (r) {
      if (!r.ok) throw err('http' + r.status);
      return r.json();
    });
  }
  // the n episodes after itemId (with it first if inclusive). Played or not: a rewatch is all
  // played, and Jellyfin marks anything under MinResumeDurationSeconds (5 min) played once stopped.
  function episodesFrom(seriesId, itemId, n, inclusive) {
    return jget('Shows/' + seriesId + '/Episodes', {
      UserId: api().getCurrentUserId(),
      StartItemId: itemId,
      Limit: n + 4,
      Fields: 'MediaSources'
    }).then(function (j) {
      return nextEpisodesOf(j.Items, itemId, n, inclusive);
    });
  }
  function nextCheck(fromId) {
    next.t = null;
    if (!st.enabled || !ahead() || st.playing !== fromId) return; // moved on, or turned off
    getItem(fromId)
      .then(function (item) {
        return item.Type === 'Episode' && item.SeriesId ? episodesFrom(item.SeriesId, fromId, ahead(), false) : [];
      })
      .then(function (eps) {
        if (st.playing !== fromId) return;
        return autoFetch(eps, function () {
          return st.playing === fromId && ahead() > 0;
        }).then(function (r) {
          if (r === 'more') nextCheck(fromId);
          else if (r === 'later') nextLater(fromId);
        });
      })
      .then(null, function () {
        nextLater(fromId);
      });
  }

  // -- ahead while idle (wp_lc_idle, on by default): for each series watched from copies (or streamed
  // in a party: followStreamed) in the last FOLLOW_MS (idx.follow, or any episode copy), Jellyfin's
  // Next Up episode and those after it, up to ahead() in all -- once nothing has been watched in this tab, and no tab has streamed, for
  // IDLE_AFTER_MS. Most recently watched series first. A player paused for LONG_PAUSE_MS counts as
  // idle too (2026-10-26: 53 min paused fetched nothing, and the next copy was late); then the
  // episodes after the paused one come first. Playing a stream again pauses an automatic download
  // (it resumes where it stopped, at the next idle spell).
  var IDLE_AFTER_MS = 60000,
    IDLE_EVERY_MS = 60000,
    FOLLOW_MS = 30 * 86400000,
    LONG_PAUSE_MS = 2 * 60000;
  var idle = { since: Date.now(), streamAt: 0, busy: false, hardAt: 0, quietUntil: 0, pausedAt: 0 }; // hardAt: no space, no folder access...: a pause
  // a round with nothing to fetch: the next in IDLE_QUIET_X idle periods (10 min), not every minute
  var IDLE_HARD_PAUSE_MS = 30 * 60000,
    IDLE_QUIET_X = 10;
  function idleAfter() {
    var n = +pref('wp_lc_idle_ms', 0);
    return n > 0 ? n : IDLE_AFTER_MS;
  } // (tests set it)
  // not idle: a call on (its tiles and sound play MediaStreams: a big download on the same
  // connection hurts the call), or jellyfin-web's player playing -- or paused under LONG_PAUSE_MS
  function movieOn(v) {
    return v.tagName === 'VIDEO' && !!(v.currentSrc || v.src) && !v.closest('.wp-panel, .wp-float');
  }
  function watching() {
    var vs = document.querySelectorAll('video, audio'),
      now = Date.now();
    for (var i = 0; i < vs.length; i++) {
      if (vs[i].srcObject) return true;
      if (!movieOn(vs[i])) continue;
      if (!vs[i].paused) return true;
      if (!idle.pausedAt) idle.pausedAt = now; // (paused before we looked: from now)
      if (!pausedLong(now, idle.pausedAt)) return true;
    }
    return false;
  }
  function pausedLong(now, pausedAt) {
    return !!pausedAt && now - pausedAt >= LONG_PAUSE_MS;
  }
  function pausedPlayer() {
    var v = playerVideo();
    return v && v.paused && pausedLong(Date.now(), idle.pausedAt) ? v : null;
  }
  ['pause', 'playing'].forEach(function (k) {
    // media events don't bubble: capture
    document.addEventListener(
      k,
      function (e) {
        var v = e.target;
        if (!v || !v.tagName || !movieOn(v)) return;
        if (k === 'pause') {
          idle.pausedAt = Date.now();
          return;
        }
        idle.pausedAt = 0;
        // a stream again: the bandwidth goes back to it (a copy plays from disk: keep going), unless
        // the download is one alongside the stream (shareTick decides: a group resume isn't a reason)
        if (!isCopyUrl(v.currentSrc || v.src) && !shareJob()) pauseAuto();
      },
      true
    );
  });
  function followed() {
    var now = Date.now(),
      f = st.idx.follow || {},
      at = {};
    Object.keys(f).forEach(function (sid) {
      if (!f[sid].off && now - (f[sid].at || 0) < FOLLOW_MS) at[sid] = f[sid].at;
    });
    Object.keys(st.idx.copies).forEach(function (k) {
      var r = st.idx.copies[k],
        u = r.seriesId && f[r.seriesId];
      if (r.seriesId && !(r.seriesId in at) && !(u && u.off && u.at >= (r.added || 0))) at[r.seriesId] = r.added || 0;
    });
    return Object.keys(at).sort(function (a, b) {
      return at[b] - at[a];
    });
  }
  function idleTick() {
    var now = Date.now();
    if (watching()) {
      idle.since = now;
      idle.quietUntil = 0;
    } // (watched something: Next Up moves)
    if (!st.enabled || !idleOn() || !ahead() || idle.busy || st.job || !st.idx || !api() || !token()) return;
    if (
      now - idle.since < idleAfter() ||
      now - idle.streamAt < idleAfter() ||
      now - idle.hardAt < IDLE_HARD_PAUSE_MS ||
      now < idle.quietUntil
    )
      return;
    var still = function () {
      return idleOn() && ahead() > 0 && !watching() && Date.now() - idle.streamAt >= idleAfter();
    };
    var got = false,
      later = false;
    // a list of episodes, one download at a time while still() -> whether to look no further
    var fetchEps = function (eps) {
      return autoFetch(eps, still).then(function (r) {
        if (r === 'more') {
          got = true;
          return fetchEps(eps);
        }
        if (r === 'later') later = true;
        return later;
      });
    };
    // paused mid-episode: Next Up is that very episode (it's being streamed) -- the ones after it first
    var paused = pausedPlayer() && nowPlayed;
    var notPaused = function (ep) {
      return String(ep.Id).toLowerCase() !== paused;
    };
    idle.busy = true;
    (!paused
      ? resolved(false)
      : getItem(paused)
          .then(function (item) {
            if (!(item.Type === 'Episode' && item.SeriesId) || !still()) return false;
            return episodesFrom(item.SeriesId, paused, ahead(), false).then(fetchEps);
          })
          .then(null, function () {
            later = true;
            return false;
          })
    )
      .then(function (stop) {
        return followed().reduce(function (p, sid) {
          return p.then(function (done) {
            if (done || !still()) return true;
            return jget('Shows/NextUp', {
              UserId: api().getCurrentUserId(),
              SeriesId: sid,
              Limit: 1,
              Fields: 'MediaSources'
            })
              .then(function (j) {
                var up = j.Items && j.Items[0];
                return up ? episodesFrom(sid, String(up.Id).toLowerCase(), ahead(), true) : [];
              })
              .then(
                function (eps) {
                  return fetchEps(eps.filter(notPaused));
                },
                function () {
                  later = true;
                  return false;
                }
              );
          });
        }, resolved(stop));
      })
      .then(
        function () {
          idle.busy = false;
          if (!got && !later) idle.quietUntil = Date.now() + IDLE_QUIET_X * idleAfter(); // all there: look again later
        },
        function () {
          idle.busy = false;
        }
      );
  }
  // -- ahead while streaming (wp_lc_stream_share, on by default): the episodes after the one this
  // tab streams, one at a time, while shareGate says the stream can spare the connection -- checked
  // every SHARE_EVERY_MS; a stall, a seek out of the bank or a new stream stops it at once (the
  // committed parts stay: it resumes from them through the server's copy cache). A spell is
  // reported to /telemetry (copyshare) so a party shows whether it helped or hurt.
  var SHARE = {
    calmMs: 60000,
    tailS: 3,
    startS: 400,
    stopS: 240,
    fallS: 45,
    fallWindowMs: 60000,
    frac: 0.5,
    floorBps: 5e5,
    maxBps: 1e7
  };
  var SHARE_EVERY_MS = 2000,
    SHARE_RETRY_MS = 60000,
    SHARE_QUIET_MS = 10 * 60000,
    SHARE_TAG_MS = 10000;
  var share = {
    calmAt: Date.now(),
    hist: [],
    busy: false,
    retryAt: 0,
    mode: null,
    why: null,
    spell: null,
    endedAt: 0,
    rateBps: 0,
    pipe: null,
    content: null,
    ahead: 0,
    left: 0,
    peak: 0
  };
  function shareParams() {
    // (test-sized by localcopy.js)
    var n = function (k, d) {
      var v = +pref(k, 0);
      return v > 0 ? v : d;
    };
    return {
      calmMs: n('wp_lc_share_calm_ms', SHARE.calmMs),
      tailS: SHARE.tailS,
      startS: n('wp_lc_share_start_s', SHARE.startS),
      stopS: n('wp_lc_share_stop_s', SHARE.stopS),
      fallS: SHARE.fallS,
      frac: SHARE.frac,
      floorBps: SHARE.floorBps,
      maxBps: SHARE.maxBps
    };
  }
  function shareJob() {
    return st.job && st.job.share ? st.job : null;
  }
  window.__WP_LC_TEST__.share = share;
  // abr-lite: a fragment loading now shares the connection with a download (or did moments ago)
  window.__wpLcShare = function () {
    return !!shareJob() || Date.now() - share.endedAt < SHARE_TAG_MS;
  };
  function shareCalm() {
    share.calmAt = Date.now();
    share.hist = [];
  }
  function shareStop(why) {
    var j = shareJob();
    if (!j || j.state === 'verifying') return;
    share.why = share.why || why; // (a seek's own stall doesn't rename it)
    if (next.tries[j.itemId] > 0) next.tries[j.itemId]--; // (not one of its NEXT_TRIES, as pauseAuto)
    stop('share:' + (share.why || why || ''));
  }
  ['waiting', 'seeking'].forEach(function (k) {
    // (media events don't bubble: capture)
    document.addEventListener(
      k,
      function (e) {
        var v = e.target;
        if (!v || !v.tagName || !movieOn(v) || isCopyUrl(v.currentSrc || v.src)) return;
        if (k === 'seeking' && bufferAhead(v.buffered, v.currentTime) > 0) return; // inside the bank: nothing to load
        shareCalm();
        shareStop(k === 'waiting' ? 'stall' : 'seek');
      },
      true
    );
  });
  // the item on this page's player: the one jellyfin-web asked PlaybackInfo for, or in a party room
  // the room's (room.js says)
  function playingId() {
    if (!inRoom()) return nowPlayed;
    var it = null;
    try {
      it = host().nowItem();
    } catch (e) {}
    if (it && it.Id) {
      st.items[String(it.Id).toLowerCase()] = st.items[String(it.Id).toLowerCase()] || it;
      return String(it.Id).toLowerCase();
    }
    return null;
  }
  function itemDuration(v) {
    if (isFinite(v.duration) && v.duration > 0) return v.duration;
    var pid = playingId(),
      it = pid && st.items[pid];
    return it && it.RunTimeTicks ? it.RunTimeTicks / 1e7 : 0;
  }
  function shareReport(action, fields, type) {
    var rec = { type: type || 'copyshare', action: action, ts: new Date().toISOString(), syncplay: !!partyGroup() };
    try {
      var a = api();
      if (a && a._currentUser && a._currentUser.Name) rec.user = a._currentUser.Name;
    } catch (e) {}
    for (var k in fields) if (fields.hasOwnProperty(k) && fields[k] != null) rec[k] = fields[k];
    var body = JSON.stringify(rec);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(BASE + '/telemetry', body)) return;
    } catch (e) {}
    try {
      fetch(BASE + '/telemetry', { method: 'POST', body: body, keepalive: true });
    } catch (e2) {}
  }
  function kbps(bps) {
    return bps > 0 ? Math.round(bps / 1000) : null;
  }
  // One row per download run (/telemetry, type copy), so a failure in a viewer's browser reaches the
  // server with its reason (2026-11-09: bob's left no trace; Jellyfin logs only that one began).
  function copyReport(job, plan, outcome, e) {
    var rec = job.rec,
      mb = function (b) {
        return b == null ? null : Math.round(b / 1e5) / 10;
      };
    var secs = (Date.now() - job.t0) / 1000,
      got = rec && job.from != null ? rec.bytes - job.from : null;
    try {
      shareReport(
        outcome,
        {
          item: rec ? rec.name : plan && plan.item ? itemName(plan.item) : '',
          itemId: job.itemId,
          how: plan ? plan.how : '',
          source: job.file ? job.source || 'cache' : plan && plan.how === 'convert' ? 'jellyfin-direct' : 'jellyfin',
          reason: e ? String(e.code || e.name || 'error') : null,
          detail: e ? explain(e) : null,
          mb: rec ? mb(rec.bytes) : null,
          fromMb: mb(job.from),
          expectMb: mb(rec && (rec.expected || rec.estimate)),
          durationMs: Math.round(secs * 1000),
          rateKbps: got > 0 && secs > 1 ? Math.round((got * 8) / secs / 1000) : null,
          retries: job.drops || 0,
          stalls: job.stalls || 0,
          cuts: job.cuts && job.cuts.length ? cutsNote(job.cuts) : null,
          proto: job.proto || null,
          waitMs: job.waitMs || null,
          paced: !!job.paced,
          page: inRoom() ? 'room' : 'jellyfin',
          auto: !!job.auto,
          hidden: !!document.hidden,
          startHidden: !!job.hidden0,
          serverCheck: !!job.serverCheck,
          stopBy: outcome === 'stopped' ? job.stopBy || 'unknown' : null
        },
        'copy'
      );
    } catch (x) {}
    heldSoon();
  }
  // -- what changes the copies held, and what's held (2026-11-11: the 11-10 night's deletes left no
  // trace, and a second browser profile looked like the same browser) --
  // copyEvent: action deleted | not-deleted | watched | unwatched | cleaned (start-up: a partial that
  // can't resume, an orphaned folder), reason (watched, stale, hand, season, series, played, ...),
  // auto: done by itself, not a click. Sent once the viewer is known (a start-up cleanup runs first).
  function whenUser(fn, n) {
    var a = api(),
      name = null;
    try {
      name = a && a._currentUser && a._currentUser.Name;
    } catch (e) {}
    if (name || (n || 0) >= 30) return fn();
    setTimeout(function () {
      whenUser(fn, (n || 0) + 1);
    }, 2000);
  }
  var EVENTS_MAX = 60,
    eventsSent = 0; // a page's copyevent rows (a start-up sweep of many orphans)
  function copyEvent(action, rec, reason, e, auto) {
    heldSoon();
    if (++eventsSent > EVENTS_MAX) return;
    var row = {
      item: rec.name || '',
      itemId: rec.itemId || null,
      reason: reason,
      mb: rec.bytes != null ? Math.round(rec.bytes / 1e5) / 10 : null,
      page: inRoom() ? 'room' : 'jellyfin',
      store: storeKind(),
      auto: !!auto,
      detail: e ? String(e.name && e.name !== 'Error' ? e.name + ': ' : '') + explain(e) : null
    };
    whenUser(function () {
      try {
        shareReport(action, row, 'copyevent');
      } catch (x) {}
    });
  }
  // copies: at start (once the index is read) and a few minutes after a change, at most every HELD_MS
  var HELD_MS = 5 * 60000,
    HELD_AFTER_MS = 60000,
    held = { t: null, at: 0, started: false };
  function heldSoon(reason) {
    if (reason === 'start') {
      if (held.started) return;
      held.started = true;
      whenUser(function () {
        heldReport('start');
      });
      return;
    }
    if (!held.started || held.t) return;
    held.t = setTimeout(
      function () {
        held.t = null;
        heldReport('change');
      },
      Math.max(HELD_AFTER_MS, held.at + HELD_MS - Date.now())
    );
  }
  function heldReport(reason) {
    if (!st.idx) return;
    held.at = Date.now();
    var sum = heldSummary(st.idx.copies, st.idx.rolls),
      a = api(),
      dev = null;
    try {
      dev = a && a.deviceId ? a.deviceId() : null;
    } catch (e) {}
    var sto = navigator.storage || {},
      mb = function (b) {
        return b ? Math.round(b / 1e6) : null;
      };
    Promise.all([
      sto.estimate
        ? sto.estimate().then(null, function () {
            return null;
          })
        : null,
      sto.persisted
        ? sto.persisted().then(null, function () {
            return null;
          })
        : null
    ]).then(function (r) {
      var est = r[0] || {};
      try {
        shareReport(
          'held',
          {
            reason: reason,
            deviceId: dev,
            page: inRoom() ? 'room' : 'jellyfin',
            store: storeKind(),
            copies: sum.copies,
            complete: sum.complete,
            partials: sum.partials,
            stales: sum.stales,
            watchedN: sum.watchedN,
            rolls: sum.rolls,
            mb: Math.round(sum.bytes / 1e5) / 10,
            held: sum.held,
            budgetMb: mb(budgetSet() * 1073741824),
            usedMb: mb(est.usage),
            quotaMb: mb(est.quota),
            persisted: r[1] === true
          },
          'copies'
        );
      } catch (x) {}
    });
  }
  // What the browser lets this site keep, and what's in use (navigator.storage.estimate: the whole site's,
  // every room and tab of it, not one page's): a `storage` row. freeMb: what's left of that; copiesMb: what
  // the party copies hold; budgetMb: what the viewer lets them take (Storage for copies); leftMb: what
  // they may still take, the smaller of the two. reason: start | used (it moved by STORAGE_STEP_MB, or an
  // hour went by: looked at every STORAGE_EVERY_MS) | full (a download had no room).
  var STORAGE_EVERY_MS = 10 * 60000,
    STORAGE_STEP_MB = 50,
    STORAGE_MAX_MS = 3600000,
    storageLast = { at: 0, used: null, fullAt: 0 };
  function storageReport(reason) {
    var sto = navigator.storage;
    if (!sto || !sto.estimate) return resolved();
    if (reason === 'full') {
      if (Date.now() - storageLast.fullAt < 60000) return resolved();
      storageLast.fullAt = Date.now();
    }
    return Promise.all([
      sto.estimate(),
      sto.persisted
        ? sto.persisted().then(null, function () {
            return false;
          })
        : false
    ])
      .then(function (r) {
        var row = storageRow(r[0], usedBytes(), budgetSet() * 1073741824, storeKind());
        if (
          reason === 'used' &&
          storageLast.used != null &&
          Math.abs(row.usedMb - storageLast.used) < STORAGE_STEP_MB &&
          Date.now() - storageLast.at < STORAGE_MAX_MS
        )
          return;
        storageLast.at = Date.now();
        storageLast.used = row.usedMb;
        var a = api(),
          dev = null;
        try {
          dev = a && a.deviceId ? a.deviceId() : null;
        } catch (e) {}
        row.reason = reason;
        row.deviceId = dev;
        row.page = inRoom() ? 'room' : 'jellyfin';
        row.store = storeKind();
        row.persisted = r[1] === true;
        shareReport('storage', row, 'storage');
      })
      .then(null, function () {});
  }
  function spellNote() {
    // a share job seen starting, or gone
    var j = shareJob(),
      sp = share.spell;
    if (sp && sp.job !== j) {
      share.spell = null;
      share.endedAt = Date.now();
      shareReport('stop', {
        reason: share.why || (sp.job.rec && sp.job.rec.complete ? 'done' : 'ended'),
        mode: sp.mode,
        item: sp.item,
        ahead: Math.round(share.ahead),
        mb: Math.round((sp.job.shareBytes || 0) / 1e5) / 10
      });
    }
    if (j && !share.spell) {
      share.spell = { job: j, mode: share.mode, item: st.items[j.itemId] ? itemName(st.items[j.itemId]) : '' };
      shareReport('start', {
        mode: share.mode,
        item: share.spell.item,
        ahead: Math.round(share.ahead),
        rateKbps: share.mode === 'mid' ? kbps(share.rateBps) : 0,
        pipeKbps: kbps(share.pipe),
        contentKbps: kbps(share.content)
      });
    }
  }
  // the episodes worth starting now: each one's remaining bytes (its runtime at the copy's bitrate,
  // less what's saved) must fit what the windows bring before it plays (shareBudget); full speed is
  // the fastest this tab has downloaded unpaced, else the pipe as abr-lite sees it
  function shareCandidates(eps) {
    var P = shareParams(),
      runs = [],
      need = [];
    eps.forEach(function (ep) {
      var ms = (ep.MediaSources || [])[0] || {},
        run = (ep.RunTimeTicks || ms.RunTimeTicks || 0) / 1e7;
      var bps = ms.Bitrate || 0,
        rec = st.idx && st.idx.copies[String(ep.Id).toLowerCase()];
      if (quality() === 'small' && bps > SMALL_BPS) bps = SMALL_BPS;
      runs.push(run);
      need.push((run * bps) / 8 - (rec ? rec.bytes || 0 : 0));
    });
    var budget = shareBudget(share.left, runs, {
      capS: share.peak,
      startS: P.startS,
      calmS: P.calmMs / 1000,
      tailBps: peakBps * 8 || share.pipe,
      midBps: sharePace(share.pipe, share.content, P)
    });
    return eps.filter(function (ep, k) {
      return budget[k] === null || need[k] <= budget[k];
    });
  }
  function shareTick() {
    var v = playerVideo(),
      now = Date.now(),
      j = shareJob(),
      pid = playingId();
    var streamOn = !!(v && pid && !v.ended && !isCopyUrl(v.currentSrc || v.src));
    if (!shareOn() || !st.enabled || !ahead() || !st.idx || !streamOn) {
      share.mode = null;
      share.hist = [];
      if (j) shareStop(shareOn() ? 'no-stream' : 'off');
      spellNote();
      return;
    }
    var P = shareParams(),
      a = bufferAhead(v.buffered, v.currentTime),
      dur = itemDuration(v);
    share.hist.push([now, a]);
    while (share.hist.length && now - share.hist[0][0] > SHARE.fallWindowMs) share.hist.shift();
    var top = a;
    share.hist.forEach(function (h) {
      if (h[1] > top) top = h[1];
    });
    if (a > share.peak) share.peak = a; // the deepest bank this item: its tail's length
    var g = shareGate(
      {
        ahead: a,
        toEnd: dur > 0 ? Math.max(0, dur - v.currentTime - a) : Infinity,
        calmMs: now - share.calmAt,
        fall: top - a,
        sharing: !!j
      },
      P
    );
    var abr = null;
    try {
      abr = host().stream();
    } catch (e) {}
    share.mode = g.go ? g.mode : null;
    share.ahead = a;
    share.left = dur > 0 ? Math.max(0, dur - v.currentTime) : 0;
    share.pipe = abr ? abr.pipeBps() : null;
    share.content = abr ? abr.contentBps() : null;
    share.rateBps = share.mode === 'mid' ? sharePace(share.pipe, share.content, P) : 0;
    if (j && !g.go) shareStop(g.why);
    spellNote();
    if (j || !g.go || st.job || share.busy || now < share.retryAt) return;
    var fromId = pid;
    // in a room, nothing listed yet (the room hands its list over once it has looked the shows up):
    // just not now -- no quiet spell, which a new list would only have to wait out
    if (
      inRoom() &&
      !room.list.some(function (e) {
        return String(e.Id).toLowerCase() !== fromId;
      })
    )
      return;
    var still = function () {
      return shareOn() && share.mode !== null && playingId() === fromId && !!playerVideo();
    };
    share.busy = true;
    share.why = null;
    // what comes next: the episodes after this one, or in a party room the room's shows' list
    (inRoom()
      ? resolved(
          room.list.filter(function (e) {
            return e.Type !== 'Movie' && String(e.Id).toLowerCase() !== fromId;
          })
        )
      : getItem(fromId).then(function (item) {
          return item.Type === 'Episode' && item.SeriesId && still()
            ? episodesFrom(item.SeriesId, fromId, ahead(), false)
            : [];
        })
    )
      .then(function (eps) {
        var c = shareCandidates(eps);
        share.looked = { eps: eps.length, candidates: c.length, at: Date.now() }; // (what the last look found: tests, devtools)
        return autoFetch(c, still, true);
      })
      .then(
        function (r) {
          share.busy = false;
          if (share.looked) share.looked.result = r;
          // stopped by the bank running low: a minute on (no flapping); by a stall, a seek or a stream:
          // the calm after it is the wait; nothing to fetch: later
          var w = share.why;
          share.retryAt =
            Date.now() +
            (w === 'low' || w === 'falling'
              ? SHARE_RETRY_MS
              : w
                ? 0
                : r === 'more'
                  ? 0
                  : r === 'none'
                    ? SHARE_QUIET_MS
                    : SHARE_RETRY_MS);
          spellNote();
        },
        function () {
          share.busy = false;
          share.retryAt = Date.now() + SHARE_RETRY_MS;
        }
      );
  }

  // -- watched copies: an episode played from its copy past the watched line is deleted once no
  // player has shown it for GRACE_MS (wp_lc_clean=off: not marked, kept); a movie is marked too,
  // and deleted after movieMs() (kept by default). Coming back to it within that plays the copy and
  // restarts the wait. The mark and when it was last on screen are saved in the index, so a tab
  // closed at the end of the night deletes it at its next start, and a reload mid-episode (back on
  // screen in seconds) keeps it. Marked or unmarked by hand too, from the copies list.
  var WATCHED_PCT = 0.9; // Jellyfin's own "played" line (MaxResumePct, 90 on server)
  var WATCH_TICK_MS = 1500,
    GRACE_MS = 10 * 60000,
    SEEN_EVERY_MS = 60000,
    SERVED_MS = 30000;
  var dropping = {}; // itemId -> a delete is under way
  var dropFailed = {}; // itemId -> its failed delete was reported (sweepWatched retries every tick)
  function cleanOn() {
    return pref('wp_lc_clean', 'on') !== 'off';
  }
  // the watched line and the grace period (tests only set wp_lc_watched_pct / wp_lc_grace_ms)
  function watchedPct() {
    var n = +pref('wp_lc_watched_pct', 0);
    return n > 0 && n < 1 ? n : WATCHED_PCT;
  }
  function graceMs() {
    var n = +pref('wp_lc_grace_ms', 0);
    return n > 0 ? n : GRACE_MS;
  }
  // the player showing this blob URL: jellyfin-web reuses one <video> across episodes and the call
  // has <video> tiles of its own, so a copy is on screen exactly when some video plays its URL
  function videoOn(url) {
    var vs = document.querySelectorAll('video');
    for (var i = 0; i < vs.length; i++) {
      if ((vs[i].currentSrc || vs[i].src || '').split('#')[0] === url) return vs[i]; // (#t=: a start position)
    }
    return null;
  }
  function watchTick() {
    var w = st.watch,
      now = Date.now();
    if (w) {
      var v = videoOn(w.url),
        rec = st.idx && st.idx.copies[w.id];
      if (v) {
        w.miss = 0;
        if (v.currentTime > w.max) w.max = v.currentTime;
        if (v.duration > 0 && isFinite(v.duration)) w.dur = v.duration;
        if (rec && !rec.watched && (w.episode ? cleanOn() : true) && watchedEnough(w.max, w.dur, watchedPct())) {
          rec.watched = rec.seen = now;
          saveIndex();
          emit();
          copyEvent('watched', rec, 'played', null, true);
        } else if (rec && rec.watched && now - (rec.seen || 0) >= SEEN_EVERY_MS) {
          rec.seen = now;
          saveIndex();
        }
      } else if (++w.miss >= 2) {
        // (one miss: a gap between src swaps isn't leaving)
        st.watch = null;
        if (rec && rec.watched) {
          rec.seen = now;
          saveIndex();
        } // the grace period starts now
      }
    }
    if (!st.watch) {
      var id = st.playing,
        u = id && st.urls[id];
      var wr = st.idx && st.idx.copies[id];
      if (u && wr && videoOn(u.url))
        st.watch = { id: id, url: u.url, max: 0, dur: 0, miss: 0, episode: copyMeta(wr).kind === 'episode' };
    }
    sweepWatched(now);
  }
  // on screen, or served moments ago and about to show (st.playing stays the last one served)
  function onScreen(itemId, now) {
    return (st.watch && st.watch.id === itemId) || (itemId === st.playing && now - (st.playingAt || 0) < SERVED_MS);
  }
  // What the party rooms this viewer may join are on (/copies/rooms, every ROOMS_EVERY_MS): a watched
  // copy of one stays (2026-11-26: a room left on an episode bob had watched; their copy of it
  // went from another room's page at the next start, then the room streamed it). The sweep waits
  // for the first answer, at most ROOMS_WAIT_MS: a room's own player asks for its copy only after
  // Jellyfin's PlaybackInfo, which can come after the sweep's first tick.
  var ROOMS_EVERY_MS = 2 * 60000,
    ROOMS_WAIT_MS = 30000;
  var roomsOn = { items: null, at: 0, busy: false, since: Date.now() }; // items: {itemId: true}, null until heard
  function askRooms(now) {
    if (roomsOn.busy || (roomsOn.at && now - roomsOn.at < ROOMS_EVERY_MS) || !token()) return;
    roomsOn.busy = true;
    fetch(BASE + '/copies/rooms', {
      method: 'POST',
      body: JSON.stringify({ token: token(), user: userName() }),
      cache: 'no-store'
    })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(
        function (j) {
          if (!j || !j.ok || !(j.items instanceof Array)) return;
          var m = {};
          j.items.forEach(function (id) {
            if (typeof id === 'string') m[id.toLowerCase()] = true;
          });
          roomsOn.items = m;
        },
        function () {}
      )
      .then(function () {
        roomsOn.busy = false;
        roomsOn.at = Date.now();
      });
  }
  // watched copies off screen long enough (also the ones from an earlier sitting)
  function sweepWatched(now) {
    if (!st.idx) return;
    askRooms(now);
    if (roomsOn.items === null && now - roomsOn.since < ROOMS_WAIT_MS) return;
    var o = { clean: cleanOn(), graceMs: graceMs(), movieMs: movieMs(), roomItems: roomsOn.items };
    Object.keys(st.idx.copies).forEach(function (k) {
      var r = st.idx.copies[k];
      if (dropping[k] || onScreen(k, now)) return;
      if (dueForDrop(r, now, o)) dropWatched(r);
    });
  }
  // (an outdated copy isn't marked deleted here: episodes ahead may fetch the new file)
  function dropWatched(rec) {
    if (st.job && st.job.itemId === rec.itemId) return;
    var stale = !!rec.stale;
    var u = st.urls[rec.itemId];
    if (u && videoOn(u.url)) return; // on screen again
    dropping[rec.itemId] = true;
    revoke(rec.itemId);
    return root(false)
      .then(function (r) {
        return r.removeEntry(rec.dir, { recursive: true }).catch(function (e) {
          if (!e || e.name !== 'NotFoundError') throw e;
        });
      })
      .then(
        function () {
          var cur = st.idx && st.idx.copies[rec.itemId];
          if (cur && cur.added === rec.added) delete st.idx.copies[rec.itemId]; // (not a newer copy of it)
          if (st.idx && !stale) st.idx.done[rec.itemId] = Date.now();
          copyEvent('deleted', rec, stale ? 'stale' : 'watched', null, true);
          toast(
            stale
              ? 'Deleted your outdated copy of ' + rec.name + ' (the library file changed).'
              : 'Deleted your copy of ' + rec.name + ': watched.'
          );
          return saveIndex().then(emit);
        },
        function (e) {
          // no access now (a folder): kept, marked, tried again later
          if (!dropFailed[rec.itemId]) {
            dropFailed[rec.itemId] = true;
            copyEvent('not-deleted', rec, stale ? 'stale' : 'watched', e, true);
          }
        }
      )
      .then(function () {
        delete dropping[rec.itemId];
      });
  }

  // -- live audio: another track of the original, from the watch party server, over the copy --
  // A copy holds one audio track, and Chrome can't switch tracks inside a file: picking another
  // makes jellyfin-web ask again (PlaybackInfo with AudioStreamIndex). Then the copy keeps playing
  // the picture, its own sound is turned off, and a hidden <audio> plays the picked track from
  // /copies/audio, held on the video's clock: started LEAD s ahead at the video's position, then
  // its rate nudged by the drift, restarted past MAX_DRIFT_S (a seek). The copy's own sound goes
  // off by shadowing muted/volume on that one <video>, so jellyfin-web's volume controls keep
  // working (they drive the live track) and nothing goes through Web Audio. Spike numbers:
  // scripts/spikes/live-audio (lip sync within ±15 ms after CAL; ~0.5 s quiet after a seek).
  var LIVE_CAL_S = 0.025,
    LIVE_MAX_DRIFT_S = 0.25,
    LIVE_TICK_MS = 50,
    LIVE_START_MS = 8000;
  var LIVE_STALL_MS = 4000,
    LIVE_RESTARTS_MAX = 12; // restarts a minute before it's given up
  // play() early by as long as this browser takes to start sounding: the <audio>'s clock stands at
  // 0 until its output runs. 35 ms to begin with (every e2e start then began -36..-38 ms behind,
  // the rest the rate nudge closes in ~2 s); learned from each start, since some outputs take far
  // longer -- 2026-10-18 e2e, a fresh element sounded ~300 ms after play(), so every start was judged
  // 250 ms late and restarted until it gave up (Bluetooth headphones are slow too)
  var LIVE_START_EARLY_S = 0.035,
    LIVE_EARLY_MAX_S = 0.5;
  var liveEarly = LIVE_START_EARLY_S;
  var liveLead = LIVE_LEAD_MIN_S; // learned: liveLeadFor the last answer
  var liveT = null;
  function liveArm(rec, tr, url) {
    var L = st.live;
    if (L && L.itemId === rec.itemId && L.index === tr.index && L.url === url) return; // (a reload on it)
    liveDisarm();
    var au = new Audio();
    au.preload = 'auto';
    L = st.live = {
      itemId: rec.itemId,
      index: tr.index,
      pos: tr.pos,
      name: trackName(tr),
      own: trackName({ lang: rec.audio.lang, title: rec.audio.name }),
      url: url,
      au: au,
      video: null,
      ticket: null,
      base: 0,
      waiting: true,
      reqAt: Date.now(),
      d: null,
      restarts: [],
      errors: 0,
      lowSince: 0
    };
    au.addEventListener('error', function () {
      if (st.live === L) liveError(L);
    });
    au.addEventListener('canplay', function () {
      // the answer is in: how long it took sets the next lead
      if (st.live === L && L.waiting && !L.heard) {
        L.heard = true;
        liveLead = liveLeadFor((Date.now() - L.reqAt) / 1000);
      }
    });
    au.addEventListener('ended', function () {
      // (the server ended it early, not the episode's end)
      var v = L.video;
      if (st.live === L && v && !v.ended && v.duration - v.currentTime > 2) liveRestart(L);
    });
    liveTicket(rec.itemId).then(
      function (t) {
        if (st.live === L) {
          L.ticket = t;
          L.reqAt = Date.now();
        }
      },
      function () {
        if (st.live === L) liveFail(L, 'ticket');
      }
    );
    clearInterval(liveT);
    liveT = setInterval(liveTick, LIVE_TICK_MS);
  }
  function liveDisarm() {
    var L = st.live;
    if (!L) return;
    st.live = null;
    clearInterval(liveT);
    liveT = null;
    try {
      L.au.pause();
      L.au.removeAttribute('src');
      L.au.load();
    } catch (e) {}
    unshadow(L.video);
  }
  function liveTicket(itemId, fresh) {
    var have = st.tickets[itemId];
    if (have && !fresh && have.exp > Date.now()) return resolved(have.t);
    return fetch(BASE + '/copies/audio/ticket', {
      method: 'POST',
      body: JSON.stringify({ token: token(), item: itemId }),
      cache: 'no-store'
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (!j || !j.ok || !j.ticket) throw err('ticket');
        st.tickets[itemId] = { t: j.ticket, exp: Date.now() + Math.max(60, (j.ttl || 0) - 120) * 1000 };
        return j.ticket;
      });
  }
  function liveRestart(L) {
    var v = L.video,
      now = Date.now();
    if (!v || !L.ticket) return;
    L.restarts = L.restarts.filter(function (t) {
      return now - t < 60000;
    });
    L.restarts.push(now);
    if (L.restarts.length > LIVE_RESTARTS_MAX) {
      liveFail(L, 'unstable');
      return;
    }
    L.base = v.currentTime + (v.paused ? 0 : liveLead + liveEarly);
    L.waiting = true;
    L.reqAt = now;
    L.lowSince = 0;
    L.heard = false;
    L.au.src = BASE + '/copies/audio?t=' + encodeURIComponent(L.ticket) + '&a=' + L.pos + '&start=' + L.base.toFixed(3);
    L.au.load();
  }
  function liveError(L) {
    if (++L.errors > 1) {
      liveFail(L, 'error');
      return;
    } // twice without playing in between
    liveTicket(L.itemId, true).then(
      function (t) {
        if (st.live === L) {
          L.ticket = t;
          liveRestart(L);
        }
      }, // (a stale ticket)
      function () {
        if (st.live === L) liveFail(L, 'ticket');
      }
    );
  }
  // back to the copy's own sound
  function liveFail(L, why) {
    if (st.live !== L) return;
    if (why === 'autoplay') {
      toast('Click the picture to hear ' + L.name + ' (the browser wants a click first).');
      unshadow(L.video);
      L.waiting = true;
      L.blocked = true;
      document.addEventListener(
        'pointerdown',
        function () {
          if (st.live === L) {
            L.blocked = false;
            L.restarts = [];
            liveRestart(L);
          }
        },
        { once: true, capture: true }
      );
      return;
    }
    toast("Couldn't play " + L.name + ' live (' + why + ") — back to your copy's " + (L.own || 'own sound') + '.');
    liveDisarm();
  }
  function liveTick() {
    var L = st.live;
    if (!L) return;
    var v = L.video || (L.video = videoOn(L.url));
    if (!v) {
      if (Date.now() - L.reqAt > 30000) liveDisarm();
      return;
    }
    if (!L.ticket || L.blocked) return;
    var au = L.au,
      now = Date.now();
    if (v.paused || v.seeking || v.readyState < 3) {
      if (!au.paused) au.pause();
      return;
    }
    var vt = v.currentTime;
    if (L.waiting) {
      if (!au.getAttribute('src')) {
        liveRestart(L);
        return;
      } // first start
      if (vt > L.base + 0.2) {
        // missed it: again once the answer is in (with the lead it taught), not before
        if (au.readyState >= 3) liveRestart(L);
        else if (now - L.reqAt > LIVE_START_MS) liveFail(L, 'no answer');
        return;
      }
      if (au.readyState >= 3 && vt >= L.base - liveEarly) {
        L.waiting = false;
        L.sounding = false;
        L.playAt = now;
        au.playbackRate = v.playbackRate;
        au.play().then(
          function () {
            if (st.live === L) {
              L.errors = 0;
              shadow(v, L);
            }
          },
          function (e) {
            if (st.live === L) liveFail(L, e && e.name === 'NotAllowedError' ? 'autoplay' : 'play');
          }
        );
      } else if (now - L.reqAt > LIVE_START_MS) liveFail(L, 'no answer');
      return;
    }
    if (au.readyState < 3) {
      // starved while the picture plays
      L.lowSince = L.lowSince || now;
      if (now - L.lowSince > LIVE_STALL_MS) liveFail(L, 'stalled');
      return;
    }
    L.lowSince = 0;
    if (au.paused) au.play().catch(function () {});
    var d = au.currentTime + L.base - vt - LIVE_CAL_S; // + : the live track runs ahead
    if (!L.sounding) {
      // not judged before it sounds; then how late it began teaches the next start
      if (au.currentTime <= 0) {
        if (now - L.playAt > LIVE_STALL_MS) liveFail(L, 'stalled');
        return;
      }
      L.sounding = true;
      liveEarly = Math.max(0, Math.min(LIVE_EARLY_MAX_S, liveEarly - d));
    }
    L.d = d;
    if (Math.abs(d) > LIVE_MAX_DRIFT_S) {
      liveRestart(L);
      return;
    }
    au.playbackRate = v.playbackRate * (1 - Math.max(-0.05, Math.min(0.05, d * 0.5)));
  }
  // The copy's own sound off without touching what jellyfin-web sees: muted/volume on this one
  // element read and write a virtual pair that drives the live track; the real element stays
  // muted. Undone on any other src (jellyfin-web reuses the <video> for the next item) or a fallback.
  var MUTED = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted');
  var VOLUME = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
  function shadow(v, L) {
    if (!v || v.__wpLive) return;
    var virt = (v.__wpLive = { muted: MUTED.get.call(v), volume: VOLUME.get.call(v), L: L });
    var mirror = function () {
      L.au.muted = virt.muted;
      L.au.volume = virt.volume;
    };
    var changed = function () {
      mirror();
      v.dispatchEvent(new Event('volumechange'));
    };
    Object.defineProperty(v, 'muted', {
      configurable: true,
      get: function () {
        return virt.muted;
      },
      set: function (x) {
        virt.muted = !!x;
        changed();
      }
    });
    Object.defineProperty(v, 'volume', {
      configurable: true,
      get: function () {
        return virt.volume;
      },
      set: function (x) {
        virt.volume = +x;
        changed();
      }
    });
    virt.onload = function () {
      var src = (v.currentSrc || v.src || '').split('#')[0];
      if (st.live !== L || src !== L.url) {
        if (st.live === L) liveDisarm();
        else unshadow(v);
      }
    };
    v.addEventListener('loadstart', virt.onload);
    MUTED.set.call(v, true);
    mirror();
  }
  function unshadow(v) {
    var virt = v && v.__wpLive;
    if (!virt) return;
    v.removeEventListener('loadstart', virt.onload);
    delete v.muted;
    delete v.volume;
    delete v.__wpLive;
    VOLUME.set.call(v, virt.volume);
    MUTED.set.call(v, virt.muted);
  }

  // this tab is about to stream (no copy for what it plays): give it the bandwidth back
  function streaming(body) {
    if (body) {
      try {
        if (JSON.parse(body).IsPlayback === false) return;
      } catch (e) {}
    }
    liveDisarm();
    idle.streamAt = Date.now();
    tell({ streaming: 1 });
    shareCalm();
    share.retryAt = 0;
    share.peak = 0; // (a new item: its own spells, after the calm)
    if (shareJob()) share.why = 'stream';
    pauseAuto();
  }
  // An automatic download gives the bandwidth back to a stream: stopped, its committed parts kept to
  // resume at the next idle spell when it can, and not counted as one of its NEXT_TRIES (a pause/play
  // or two would otherwise give an episode up for good). Verifying: every byte is already here.
  function pauseAuto() {
    var j = st.job;
    if (!(j && j.auto && j.state !== 'verifying')) return;
    if (next.tries[j.itemId] > 0) next.tries[j.itemId]--;
    stop('stream');
    toast(
      canResume(j.rec)
        ? "Paused downloading ahead: you're streaming. It picks up where it stopped."
        : "Stopped downloading ahead: you're streaming now."
    );
  }
  // A conversion is written whole into Jellyfin's transcode cache (ffmpeg runs ahead at ~80x) and
  // stays there after the download until the daily cleanup — measured 2026-10-13, 13 finished
  // copies still cached. Stopping the encoding by the download's own device + play session deletes
  // it (204, file gone). Best effort; a record keeps the ids until it worked.
  function freeServerCopy(rec) {
    var dl = rec && rec.dl;
    if (!dl || !api()) return;
    fetch(
      serverUrl(
        'Videos/ActiveEncodings?deviceId=' +
          encodeURIComponent(dl.device) +
          '&playSessionId=' +
          encodeURIComponent(dl.session)
      ),
      { method: 'DELETE', headers: { 'X-Emby-Token': token() } }
    ).then(
      function (r) {
        if (r.ok && rec.dl === dl) {
          delete rec.dl;
          saveIndex();
        }
      },
      function () {}
    );
  }
  function explain(e) {
    var c = e && e.code;
    if (c === 'forbidden')
      return 'your Jellyfin account isn\'t allowed to download (ask the server owner to turn on "Allow media downloading").';
    if (c === 'space') return e.message + '.';
    if (c === 'refuse') return 'Jellyfin has no single-file version of this for this browser.';
    if (c === 'slot') return slotText(e.busy);
    if (c === 'slotdown')
      return e.message === 'auth'
        ? "the watch party server couldn't confirm your Jellyfin sign-in — reload the page and try again."
        : "couldn't book the conversion with the watch party server — try again.";
    if (c === 'permission') return 'no permission for the copies folder.';
    if (c === 'nofolder') return 'pick a folder first.';
    if (c === 'unsupported') return "this browser can't store copies there.";
    if (c === 'short') return 'the copy came out incomplete (' + (e.message || 'size mismatch') + ').';
    if (c === 'probe')
      return "couldn't check the saved copy plays (" + ((e.message !== 'probe' && e.message) || 'no answer') + ').';
    if (e && e.name === 'QuotaExceededError') return 'out of storage space.';
    return (e && (e.message || e.code)) || 'unknown error';
  }
  // why: who stopped it, for its copy row (stopBy): the copies dialog's Stop (user, the default), a
  // stream starting (stream), another tab streaming (other-tab), the share giving way (share:<why>),
  // Streaming only turned on (stream-only), its copy deleted (delete), the store switched (store)
  function stop(why) {
    if (!st.job) return;
    if (!st.job.stopBy) st.job.stopBy = typeof why === 'string' && why ? why.slice(0, 24) : 'user';
    st.job.ctrl.abort();
  }
  // Delete copies (one, a season, a series): the store's root once (a folder store may ask for
  // permission, and only right after the click), the index once. An episode deleted by hand isn't
  // downloaded ahead again (idx.done); a whole series deleted is no longer followed.
  function remove(itemId) {
    return removeMany([itemId]);
  }
  function removeMany(ids, seriesId) {
    var recs = ids
      .map(function (id) {
        return st.idx && st.idx.copies[id];
      })
      .filter(Boolean);
    if (!recs.length) return resolved();
    if (st.job && ids.indexOf(st.job.itemId) >= 0) stop('delete');
    recs.forEach(function (rec) {
      revoke(rec.itemId);
      delete st.idx.copies[rec.itemId];
      if (copyMeta(rec).kind === 'episode' || inRoom()) st.idx.done[rec.itemId] = Date.now(); // (a room's listed movie comes by itself too)
    });
    if (seriesId) {
      // (an entry, not a deletion: mergeIndex)
      st.idx.follow[seriesId] = { name: (st.idx.follow[seriesId] || {}).name || '', at: Date.now(), off: true };
    }
    var why = seriesId ? 'series' : recs.length > 1 ? 'season' : 'hand';
    return root(true)
      .then(
        function (r) {
          return Promise.all(
            recs.map(function (rec) {
              return r.removeEntry(rec.dir, { recursive: true }).then(
                function () {
                  copyEvent('deleted', rec, why);
                },
                function (e) {
                  if (e && e.name === 'NotFoundError') copyEvent('deleted', rec, why);
                  else copyEvent('not-deleted', rec, why, e);
                }
              );
            })
          );
        },
        function (e) {
          recs.forEach(function (rec) {
            copyEvent('not-deleted', rec, why, e);
          });
        }
      )
      .then(saveIndex)
      .then(emit, emit);
  }
  // marked watched by hand (it then goes like one watched: an episode after the grace period if
  // "delete once watched" is on, a movie after its days), or unmarked (kept)
  function markWatched(itemId, on) {
    var rec = st.idx && st.idx.copies[itemId];
    if (!rec) return;
    if (on) rec.watched = rec.seen = Date.now();
    else {
      delete rec.watched;
      delete rec.seen;
    }
    saveIndex();
    emit();
    copyEvent(on ? 'watched' : 'unwatched', rec, 'hand');
  }

  // ---- UI ----
  var listeners = [];
  function emit() {
    managerChanged();
    renderButton();
    listeners.forEach(function (f) {
      try {
        f();
      } catch (e) {}
    });
  }
  // A download's progress (twice a second): the numbers in place, not the whole dialog. Rebuilt
  // that often, the dialog jumped back to its top and closed any open menu (2026-10-19 party).
  function emitProgress() {
    var job = st.job,
      p = job && jobProgress(job);
    if (LC.dlg && p) {
      var bar = LC.dlg.querySelector('[data-lc-bar="' + job.itemId + '"]'),
        txt = LC.dlg.querySelector('[data-lc-prog="' + job.itemId + '"]');
      if (bar) bar.style.width = (p.pct || 0) + '%';
      if (txt && txt.textContent !== p.text) txt.textContent = p.text;
      var tot = LC.dlg.querySelector('[data-lc-total]');
      if (tot) {
        var t = copiesTotal();
        if (tot.textContent !== t) tot.textContent = t;
      }
    }
    renderButton();
    listeners.forEach(function (f) {
      try {
        f();
      } catch (e) {}
    });
  }
  // what the progress card says: {pct (0-99, or null when the size isn't known), text}
  function jobProgress(job) {
    var target = job.rec ? job.rec.expected || job.rec.estimate : 0,
      got = job.sink ? job.sink.bytes() : job.rec ? job.rec.bytes : 0;
    var pct = target ? Math.min(99, Math.floor((got / target) * 100)) : null;
    var eta = job.speed > 0 && target ? fmtEta((target - got) / job.speed) : '';
    return {
      pct: pct,
      text:
        job.state === 'planning'
          ? 'Asking Jellyfin…'
          : job.state === 'verifying'
            ? job.waitShown
              ? 'Downloaded. Checking the copy when this tab is in front…'
              : 'Checking the copy…'
            : job.state === 'retrying'
              ? 'Connection lost — retrying from ' + fmtBytes(job.rec.bytes) + '…'
              : (pct != null ? pct + '% · ' : '') +
                fmtBytes(got) +
                (target ? ' of ' + (job.rec.expected ? '' : '~') + fmtBytes(target) : '') +
                (job.speed > 0 ? ' · ' + fmtBytes(job.speed) + '/s' : '') +
                (eta ? ' · ' + eta + ' left' : '')
    };
  }
  // the copies list's last line: how many, how big (the one under way counted as far as it got)
  function copiesTotal() {
    var copies = st.idx
        ? Object.keys(st.idx.copies).map(function (k) {
            return st.idx.copies[k];
          })
        : [],
      total = 0;
    copies.forEach(function (rec) {
      total += st.job && st.job.itemId === rec.itemId && st.job.sink ? st.job.sink.bytes() : rec.bytes;
    });
    var rolled = rollHeld(),
      nr = st.idx ? Object.keys(st.idx.rolls || {}).length : 0;
    return (
      copies.length +
      ' cop' +
      (copies.length === 1 ? 'y' : 'ies') +
      ', ' +
      fmtBytes(total) +
      (nr ? '; ' + nr + ' movie' + (nr === 1 ? '' : 's') + ' in pieces, ' + fmtBytes(rolled) : '') +
      ' (party copies may use ' +
      fmtBytes(budget()) +
      ').'
    );
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function ensureStyles() {
    if (document.getElementById('wp-lc-style')) return;
    var s = el('style');
    s.id = 'wp-lc-style';
    s.textContent =
      // the manager's dialog: the page's own palette where it has one (a party room's, room.css), so the
      // dialog is of a piece with the room; above the room's panels and the chat's dock, as Edit room is
      '.wp-lc-back{position:fixed;inset:0;z-index:2147483100;background:rgba(5,5,8,.7);display:flex;align-items:center;justify-content:center;font:14px/1.45 var(--wp-sans,system-ui,-apple-system,sans-serif);accent-color:var(--wp-accent,#00a4dc);color-scheme:dark}' +
      '.wp-lc-dlg{background:var(--wp-bg,#1f2023);color:var(--wp-text,#e8e8e8);border:1px solid var(--wp-line,#3a3b3f);border-radius:12px;width:min(560px,calc(100vw - 32px));max-height:calc(100vh - 48px);overflow:auto;padding:18px 20px;box-shadow:0 12px 40px rgba(0,0,0,.5)}' +
      '.wp-lc-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}.wp-lc-head b{font:600 18px var(--wp-serif,inherit)}' +
      '.wp-lc-x{background:none;border:0;color:var(--wp-dim,#aaa);font-size:22px;cursor:pointer;line-height:1;padding:2px 6px}.wp-lc-x:hover{color:var(--wp-text,#fff)}.wp-lc-x .material-icons{display:block;font-size:20px}' +
      // its two tabs, and the heading over each group of settings (whose they are)
      '.wp-lc-tabs{display:flex;gap:4px;margin:14px 0 0;border-bottom:1px solid var(--wp-line,#3a3b3f)}' +
      '.wp-lc-tabs button{font:inherit;font-weight:600;color:var(--wp-dim,#a9abb2);background:none;border:0;border-bottom:2px solid transparent;border-radius:6px 6px 0 0;padding:8px 16px;cursor:pointer}' +
      '.wp-lc-tabs button:hover{color:var(--wp-text,#e8e8e8);background:rgba(255,255,255,.05)}' +
      '.wp-lc-tabs button[aria-selected="true"]{color:var(--wp-text,#e8e8e8);border-bottom-color:var(--wp-accent,#00a4dc)}' +
      '.wp-lc-h{font-weight:600;font-size:15px;margin:20px 0 2px;padding-top:16px;border-top:1px solid var(--wp-line,#3a3b3f)}.wp-lc-panel>.wp-lc-h:first-child{border-top:0;padding-top:0;margin-top:16px}.wp-lc-perm{margin-top:10px}.wp-lc-perm .wp-lc-b{margin-left:6px}' +
      '.wp-lc-link{color:var(--wp-accent,#00a4dc);white-space:nowrap}' +
      '.wp-lc-dlg :focus-visible{outline:2px solid var(--wp-accent,#00a4dc);outline-offset:2px}' +
      '.wp-lc-sec{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--wp-dim,#9a9ca3);margin:16px 0 6px}' +
      '.wp-lc-card{background:var(--wp-elev,#2a2b2f);border-radius:9px;padding:12px 14px}.wp-lc-name{font-weight:600;margin-bottom:4px}' +
      '.wp-lc-note{font-size:12.5px;color:var(--wp-dim,#a9abb2);margin-top:4px}.wp-lc-warn{color:#f5b04c}.wp-lc-ok{color:#5fd38d}' +
      '.wp-lc-bar{height:6px;background:var(--wp-elev-2,#3a3b3f);border-radius:3px;overflow:hidden;margin:8px 0 4px}.wp-lc-bar i{display:block;height:100%;background:var(--wp-accent,#00a4dc);width:0}' +
      '.wp-lc-btns{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}' +
      '.wp-lc-b{background:var(--wp-raised-hi,#3a3b3f);color:var(--wp-text,#eee);border:0;border-radius:6px;padding:7px 13px;cursor:pointer;font:inherit}.wp-lc-b:hover{filter:brightness(1.25)}' +
      '.wp-lc-b.wp-lc-pri{background:var(--wp-accent,#00a4dc);color:var(--wp-on-accent,#fff);font-weight:600}.wp-lc-b.wp-lc-pri:hover{filter:brightness(1.08)}.wp-lc-b:disabled{opacity:.5;cursor:default;filter:none}' +
      '.wp-lc-opt{display:flex;gap:8px;align-items:flex-start;margin:5px 0;cursor:pointer}.wp-lc-opt input{margin-top:3px}' +
      '.wp-lc-snd{display:flex;align-items:center;gap:8px;margin-top:6px;font-size:12.5px;color:var(--wp-dim,#a9abb2)}' +
      '.wp-lc-sel{background:var(--wp-raised-hi,#3a3b3f);color:var(--wp-text,#eee);border:0;border-radius:6px;padding:4px 8px;font:inherit;max-width:100%}' +
      '.wp-lc-row{display:flex;align-items:center;gap:10px;padding:7px 0;border-top:1px solid var(--wp-line,#34353a)}.wp-lc-row:first-child{border-top:0}' +
      '.wp-lc-row span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wp-lc-row small{color:var(--wp-dim,#9a9ca3);white-space:nowrap}' +
      '.wp-lc-row.wp-lc-sub{padding-left:14px}.wp-lc-row.wp-lc-grp span{font-weight:600}.wp-lc-row.wp-lc-grp.wp-lc-sub span{font-weight:500}' +
      '.wp-lc-b.wp-lc-sm{padding:4px 9px;font-size:12.5px}.wp-lc-b.wp-lc-danger{background:#b3402f;color:#fff}' +
      '.wp-lc-toast{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);z-index:2147483101;background:rgba(20,21,24,.92);color:#fff;padding:8px 14px;border-radius:18px;font:13px system-ui,sans-serif;pointer-events:none;transition:opacity .4s}' +
      // the details-page pill: an outlined icon + label, unlike jellyfin-web's round icon buttons
      '.wp-lc-btn.detailButton{width:auto;border-radius:2em;border:1px solid rgba(255,255,255,.3);padding:.3em .95em .3em .6em}' +
      '.wp-lc-btn.detailButton:hover{border-color:rgba(255,255,255,.6)}' +
      // jellyfin-web stacks a detail button's content in a column: ours is one line
      '.wp-lc-btn .detailButton-content{display:flex;flex-direction:row;align-items:center;gap:.4em;height:auto}' +
      '.wp-lc-btn .wp-lc-lbl{font-size:.85em;font-weight:500;white-space:nowrap}' +
      '.wp-lc-btn.wp-lc-done{border-color:rgba(95,211,141,.6)}.wp-lc-btn.wp-lc-done .detailButton-icon{color:#5fd38d}' +
      // icon only, like its neighbours, where the label won't fit (fitButton)
      '.wp-lc-btn.detailButton.wp-lc-compact{border-color:transparent}.wp-lc-btn.wp-lc-compact .wp-lc-lbl{display:none}';
    document.head.appendChild(s);
  }
  var toastT = null;
  function toast(msg, icon) {
    // the overlay's pop-up stack when it's there (read now: it may load after this), so the
    // party's notices and this one stack instead of covering each other; else a box of our own
    if (window.__wpNotice) {
      window.__wpNotice.show(msg, 'lc', icon);
      return;
    }
    ensureStyles();
    var t = document.querySelector('.wp-lc-toast') || document.body.appendChild(el('div', 'wp-lc-toast'));
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(toastT);
    toastT = setTimeout(function () {
      t.style.opacity = '0';
    }, 5000);
  }

  // the manager dialog is local-copy-dialog.js, loaded at its first open
  function open(itemId) {
    part('dialog').then(
      function () {
        LC.openManager(itemId);
      },
      function () {}
    );
  }
  function managerChanged() {
    if (LC.renderManager) LC.renderManager();
  }
  // -- the details page button (next to Play) --
  function detailsId() {
    var m = /^#\/details\?(?:.*&)?id=([0-9a-f]{32})/i.exec(location.hash || '');
    return m ? m[1].toLowerCase() : null;
  }
  function renderButton() {
    var id = detailsId();
    var row = id && document.querySelector('.itemDetailPage:not(.hide) .mainDetailButtons');
    var b = row && row.querySelector('.wp-lc-btn');
    if (!row || !st.enabled) {
      if (b) b.remove();
      return;
    }
    var item = st.items[id];
    if (!item) {
      if (!st.itemAsk[id]) {
        // once per item; a failed lookup just shows no button
        st.itemAsk[id] = true;
        getItem(id).then(renderButton, function () {
          st.items[id] = { MediaType: null };
        });
      }
      if (b) b.style.display = 'none';
      return;
    }
    var show = item.Type === 'Series' || item.Type === 'Season';
    var ok = show || (item.MediaType === 'Video' && item.Type !== 'TvChannel' && item.LocationType !== 'Virtual');
    if (!ok) {
      if (b) b.remove();
      return;
    }
    if (!b) {
      b = el('button', 'button-flat detailButton emby-button wp-lc-btn');
      b.type = 'button';
      b.innerHTML =
        '<div class="detailButton-content"><span class="material-icons detailButton-icon" aria-hidden="true"></span><span class="wp-lc-lbl"></span></div>';
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        open(b.getAttribute('data-id'));
      });
      var after = row.querySelector('.btnPlaystate');
      row.insertBefore(b, after || null);
    }
    // (this runs every 800 ms: a write of the same value still invalidates style, and fitButton then
    // measures the row, a forced layout each time; so only what changed is written)
    if (b.style.display) b.style.display = '';
    if (b.getAttribute('data-id') !== id) b.setAttribute('data-id', id);
    var rec = st.idx && st.idx.copies[id],
      job = st.job && st.job.itemId === id ? st.job : null;
    var target = job && job.rec ? job.rec.expected || job.rec.estimate : 0;
    var look = streamOnly()
      ? buttonLook('streamonly')
      : show
        ? showLook(pref(langKey({ Id: showId(item) }), ''))
        : buttonLook(
            job ? 'downloading' : recState(rec),
            job && target ? Math.min(99, Math.floor(((job.sink ? job.sink.bytes() : 0) / target) * 100)) : null
          );
    var ic = b.querySelector('.material-icons'),
      cls = 'material-icons detailButton-icon ' + look.icon;
    if (ic.className !== cls) ic.className = cls;
    var lbl = b.querySelector('.wp-lc-lbl');
    if (lbl.textContent !== look.label) lbl.textContent = look.label;
    if (b.title !== look.title) b.title = look.title;
    if (b.getAttribute('aria-label') !== look.label) b.setAttribute('aria-label', look.label);
    b.classList.toggle('wp-lc-done', look.icon === 'offline_pin');
    fitButton(row, b);
  }

  // -- in a party room (room.js; spec 2026-10-30 §12): the room's Up next list downloads ahead --
  // The items of the list (room.js: the next ahead() episodes of each show) that aren't saved here, one at a time, whenever this page
  // isn't streaming (paused, nothing on, or playing a copy) for ROOM_QUIET_MS. A stream starting
  // pauses it (the capture listener above: pauseAuto); it resumes from its last part.
  var ROOM_EVERY_MS = 5000,
    ROOM_QUIET_MS = 15000;
  var room = { list: [], quietAt: Date.now(), busy: false, waitT: null, waited: false }; // (waitT: Download now waiting for the slot)   // (quiet counted from page load: it may be about to stream)
  function roomStreaming() {
    var v = playerVideo();
    return !!(v && !v.paused && !isCopyUrl(v.currentSrc || v.src));
  }
  function roomTick() {
    if (roomStreaming()) {
      room.quietAt = Date.now();
      return;
    }
    if (!st.enabled || !st.idx || st.job || room.busy || streamOnly() || !token()) return;
    if (Date.now() - room.quietAt < (+pref('wp_lc_room_quiet_ms', 0) || ROOM_QUIET_MS)) return;
    // the list's movies come in pieces (local-copy-roll.js: the first window of each, or all of it), one
    // that plays as it is whole; the episodes whole, as many as are kept ahead (none: movies still come)
    var movies = playCopies()
      ? room.list.filter(function (x) {
          return x.Type === 'Movie' && !savedHere(x.Id);
        })
      : [];
    var eps =
      ahead() > 0
        ? room.list.filter(function (x) {
            return x.Type !== 'Movie';
          })
        : [];
    var first = roomOrder(eps, movies, autoWanted);
    // (a movie's pieces coming in: one thing at a time, though an episode due stops a fill ahead)
    if (LC.rollBusy && LC.rollBusy() && !(first === 'eps' && LC.rollYield && LC.rollYield())) return;
    var asIs = null;
    if (first === 'movies') {
      if (!LC.rollPrefetch) {
        part('roll').then(null, function () {});
        return;
      } // (loaded: on the next tick)
      for (var i = 0; i < movies.length && !asIs; i++) {
        var how = movieHow(movies[i].Id);
        if (wholeOnly(movies[i].Id)) {
          if (autoWanted(movies[i])) asIs = movies[i];
        } else if (how === 'convert' && LC.rollPrefetch(movies[i], movies[i].pos || 0)) return;
      }
    }
    if (first !== 'eps' && !asIs) return;
    var still = asIs
      ? function () {
          return !streamOnly() && !roomStreaming();
        }
      : function () {
          return ahead() > 0 && !roomStreaming();
        };
    room.busy = true;
    var more = function () {
      return autoFetch(asIs ? [asIs] : eps, still).then(function (r) {
        return r === 'more' && still() ? more() : r;
      });
    };
    more().then(
      function () {
        room.busy = false;
      },
      function () {
        room.busy = false;
      }
    );
  }
  function savedHere(id) {
    return recState(st.idx && st.idx.copies[String(id).toLowerCase()]) === 'done';
  }
  // How a listed movie comes: 'convert' (in pieces), 'original' (it plays as it is, so there's nothing
  // to cut: whole), 'refuse'; '' until its plan is known (asked for here; again after a failure).
  var HOW_RETRY_MS = 60000,
    howAsked = {};
  function movieHow(itemId) {
    var id = String(itemId).toLowerCase(),
      p = st.plans[id];
    if (p && (p.how === 'refuse' || planCurrent(p))) return p.how;
    if (!(howAsked[id] > Date.now())) {
      howAsked[id] = Date.now() + HOW_RETRY_MS;
      getPlan(id).then(
        function () {
          howAsked[id] = 0;
          emit();
        },
        function () {}
      );
    }
    return '';
  }
  // it can't come in pieces, so it comes as one file: it plays as it is, or (all of it wanted) the server
  // has no room to keep its conversion
  function wholeOnly(itemId) {
    var id = String(itemId).toLowerCase(),
      how = movieHow(id);
    return how === 'original' || (how === 'convert' && wantWhole(id) && !!(LC.rollNoCache && LC.rollNoCache(id)));
  }
  // Whole (the Shows panel, Create a room, Edit room): this viewer's pick for this movie in this room
  // (wp_lc_whole:<id>): all of it comes down and stays, instead of as much as fits ahead of the room.
  function wantWhole(itemId) {
    return inRoom() && pref('wp_lc_whole:' + String(itemId).toLowerCase(), '') === 'on';
  }
  function setWhole(itemId, on) {
    var id = String(itemId).toLowerCase();
    setPref('wp_lc_whole:' + id, on ? 'on' : 'off');
    if (on && st.idx && st.idx.done && st.idx.done[id] > 0) {
      st.idx.done[id] = -Date.now();
      saveIndex();
    }
    delete next.tries[id];
    if (LC.rollForget) LC.rollForget(id);
    emit();
  }
  // Download now (the room's Shows panel): the first item of the list not saved here, downloaded at once
  // as if picked by hand -- no quiet wait, and a stream doesn't pause it. The same item already coming
  // down ahead just stops being pausable. Nothing else holds it back (10-31): Streaming only is turned
  // off for this user in the room (they asked for copies), and items of the list deleted here by hand
  // (idx.done) count too, their marks lifted so downloading ahead fetches the rest. The server's one
  // conversion slot it waits for: someone else's, it books again every NOW_WAIT_MS, starting by itself.
  function roomNext() {
    var playing = LC.rollPlaying ? LC.rollPlaying() : null;
    for (var i = 0; i < room.list.length; i++) {
      var id = String(room.list[i].Id).toLowerCase();
      if (savedHere(id)) continue;
      if (room.list[i].Type !== 'Movie') return id;
      var how = movieHow(id);
      if (wholeOnly(id)) return id;
      // in pieces, one movie at a time: not while the player has one (it fetches its own ahead)
      if (how === 'convert' && playCopies() && !playing && !(LC.rollFilled && LC.rollFilled(id))) return id;
    }
    return null;
  }
  function roomItem(id) {
    return (
      room.list.filter(function (x) {
        return String(x.Id).toLowerCase() === id;
      })[0] || null
    );
  }
  function liftRoomMarks() {
    var lifted = 0;
    room.list.forEach(function (x) {
      var id = String(x.Id).toLowerCase();
      if (st.idx && st.idx.done && st.idx.done[id] > 0) {
        st.idx.done[id] = -Date.now();
        lifted++;
      }
    });
    return lifted ? saveIndex() : resolved();
  }
  // -> {can, why: '' | off | downloading | waiting (for the slot) | none (all saved, or no list) | streamonly (on: Download now turns it off)}
  function nowState() {
    if (!st.enabled || !st.idx) return { can: false, why: 'off' };
    if (st.job) return { can: !!st.job.auto, why: 'downloading' };
    if (room.waitT) return { can: false, why: 'waiting' };
    var fill = LC.rollFill ? LC.rollFill() : null; // (a movie's pieces coming in ahead)
    if (fill) return { can: !fill.now, why: 'downloading' };
    if (!roomNext()) return { can: false, why: 'none' };
    return { can: true, why: streamOnly() ? 'streamonly' : '' };
  }
  var NOW_WAIT_MS = 10000;
  function downloadNow() {
    clearTimeout(room.waitT);
    room.waitT = null;
    if (streamOnly()) setStreamOnly(false);
    var j = st.job;
    if (j) {
      // (ahead, or alongside a stream: now as if by hand, full speed)
      var was = j.auto;
      j.auto = false;
      j.share = false;
      if (was) emit();
      return liftRoomMarks().then(function () {
        return was ? null : 'busy';
      });
    }
    var fill = LC.rollFill ? LC.rollFill() : null,
      id = fill ? fill.itemId : roomNext();
    if (!id || streamOnly()) return resolved('none');
    var item = roomItem(id),
      pieces = !!item && item.Type === 'Movie' && !wholeOnly(id);
    return liftRoomMarks()
      .then(function () {
        return pieces
          ? part('roll').then(function () {
              return LC.rollNow(item, item.pos || 0);
            })
          : download(id, false);
      })
      .then(
        function (r) {
          if (r === 'slot' && !streamOnly()) {
            st.note =
              'Waiting for the server: ' + slotText(st.slot && st.slot.v) + ' Download now starts it by itself.';
            if (!room.waited) toast(st.note); // (once a wait, not every retry)
            room.waited = true;
            room.waitT = setTimeout(function () {
              room.waitT = null;
              downloadNow();
            }, NOW_WAIT_MS);
            emit();
          } else room.waited = false;
          return r;
        },
        function (e) {
          if (e && e.code === 'busy') return downloadNow();
          throw e;
        }
      ); // (one came down ahead meanwhile)
  }
  // this browser's copy of an item: {state: done|partial|stale|downloading|none, pct}
  function copyStatus(itemId) {
    var id = String(itemId || '').toLowerCase(),
      job = st.job && st.job.itemId === id ? st.job : null;
    if (job) {
      var target = job.rec ? job.rec.expected || job.rec.estimate : 0;
      return {
        state: 'downloading',
        pct: target ? Math.min(99, Math.floor(((job.sink ? job.sink.bytes() : 0) / target) * 100)) : null
      };
    }
    var rec = st.idx && st.idx.copies[id],
      state = recState(rec);
    if (state !== 'partial') return { state: state, pct: state === 'done' ? 100 : null };
    var have = (rec.parts || []).reduce(function (a, b) {
        return a + b;
      }, 0),
      want = rec.expected || rec.estimate || 0;
    return { state: 'partial', pct: want ? Math.min(99, Math.floor((have / want) * 100)) : null };
  }

  // for the dock's settings panel (chat-overlay.js)
  // what the dialog uses of the core
  LC.LONG_PAUSE_MS = LONG_PAUSE_MS;
  LC.SHARE = SHARE;
  LC.ahead = ahead;
  LC.aheadSet = aheadSet;
  LC.api = api;
  LC.askPlan = askPlan;
  LC.byIndex = byIndex;
  LC.cleanOn = cleanOn;
  LC.copiesTotal = copiesTotal;
  LC.copyMeta = copyMeta;
  LC.download = download;
  LC.el = el;
  LC.emit = emit;
  LC.ensureStyles = ensureStyles;
  LC.explain = explain;
  LC.fmtBytes = fmtBytes;
  LC.fmtRate = fmtRate;
  LC.folderHandle = folderHandle;
  LC.followStreamedOn = followStreamedOn;
  LC.freeSpace = freeSpace;
  LC.getItem = getItem;
  LC.graceMs = graceMs;
  LC.groupCopies = groupCopies;
  LC.idbDo = idbDo;
  LC.idle = idle;
  LC.idleOn = idleOn;
  LC.jget = jget;
  LC.jobProgress = jobProgress;
  LC.langKey = langKey;
  LC.loadIndex = loadIndex;
  LC.markWatched = markWatched;
  LC.movieMs = movieMs;
  LC.onScreen = onScreen;
  LC.planCurrent = planCurrent;
  LC.planText = planText;
  LC.playCopies = playCopies;
  LC.pref = pref;
  LC.quality = quality;
  LC.realLang = realLang;
  LC.recState = recState;
  LC.refreshSlot = refreshSlot;
  LC.remove = remove;
  LC.removeMany = removeMany;
  LC.revoke = revoke;
  LC.setPref = setPref;
  LC.share = share;
  LC.shareOn = shareOn;
  LC.showId = showId;
  LC.showLangs = showLangs;
  LC.slotBusy = slotBusy;
  LC.slotSrc = slotSrc;
  LC.slotText = slotText;
  LC.smallBps = smallBps;
  LC.st = st;
  LC.stop = stop;
  LC.CALL_PACE = { max: CALL_PACE_MAX, share: CALL_PACE_SHARE };
  LC.BASE = BASE;
  LC.bookSlot = bookSlot;
  LC.budget = budget;
  LC.callOn = callOn;
  LC.err = err;
  LC.getPlan = getPlan;
  LC.itemName = itemName;
  LC.paceRate = paceRate;
  LC.partSize = partSize;
  LC.releaseSlot = releaseSlot;
  LC.resolved = resolved;
  LC.rollDir = rollDir;
  LC.removeRoll = removeRoll;
  LC.rollHeld = rollHeld;
  LC.root = root;
  LC.saveIndex = saveIndex;
  LC.toast = toast;
  LC.usedBytes = usedBytes;
  LC.budgetSet = budgetSet;
  LC.inRoom = inRoom;
  LC.wantWhole = wantWhole;
  LC.savedHere = savedHere;
  LC.roomStreaming = roomStreaming;
  LC.cacheVouches = cacheVouches;
  LC.storageReport = storageReport;
  LC.copyEvent = copyEvent;
  LC.budgetChanged = budgetChanged;
  LC.withLockIfFree = withLockIfFree;
  LC.setStreamOnly = setStreamOnly;
  LC.storeKind = storeKind;
  LC.streamOnly = streamOnly;
  LC.syncPref = syncPref;
  LC.supports = supports;
  LC.trackName = trackName;
  LC.watchedPct = watchedPct;

  window.__wpLocalCopy = {
    enabled: function () {
      return !!st.enabled;
    },
    open: open,
    summary: function () {
      if (!st.enabled) return '';
      if (streamOnly()) return 'Streaming only: nothing downloads here.';
      if (st.job) return 'Downloading ' + ((st.job.rec && st.job.rec.name) || '…') + '.';
      if (st.playing) return 'Playing your downloaded copy.';
      var n = st.idx
        ? Object.keys(st.idx.copies).filter(function (k) {
            return st.idx.copies[k].complete;
          }).length
        : 0;
      return n
        ? n + ' downloaded cop' + (n === 1 ? 'y' : 'ies') + (playCopies() ? '.' : ' (not used: streaming anyway).')
        : 'Download a movie ahead to play your own copy.';
    },
    onChange: function (f) {
      listeners.push(f);
    },
    isCopyUrl: isCopyUrl, // stall-telemetry.js: a copy, not hls.js's MediaSource
    nowItem: nowItem, // the jellyfin-web host's nowItem() (see chat-overlay.js)
    ahead: ahead, // episodes of each show kept ahead (the room's Shows panel)
    aheadSet: aheadSet, // the setting behind it (ahead() is 0 while streaming only)
    streamOnly: streamOnly, // nothing downloads here (the dialog sets it)
    prefChanged: prefChanged, // room.js: this user's choice for the room came in
    // the party room (room.js): its Up next list ([{Id, Name, Type, SeriesName}], first = next),
    // a copy's state, and what its player plays (copyFor)
    // the download under way: {itemId, name, pct, text (the copies dialog's line), share (alongside
    // a stream), mode (tail|mid)}, or null
    job: function () {
      var j = st.job;
      if (!j) return null;
      var it = st.items[j.itemId],
        p = jobProgress(j);
      return {
        itemId: j.itemId,
        name: it ? itemName(it) : (j.rec && j.rec.name) || '',
        pct: p.pct,
        text: p.text,
        share: !!j.share,
        mode: j.share ? share.mode : null
      };
    },
    setRoomList: function (items) {
      var list = Array.isArray(items)
        ? items.filter(function (x) {
            return x && x.Id;
          })
        : [];
      var sig = list
          .map(function (x) {
            return x.Id;
          })
          .join(),
        was = room.list
          .map(function (x) {
            return x.Id;
          })
          .join();
      room.list = list;
      if (sig !== was) share.retryAt = 0; // a new list: worth a look now, whatever the last one said
    },
    status: copyStatus,
    movieHow: movieHow,
    whole: wantWhole,
    setWhole: setWhole, // a listed movie: how it comes, and all of it or what fits
    nowState: nowState,
    downloadNow: downloadNow, // the room's Download now
    // A movie in pieces (local-copy-roll.js), for the room's player: {loaders() (hls.js's pLoader and
    // fLoader), url, at(t, seek), info(), close()}, or null (not a movie, copies off, can't here).
    // o: {pos} where it starts.
    roll: function (itemId, o) {
      return ready
        .then(function () {
          return part('roll');
        })
        .then(
          function () {
            return LC.rollOpen(itemId, { play: true, pos: o && o.pos });
          },
          function () {
            LC.rollWhy = 'error';
            return null;
          }
        );
    },
    rollWhy: function () {
      return LC.rollWhy || '';
    }, // why roll() last gave null (the room's play row)
    // the sound track (Jellyfin index) roll() would carry: its plan's (the same getPlan it opens with), or null
    rollSound: function (itemId) {
      return ready
        .then(function () {
          return getPlan(itemId);
        })
        .then(
          function (plan) {
            return plan && plan.audio ? plan.audio.index : null;
          },
          function () {
            return null;
          }
        );
    },
    // a movie of the list: {held bytes, aheadS, open, fetching, size} or null (nothing of it here)
    rollStatus: function (itemId) {
      return LC.rollStatus ? LC.rollStatus(itemId) : null;
    },
    rollBusy: function () {
      return !!(LC.rollBusy && LC.rollBusy());
    }, // call.js: a movie's parts are coming in (job() doesn't show them)
    budget: budget,
    budgetSet: budgetSet,
    usedBytes: usedBytes,
    setBudget: function (gb) {
      var g = +gb;
      if (g > 0) {
        setPref('wp_lc_budget_gb', String(g));
        budgetChanged();
      }
    },
    // What the room's player plays of this item: {url (of a whole copy here, else null), why (the
    // `reason` of its play row, when there's none), pct (how much of a copy is here, or null)}.
    // ms: the item's PlaybackInfo source; audio: the sound the player was asked for, if any.
    copyFor: function (itemId, ms, audio) {
      var id = String(itemId || '').toLowerCase();
      return ready
        .then(function () {
          // all of it here in pieces, wanted whole: a whole copy before it plays (local-copy-roll.js settle)
          var rl = st.idx && st.idx.rolls && st.idx.rolls[id];
          if (rl && rl.size > 0 && wantWhole(id))
            return part('roll')
              .then(function () {
                return LC.rollSettle(id);
              })
              .then(null, function () {});
        })
        .then(function () {
          var rec = st.idx && st.idx.copies[id],
            pct = copyStatus(id).pct;
          function out(why, url) {
            return { url: url || null, why: why, pct: pct };
          }
          var why = copyWhy({
            enabled: st.enabled,
            idx: !!st.idx,
            streamOnly: streamOnly(),
            playOff: pref('wp_lc_play', 'copy') === 'stream',
            rec: rec,
            downloading: !!(st.job && st.job.itemId === id),
            deleted: !!(st.idx && st.idx.done && st.idx.done[id] > 0),
            gaveUp: (next.tries[id] || 0) >= NEXT_TRIES,
            listed: room.list.some(function (x) {
              return String(x.Id).toLowerCase() === id;
            })
          });
          if (why) return out(why);
          var diff = sourceDiff(rec, ms);
          if (diff === 'size') markStale(rec);
          if (diff) return out('source-changed');
          if (fixOwnSound(rec, ms)) saveIndex();
          if (!soundFits(rec, ms, audio)) return out('other-audio');
          return copyUrl(rec).then(
            function (url) {
              st.playing = id;
              st.playingAt = Date.now(); // watchTick: watched -> cleaned up, as in jellyfin-web
              var o = out('', url);
              o.sound = rec.audio ? rec.audio.index : null; // the track it sounds like (the room's menu shows it)
              return o;
            },
            function (e) {
              if (copyGone(e)) markStale(rec);
              return out('unreadable');
            }
          );
        });
    },
    // the room's player: this copy won't decode. It goes as an outdated one does
    copyBad: function (itemId) {
      var rec = st.idx && st.idx.copies[String(itemId || '').toLowerCase()];
      if (rec) markStale(rec);
    },
    // a sound picked in the room's player: the show's from now on, so its next copies carry it (a pick
    // over a copy on jellyfin-web pages does this too: hookResponse). show: the series, or the movie
    soundPick: function (show, ms, index) {
      var t = byIndex(audioTracks(ms), index);
      if (t && realLang(t.lang)) setPref(langKey({ Id: show }), t.lang);
    },
    // a queued item, as Jellyfin knows it (the room's queue has only ids)
    getItem: function (itemId) {
      return getItem(String(itemId || '').toLowerCase());
    }
  };

  // What starts by itself, in one place (review S9): a copy kept when it's watched (watchTick), the
  // episodes ahead while idle (idleTick) or in a party room (roomTick), and downloads alongside the
  // stream (shareTick). Each keeps its own period and its own gate -- the early returns at the top of
  // its tick decide whether it may start anything now; the driver runs whichever are due. A source
  // that throws doesn't stop the others; its error is thrown on (the console still shows it).
  var DRIVE_MS = 500,
    SOURCES = [];
  function source(every, tick) {
    SOURCES.push({ every: every, tick: tick, at: Date.now() });
  }
  function drive() {
    var now = Date.now();
    SOURCES.forEach(function (s) {
      if (now - s.at < s.every()) return;
      s.at = now;
      try {
        s.tick();
      } catch (e) {
        setTimeout(function () {
          throw e;
        }, 0);
      }
    });
  }

  // A Jellyfin page's own copies, saved before party copies became the rooms' alone: deleted at its
  // start, since nothing can play them now (a room is another origin, with its own store). Only this
  // browser's private store: a folder store is the viewer's own folder, left as it is. Not where the
  // rooms share this page's origin (a watch party served on Jellyfin's own host): that store is theirs.
  // Not while a tab still on the old overlay holds a download (its lock): the next start tries again.
  // One copyevent row per copy (`dropped`, reason jellyfin-page), so the server sees where they went.
  var DROP_DIR = 'watchparty-copies';
  function dropPageCopies() {
    var top, base;
    try {
      base = new URL(BASE || '/', location.href).origin;
    } catch (e) {
      return resolved();
    }
    if (base === location.origin || !supports('browser')) return resolved();
    return navigator.storage
      .getDirectory()
      .then(function (t) {
        top = t;
        return t.getDirectoryHandle(DROP_DIR);
      })
      .then(function (dir) {
        return heldJobs().then(function (held) {
          if (Object.keys(held).length) return;
          return withLock('wp-lc-index', function () {
            return readIndex(dir, false).then(function (j) {
              return top.removeEntry(DROP_DIR, { recursive: true }).then(function () {
                Object.keys(j.copies || {}).forEach(function (k) {
                  var r = j.copies[k];
                  if (++eventsSent > EVENTS_MAX) return;
                  var row = {
                    item: r.name || '',
                    itemId: r.itemId || k,
                    reason: 'jellyfin-page',
                    page: 'jellyfin',
                    store: 'browser',
                    auto: true,
                    mb: r.bytes != null ? Math.round(r.bytes / 1e5) / 10 : null
                  };
                  whenUser(function () {
                    try {
                      shareReport('dropped', row, 'copyevent');
                    } catch (x) {}
                  });
                });
              });
            });
          });
        });
      })
      .then(null, function () {}); // (NotFoundError: nothing was saved here)
  }

  function start() {
    fetch(BASE + '/config.json', { cache: 'no-store' })
      .then(function (r) {
        return r.json();
      })
      .then(
        function (c) {
          st.enabled = !!(c && c.partyCopies) && supports('browser') && inRoom(); // (party rooms only: see the top)
          st.liveAudio = !!(c && c.liveAudio);
        },
        function () {
          st.enabled = false;
        }
      )
      .then(function () {
        if (!st.enabled) {
          readyResolve();
          (inRoom() ? resolved() : dropPageCopies()).then(function () {
            whenUser(function () {
              storageReport('start');
            });
          });
          return;
        }
        ready.then(function () {
          whenUser(function () {
            storageReport('start');
          });
        }); // (the index is read: what the copies hold)
        setInterval(function () {
          storageReport('used');
        }, STORAGE_EVERY_MS);
        ensureStyles();
        if (storeKind() === 'folder')
          folderHandle().then(
            function (h) {
              if (h) st.folderName = h.name;
            },
            function () {}
          );
        loadIndex(false).then(readyResolve, readyResolve);
        source(function () {
          return WATCH_TICK_MS;
        }, watchTick);
        if (!inRoom()) {
          waitApi(function () {
            syncPref();
          });
          // the account's choice, changed in another tab: this one follows (its download stops too)
          window.addEventListener('storage', function (e) {
            if (e.key === soKey()) {
              userPref.on = e.newValue === 'on';
              prefChanged();
            }
          });
          document.addEventListener('visibilitychange', function () {
            if (!document.hidden) syncPref(PREF_AGE_MS);
          });
        }
        if (inRoom()) {
          source(function () {
            return ROOM_EVERY_MS;
          }, roomTick); // the room's shows, not followed series
          source(function () {
            return SHARE_EVERY_MS;
          }, shareTick); // and alongside the room's stream, when on
        } else {
          window.addEventListener('hashchange', renderButton);
          setInterval(renderButton, 800); // jellyfin-web renders the details page late
          source(function () {
            return Math.min(IDLE_EVERY_MS, idleAfter());
          }, idleTick);
          source(function () {
            return SHARE_EVERY_MS;
          }, shareTick);
        }
        setInterval(drive, DRIVE_MS);
        try {
          chan = new BroadcastChannel('wp-local-copy');
          chan.onmessage = function (e) {
            heard(e.data);
          };
        } catch (e) {}
      });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
