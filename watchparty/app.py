"""Watch Party chat server (aiohttp): one port for overlay assets, WebSocket, and admin."""

import json
import logging
import logging.handlers
import os
import re
from collections import deque
from aiohttp import web
from aiohttp.web_log import AccessLogger
from watchparty import config as cfgmod
from watchparty.call import calls as callsmod, calltel, relayprobe
from watchparty.chat import emotes as emotesmod
from watchparty import profiles as profilesmod
from watchparty.admin import (
    admin_calls_json,
    admin_get,
    admin_post,
    admin_refresh_emotes,
    admin_session_delete,
    admin_session_get,
    admin_session_post,
    new_admin_fails,
    new_admin_logins,
    new_admin_sessions,
)
from watchparty.media.copies import (
    COPY_CACHE_GB,
    CopyCache,
    CopySlot,
    NTFY_URL,
    _copy_cache_ctx,
    _copy_cache_shutdown,
    _copy_slot_ctx,
    copies_file,
    copies_index,
    copies_prefs_post,
    copies_rooms_post,
    copies_slot_get,
    copies_slot_options,
    copies_slot_post,
    jellyfin_can_see,
    jellyfin_stop_encoding,
    ntfy_publish,
)
from watchparty.chat.emotepoll import _emote_ctx
from watchparty.chat.hub import HistoryStore, Hub, _close_sockets, ws_handler
from watchparty.identity import (
    JELLYFIN_AUTH,
    JELLYFIN_URL,
    jellyfin_admin_login,
    jellyfin_is_admin,
    jellyfin_whoami,
)
from watchparty.media.liveaudio import _audio_ctx, _audio_shutdown, copies_audio, copies_audio_ticket, find_ffmpeg
from watchparty.media import subsync
from watchparty.assets import WEB_ASSETS, web_asset, web_build
from watchparty.room.rooms import profile_get, profile_post, room_page, rooms_create, rooms_delete, rooms_json
from watchparty.room import timeline as tlmod
from watchparty import settings
from watchparty.telemetry import _net_ctx, live_json, live_options, telemetry_options, telemetry_post

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")

# aiohttp's access log prints every request line, and a copy ticket (/copies/file?t=,
# /copies/audio?t=) is a key, good for hours. (access_token / api_key: Jellyfin's names, should one
# ever ride a URL here.)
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
        line = getattr(record, "first_request_line", None)  # the access log's structured copy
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
    pub["liveAudio"] = bool(request.app["audio_cmd"])  # this server can play another track beside a copy
    pub["subsync"] = request.app["subsync"]["run"] is not None  # the party room can line subtitles up with the sound
    pub["build"] = request.app["hub"].build
    return web.json_response(pub, headers={"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"})


