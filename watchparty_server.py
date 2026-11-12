"""Watch Party chat server (aiohttp): one port for overlay assets, WebSocket, and admin."""
import hashlib, json, logging, logging.handlers, os, re
from collections import deque
from aiohttp import web
from aiohttp.web_log import AccessLogger
import config as cfgmod
import calltel
import emotes as emotesmod
import profiles as profilesmod
from admin import admin_calls_json, admin_get, admin_post, admin_refresh_emotes  # noqa: F401
from copies import COPY_CACHE_GB, CopyCache, CopySlot, NTFY_URL, _copy_cache_ctx, _copy_cache_shutdown, _copy_slot_ctx, copies_file, copies_index, copies_prefs_post, copies_slot_get, copies_slot_options, copies_slot_post, jellyfin_can_see, jellyfin_stop_encoding, ntfy_publish  # noqa: F401
from emotepoll import _emote_ctx  # noqa: F401
from hub import HistoryStore, Hub, _close_sockets, ws_handler  # noqa: F401
from identity import JELLYFIN_AUTH, JELLYFIN_URL, jellyfin_is_admin, jellyfin_whoami  # noqa: F401
from liveaudio import _audio_ctx, _audio_shutdown, copies_audio, copies_audio_ticket, find_ffmpeg  # noqa: F401
import subsync
from rooms import PAGE_HEADERS, room_page, rooms_create, rooms_delete, rooms_json  # noqa: F401
import settings
from sfu import SFU_PATH, Sfu, sfu_options, sfu_proxy, sfu_root  # noqa: F401
from telemetry import _net_ctx, live_json, live_options, telemetry_options, telemetry_post  # noqa: F401
                       # 7TV outage at startup would otherwise leave every viewer without
                       # emotes for up to EMOTE_POLL_SEC, a regression from the old
                       # per-browser fetch (which retried on every page load)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")

# LiveKit join tokens ride the /sfu signaling URL (?access_token=...), and aiohttp's access log
# prints every request line: each was a live grant to join the call (SFU_TOKEN_TTL_S).
# A copy ticket (/copies/file?t=, /copies/audio?t=) is a key too, good for hours.
_SECRET_QS = re.compile(r"((?:access_token|api_key|(?<=[?&])t)=)[^&\s\"']+", re.I)


class _RedactSecrets(logging.Filter):
    def filter(self, record):
        try:
            msg = record.getMessage()
        except Exception:
            return True
        if "=" in msg:
            red = _SECRET_QS.sub(r"\1[redacted]", msg)
            if red != msg:
                record.msg, record.args = red, None
        line = getattr(record, "first_request_line", None)   # the access log's structured copy
        if isinstance(line, str):
            record.first_request_line = _SECRET_QS.sub(r"\1[redacted]", line)
        return True


for _name in ("aiohttp.access", "aiohttp.server", "aiohttp.web", "watchparty"):
    logging.getLogger(_name).addFilter(_RedactSecrets())


async def config_json(request):
    # no-cache: the overlay must always read the CURRENT config (set id, emoteRev, etc.).
    # CORS: the overlay runs on the Jellyfin origin and fetch()es this cross-origin — unlike
    # <script>/<img>/WebSocket, fetch() requires Access-Control-Allow-Origin. The endpoint is
    # public + cookie-less, so "*" is safe.
    pub = cfgmod.public_subset(request.app["config"])
    pub["liveAudio"] = bool(request.app["audio_cmd"])     # this server can play another track beside a copy
    pub["subsync"] = request.app["subsync"]["run"] is not None   # the party room can line subtitles up with the sound
    pub["build"] = request.app["hub"].build
    return web.json_response(pub, headers={"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"})