async def emotes_json(request):
    """The resolved 7TV emote map. ETagged on the map hash so repeat page loads are a
    cheap 304 — the global set is ~1500 emotes. CORS "*" for the same reason as
    /config.json: the overlay fetch()es this from the Jellyfin origin. ?room=<id>: that party
    room's map (its own sets from Edit room), else the server's."""
    cache = request.app["emotes"]
    rid = request.query.get("room", "")
    group = tlmod.ROOM_PREFIX + rid if re.fullmatch(r"[a-z0-9]{6,32}", rid) else None
    _, h, rev = cache.view(group)
    # rev too: a restart bumps it with the map unchanged, and a hash-only ETag answered 304 --
    # the browser kept the old rev and refetched on every reconnect
    etag = '"%s-%d"' % (h, rev)
    headers = {"ETag": etag, "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers=headers)
    resp = web.json_response(cache.snapshot(group), headers=headers)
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


async def _history_ctx(app):
    app["hub"].restore_history()
    yield
    app["hub"].flush_history()


async def _profiles_ctx(app):
    """Persist what is still waiting: a debounced save, and `seen` bumps touch() left in memory."""
    yield
    app["hub"].flush_profiles()


def create_app(
    cfg,
    config_path,
    admin_pw,
    emote_fetcher=None,
    emote_poll=False,
    config_on_disk_ok=True,
    profiles_path=None,
    telemetry_path=None,
    admin_check=None,
    admin_login=None,
    turn=None,
    history_path=None,
    identity_check=None,
    copy_cleanup=None,
    copy_notify=None,
    audio_cmd=False,
    copy_cache_dir=None,
    copy_cache_bytes=None,
    copy_access=None,
    subsync_run=None,
    subsync_dir=None,
):
    """The whole server. Every *_path left None keeps that state in memory only (tests);
    identity_check None trusts each hello's user name (see identity.Identity; make_app wires Jellyfin)."""
    app = web.Application()
    app["config"] = cfg
    app["config_path"] = config_path
    app["admin_pw"] = admin_pw
    app["admin_fails"] = new_admin_fails()  # admin.py: wrong sign-ins, per address (a dict: frozen app)
    # /admin is for Jellyfin's administrators: admin_login(name, password) -> True / False / None
    # (Jellyfin can't be asked). None here (no Jellyfin to ask): the password above is the way in,
    # and it counts only then (admin.py _ways).
    app["admin_login"] = admin_login
    app["admin_logins"] = new_admin_logins()
    app["admin_sessions"] = new_admin_sessions()  # the browsers signed in (admin.py: a cookie each)
    app["admin_signed_out"] = {}  # hash of a token signed out on the pages -> when (admin_session_delete)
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
    app["copy_ended"] = {}  # (user, item) -> when that copy's last booking ended
    app["copy_tasks"] = set()
    # the copy cache (copy_cache_dir None or 0 bytes: off, each tab fetches its own from Jellyfin)
    cap = COPY_CACHE_GB * 1e9 if copy_cache_bytes is None else copy_cache_bytes
    app["copy_cache"] = None
    if copy_cache_dir and cap > 0:
        try:
            app["copy_cache"] = CopyCache(copy_cache_dir, cap).load()
        except OSError as e:  # (an unwritable data dir must not take the chat down)
            log.warning("copy cache off: can't use %s (%s)", copy_cache_dir, e)
    app["copy_access"] = copy_access or jellyfin_can_see
    # live audio beside a copy: the ffmpeg command prefix (False = find ffmpeg; None = none: off)
    app["audio_cmd"] = find_ffmpeg() if audio_cmd is False else audio_cmd
    app["audio_burst"] = None  # does it take -readrate_initial_burst (asked at start)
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
    calllog.load_tail()  # a deploy must not blank the admin Calls section
    app["turn"] = turn  # calls.Turn: TURN (and more STUN) from the environment, or None
    app["probe"] = relayprobe.RelayProbe()  # the relay probe's tickets (handed out in call-ok)
    app["probe_socks"] = set()  # its open sockets (closed on shutdown)
    app["hub"] = Hub(
        cfg,
        profiles=store,
        calllog=calllog,
        turn=turn,
        probe=app["probe"],
        history=HistoryStore(history_path),
        identify=identity_check,
    )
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
    app.add_routes(
        [
            web.get("/healthz", healthz),
            web.get("/", room_page),
            web.get("/rooms.json", rooms_json),
            web.post("/rooms", rooms_create),
            web.delete("/rooms/{rid}", rooms_delete),
            web.get("/profile", profile_get),
            web.post("/profile", profile_post),
            web.get("/room", room_page),
            web.get("/room/{rid}", room_page),
            web.get("/config.json", config_json),
            web.get("/emotes.json", emotes_json),
            web.get("/ws", ws_handler),
            web.get(relayprobe.PROBE_PATH, relayprobe.probe_ws),
            web.get("/admin", admin_get),
            web.post("/admin", admin_post),
            web.post("/admin/refresh-emotes", admin_refresh_emotes),
            web.get("/admin/calls.json", admin_calls_json),
            web.get("/admin/session", admin_session_get),
            web.post("/admin/session", admin_session_post),
            web.delete("/admin/session", admin_session_delete),
            web.post("/telemetry", telemetry_post),
            web.options("/telemetry", telemetry_options),
            web.get("/live.json", live_json),
            web.options("/live.json", live_options),
            web.get("/copies/slot", copies_slot_get),
            web.post("/copies/slot", copies_slot_post),
            web.options("/copies/slot", copies_slot_options),
            web.post("/copies/prefs", copies_prefs_post),
            web.options("/copies/prefs", copies_slot_options),
            web.post("/copies/rooms", copies_rooms_post),
            web.options("/copies/rooms", copies_slot_options),
            web.post("/copies/audio/ticket", copies_audio_ticket),
            web.options("/copies/audio/ticket", copies_slot_options),
            web.get("/copies/audio", copies_audio),
            web.get("/copies/file", copies_file),
            web.get("/copies/index", copies_index),
            web.post("/subsync", subsync.subsync_post),
            web.get("/subsync/file/{name}", subsync.subsync_file),
            web.get("/subs/{item}/{msid}/{sub}.{fmt}", subsync.subs_file),
        ]
        + [web.get("/" + name, web_asset(name)) for name in WEB_ASSETS]
    )
    return app


def make_app():
    cfg = cfgmod.load_config(settings.CONFIG_PATH)
    config_on_disk_ok = True
    if not os.path.exists(settings.CONFIG_PATH):
        try:
            cfgmod.save_config(settings.CONFIG_PATH, cfg)
        except OSError as e:
            log.warning(
                "cannot write %s (%s); running with in-memory defaults. "
                "If you bind-mount a host dir, make it writable by uid 1000.",
                settings.CONFIG_PATH,
                e,
            )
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
    turn = callsmod.Turn()
    if turn.configured and turn.kind != "stun" and not JELLYFIN_AUTH:
        # Cloudflare's own advice: credentials only for a signed-in user. With auth off anyone who
        # can reach the socket says who they are, so TURN would be a free relay for the internet.
        log.warning("TURN is set up but WATCHPARTY_JELLYFIN_AUTH is off: TURN credentials are NOT handed out")
        turn = callsmod.Turn(key_id="", key_token="", urls=[u for u in turn.urls if u.startswith("stun:")])
        turn.withheld = True
    return create_app(
        cfg,
        settings.CONFIG_PATH,
        settings.ADMIN_PW,
        emote_poll=True,
        config_on_disk_ok=config_on_disk_ok,
        profiles_path=settings.PROFILES_PATH,
        history_path=settings.HISTORY_PATH,
        telemetry_path=settings.TELEMETRY_PATH,
        identity_check=jellyfin_whoami if JELLYFIN_AUTH else None,
        admin_login=jellyfin_admin_login if JELLYFIN_AUTH else None,
        turn=turn if turn.configured or turn.withheld else None,
        copy_cache_dir=settings.beside_config("copies"),
        subsync_dir=settings.beside_config("subsync"),
    )


def _log_to_file(path):
    """Also log to a rotating file (settings.LOG_PATH): the records the filters above already cleaned."""
    if not path:
        return
    try:
        h = logging.handlers.RotatingFileHandler(
            path, maxBytes=settings.LOG_MAX_BYTES, backupCount=settings.LOG_KEEP, encoding="utf-8"
        )
    except OSError as e:
        log.warning("can't log to %s (%s); docker logs only", path, e)
        return
    h.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
    logging.getLogger().addHandler(h)


def main():
    _log_to_file(settings.LOG_PATH)
    admin_for = "Jellyfin administrators" if JELLYFIN_AUTH else "password" if settings.ADMIN_PW else "DISABLED"
    if JELLYFIN_AUTH and settings.ADMIN_PW:
        log.warning(
            "WATCHPARTY_ADMIN_PASSWORD is set but not used: /admin is for Jellyfin's administrators "
            "(the password counts only with WATCHPARTY_JELLYFIN_AUTH=off)"
        )
    log.info(
        "watchparty server on %s:%d (config=%s, profiles=%s, admin=%s, jellyfin-auth=%s)",
        settings.HOST,
        settings.PORT,
        settings.CONFIG_PATH,
        settings.PROFILES_PATH,
        admin_for,
        JELLYFIN_URL if JELLYFIN_AUTH else "OFF",
    )
    web.run_app(make_app(), host=settings.HOST, port=settings.PORT, print=None, access_log_class=AccessLog)