async def emotes_json(request):
    """The resolved 7TV emote map. ETagged on the map hash so repeat page loads are a
    cheap 304 — the global set is ~1500 emotes. CORS "*" for the same reason as
    /config.json: the overlay fetch()es this from the Jellyfin origin."""
    cache = request.app["emotes"]
    # rev too: a restart bumps it with the map unchanged, and a hash-only ETag answered 304 --
    # the browser kept the old rev and refetched on every reconnect
    etag = '"%s-%d"' % (cache.hash, cache.rev)
    headers = {"ETag": etag, "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers=headers)
    resp = web.json_response(cache.snapshot(), headers=headers)
    resp.enable_compression()
    return resp


async def healthz(request):
    # Timing-Allow-Origin: the pages time this request and read which connection it went on (the
    # latency probe, and the check after a download is cut); the Jellyfin page is another origin.
    return web.Response(text="ok", headers={"Timing-Allow-Origin": "*"})


class AccessLog(AccessLogger):
    """aiohttp's access log minus the health checks that pass: the container's HEALTHCHECK and the
    ops probes were 92% of its lines (2026-10-21..28, 24k of 26k). A failing one is still logged."""

    def log(self, request, response, time):
        if request.path == "/healthz" and response.status == 200:
            return
        super().log(request, response, time)


# no-cache: the browser keeps a copy but revalidates each load (304 when unchanged), so a deploy
# reaches a viewer at their next load. ACAO: public files, fetch()able from the Jellyfin origin.
_OVERLAY_HEADERS = {"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}


# Everything the Jellyfin page loads from us, served from web/ at the same basename.
_WEB_ASSETS = ("chat-overlay.js", "overlay-call.js", "overlay-stickers.js", "chat-overlay.css",
               "stall-telemetry.js", "dash-live.js",
               "abr-lite.js", "call.js", "call-sfu.js", "call-photos.js", "local-copy.js", "local-copy-dialog.js", "local-copy-roll.js",
               # voice isolation (RNNoise; vendored, see web/rnnoise-NOTICE.txt)
               "rnnoise-worklet.js", "rnnoise.wasm", "rnnoise_simd.wasm",
               # calls routed through LiveKit (vendored SDK, loaded on Join; see web/livekit-NOTICE.txt)
               "livekit-client.umd.js", "livekit-NOTICE.txt",
               # the party room page (spec 2026-10-30); also served at /room/<id> (room_page)
               "room.html", "room.js", "room-sync.js", "room-shows.js", "room-home.js", "room-player.js", "room-info.js", "room.css",
               # its player and subtitle renderers (vendored; see each *-NOTICE.txt)
               "hls.min.js", "hls-NOTICE.txt",
               "subtitles-octopus.js", "subtitles-octopus-worker.js", "subtitles-octopus-worker.wasm",
               "libass-default.woff2", "libass-wasm-NOTICE.txt",
               "libpgs.js", "libpgs.worker.js", "libpgs-NOTICE.txt",
               # the overlay's icon font, which jellyfin-web provides and the room page doesn't
               "material-icons.woff2", "material-icons-NOTICE.txt")


def web_build(names=_WEB_ASSETS, web_dir=None):
    """A short hash of every served web file. jellyfin-web is a single-page app, so a tab open
    across a deploy keeps running the old overlay (and the modules it already loaded); the overlay
    compares this (config.json, joined) with the one it started on and offers a reload."""
    h = hashlib.sha256()
    for name in sorted(names):
        h.update(name.encode() + b"\0")
        try:
            with open(os.path.join(web_dir or settings.WEB_DIR, name), "rb") as f:
                h.update(f.read())
        except OSError:
            h.update(b"-")
    return h.hexdigest()[:12]


def _web_asset(name):
    path = os.path.join(settings.WEB_DIR, name)
    # a page (room.html, the same one room_page serves) gets the page headers too: no framing by other sites
    headers = dict(_OVERLAY_HEADERS, **PAGE_HEADERS) if name.endswith(".html") else _OVERLAY_HEADERS

    async def handler(request):
        return web.FileResponse(path, headers=headers)
    return handler


async def _history_ctx(app):
    app["hub"].restore_history()
    yield
    app["hub"].flush_history()


async def _profiles_ctx(app):
    """Persist what is still waiting: a debounced save, and `seen` bumps touch() left in memory."""
    yield
    app["hub"].flush_profiles()


def create_app(cfg, config_path, admin_pw, emote_fetcher=None, emote_poll=False,
               config_on_disk_ok=True, profiles_path=None, telemetry_path=None,
               admin_check=None, sfu=None, history_path=None, identity_check=None, copy_cleanup=None,
               copy_notify=None, audio_cmd=False, copy_cache_dir=None, copy_cache_bytes=None, copy_access=None,
               subsync_run=None, subsync_dir=None):
    """The whole server. Every *_path left None keeps that state in memory only (tests);
    identity_check None trusts each hello's user name (see identity.Identity; make_app wires Jellyfin)."""
    app = web.Application()
    app["config"] = cfg
    app["config_path"] = config_path
    app["admin_pw"] = admin_pw
    app["admin_fails"] = {"n": 0, "last": 0.0, "until": 0.0}     # admin.py: wrong passwords in a row (a dict: frozen app)
    app["telemetry_path"] = telemetry_path
    # A dict for the same frozen-Application reason as config_state below.
    app["telemetry_state"] = {"times": deque(), "warned": False}
    # /live.json state (dicts, same reason) + the Jellyfin admin-token verifier, injectable
    # for tests (default asks the real Jellyfin at JELLYFIN_URL).
    app["live"] = {"clients": {}, "peers": {}}
    app["admin_cache"] = {}
    app["admin_check"] = admin_check or jellyfin_is_admin
    # party copies: the one conversion slot, how a lapsed booking's encoding is stopped, and where
    # its notices go (both injectable for tests; defaults: the real Jellyfin, ntfy when configured)
    app["copy_slot"] = CopySlot()
    app["copy_cleanup"] = copy_cleanup or jellyfin_stop_encoding
    app["copy_notify"] = copy_notify or (ntfy_publish if NTFY_URL else None)
    app["copy_ended"] = {}                  # (user, item) -> when that copy's last booking ended
    app["copy_tasks"] = set()
    # the copy cache (copy_cache_dir None or 0 bytes: off, each tab fetches its own from Jellyfin)
    cap = COPY_CACHE_GB * 1e9 if copy_cache_bytes is None else copy_cache_bytes
    app["copy_cache"] = None
    if copy_cache_dir and cap > 0:
        try:
            app["copy_cache"] = CopyCache(copy_cache_dir, cap).load()
        except OSError as e:                # (an unwritable data dir must not take the chat down)
            log.warning("copy cache off: can't use %s (%s)", copy_cache_dir, e)
    app["copy_access"] = copy_access or jellyfin_can_see
    # live audio beside a copy: the ffmpeg command prefix (False = find ffmpeg; None = none: off)
    app["audio_cmd"] = find_ffmpeg() if audio_cmd is False else audio_cmd
    app["audio_burst"] = None                # does it take -readrate_initial_burst (asked at start)
    app["audio_tickets"] = {}
    # the party room's subtitle sync (subsync_run None: ffmpeg + ffsubsync when installed, else off)
    subsync.setup(app, subsync_run, subsync_dir)
    store = profilesmod.ProfileStore(profiles_path).load()
    if store.recovered:
        log.warning("profiles.json was unreadable; moved to %s and started empty", store.recovered)
    if store.dropped:
        log.warning("dropped %d malformed profile entries", store.dropped)
    app["profiles"] = store
    calllog = calltel.CallLog(app["telemetry_path"])
    calllog.load_tail()                     # a deploy must not blank the admin Calls section
    app["sfu"] = sfu if sfu is not None else Sfu()
    app["sfu_socks"] = set()                # open /sfu signaling proxies (closed on shutdown)
    app["hub"] = Hub(cfg, profiles=store, calllog=calllog, sfu=app["sfu"], history=HistoryStore(history_path),
                     identify=identity_check)
    # A dict, not a bare key, because aiohttp freezes the Application mapping once the
    # runner starts -- app[...] = ... after that point is deprecated (a warning on 3.x, an
    # error later). Mutating this dict's
    # values (from refresh_emotes / admin_post) stays legal for the app's whole lifetime.
    # config_on_disk_ok=False means make_app found an invalid config.json on disk and
    # deliberately left it alone for the operator to fix (see make_app); refresh_emotes
    # must not clobber it with defaults just because the poll loop ran.
    app["config_state"] = {"on_disk_ok": config_on_disk_ok, "warned_unpersisted": False}
    # rev is seeded from config so it stays monotonic across restarts. The first refresh
    # after a restart always looks like a change and bumps it once — accepted, since a
    # restart already drops every WS client.
    app["emotes"] = emotesmod.EmoteCache(rev=cfg.get("emoteRev", 0))
    app["hub"].emotes = app["emotes"]
    app["hub"].build = web_build()
    app["emote_fetch"] = emote_fetcher
    app["emote_poll"] = emote_poll
    app.cleanup_ctx.append(_emote_ctx)
    app.cleanup_ctx.append(_profiles_ctx)
    app.cleanup_ctx.append(_history_ctx)
    app.cleanup_ctx.append(_net_ctx)
    app.cleanup_ctx.append(_copy_slot_ctx)
    app.cleanup_ctx.append(_audio_ctx)
    app.cleanup_ctx.append(_copy_cache_ctx)
    app.on_shutdown.append(_close_sockets)
    app.on_shutdown.append(_audio_shutdown)
    app.on_shutdown.append(subsync.subsync_shutdown)
    app.on_shutdown.append(_copy_cache_shutdown)
    app.add_routes([
        web.get("/healthz", healthz),
        web.get("/", room_page),
        web.get("/rooms.json", rooms_json),
        web.post("/rooms", rooms_create),
        web.delete("/rooms/{rid}", rooms_delete),
        web.get("/room", room_page),
        web.get("/room/{rid}", room_page),
        web.get("/config.json", config_json),
        web.get("/emotes.json", emotes_json),
        web.get("/ws", ws_handler),
        web.get("/admin", admin_get),
        web.post("/admin", admin_post),
        web.post("/admin/refresh-emotes", admin_refresh_emotes),
        web.get("/admin/calls.json", admin_calls_json),
        web.post("/telemetry", telemetry_post),
        web.options("/telemetry", telemetry_options),
        web.get("/live.json", live_json),
        web.options("/live.json", live_options),
        web.get("/copies/slot", copies_slot_get),
        web.post("/copies/slot", copies_slot_post),
        web.options("/copies/slot", copies_slot_options),
        web.post("/copies/prefs", copies_prefs_post),
        web.options("/copies/prefs", copies_slot_options),
        web.post("/copies/audio/ticket", copies_audio_ticket),
        web.options("/copies/audio/ticket", copies_slot_options),
        web.get("/copies/audio", copies_audio),
        web.get("/copies/file", copies_file),
        web.get("/copies/index", copies_index),
        web.post("/subsync", subsync.subsync_post),
        web.get("/subsync/file/{name}", subsync.subsync_file),
        web.get("/subs/{item}/{msid}/{sub}.{fmt}", subsync.subs_file),
        web.get(SFU_PATH, sfu_root),
        web.get(SFU_PATH + "/{tail:.*}", sfu_proxy),
        web.options(SFU_PATH + "/{tail:.*}", sfu_options),
    ] + [web.get("/" + name, _web_asset(name)) for name in _WEB_ASSETS])
    return app


def make_app():
    cfg = cfgmod.load_config(settings.CONFIG_PATH)
    config_on_disk_ok = True
    if not os.path.exists(settings.CONFIG_PATH):
        try:
            cfgmod.save_config(settings.CONFIG_PATH, cfg)
        except OSError as e:
            log.warning("cannot write %s (%s); running with in-memory defaults. "
                        "If you bind-mount a host dir, make it writable by uid 1000.", settings.CONFIG_PATH, e)
    else:
        try:
            with open(settings.CONFIG_PATH, encoding="utf-8") as f:
                _, err = cfgmod.validate_config(json.load(f))
            if err:
                log.warning("config.json rejected (%s); running with defaults until fixed/saved", err)
                config_on_disk_ok = False
        except Exception:
            log.warning("config.json unreadable/invalid JSON; running with defaults until fixed/saved")
            config_on_disk_ok = False
    return create_app(cfg, settings.CONFIG_PATH, settings.ADMIN_PW, emote_poll=True,
                      config_on_disk_ok=config_on_disk_ok, profiles_path=settings.PROFILES_PATH,
                      history_path=settings.HISTORY_PATH, telemetry_path=settings.TELEMETRY_PATH,
                      identity_check=jellyfin_whoami if JELLYFIN_AUTH else None,
                      copy_cache_dir=os.path.join(os.path.dirname(os.path.abspath(settings.CONFIG_PATH)), "copies"),
                      subsync_dir=os.path.join(os.path.dirname(os.path.abspath(settings.CONFIG_PATH)), "subsync"))


def _log_to_file(path):
    """Also log to a rotating file (settings.LOG_PATH): the records the filters above already cleaned."""
    if not path:
        return
    try:
        h = logging.handlers.RotatingFileHandler(path, maxBytes=settings.LOG_MAX_BYTES, backupCount=settings.LOG_KEEP,
                                                 encoding="utf-8")
    except OSError as e:
        log.warning("can't log to %s (%s); docker logs only", path, e)
        return
    h.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
    logging.getLogger().addHandler(h)


def main():
    _log_to_file(settings.LOG_PATH)
    log.info("watchparty server on %s:%d (config=%s, profiles=%s, admin=%s, jellyfin-auth=%s)",
             settings.HOST, settings.PORT, settings.CONFIG_PATH, settings.PROFILES_PATH, "on" if settings.ADMIN_PW else "DISABLED",
             JELLYFIN_URL if JELLYFIN_AUTH else "OFF")
    web.run_app(make_app(), host=settings.HOST, port=settings.PORT, print=None, access_log_class=AccessLog)


if __name__ == "__main__":
    main()
