"""Watch Party chat server (aiohttp): one port for overlay assets, WebSocket, and admin."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import logging.handlers
import os
import re
from collections import deque
from collections.abc import AsyncIterator
from typing import TYPE_CHECKING

from aiohttp import web
from aiohttp.web_log import AccessLogger

from watchparty import config as cfgmod
from watchparty import keys, settings, wire
from watchparty import profiles as profilesmod
from watchparty.admin import (
    admin_calls_json,
    admin_get,
    admin_post,
    admin_refresh_emotes,
    admin_session_delete,
    admin_session_get,
    admin_session_post,
    hash_password,
    new_admin_fails,
    new_admin_logins,
    new_admin_sessions,
)
from watchparty.assets import WEB_ASSETS, web_asset, web_build, web_trouble
from watchparty.call import calls as callsmod
from watchparty.call import calltel, relayprobe
from watchparty.chat import emotes as emotesmod
from watchparty.chat.emotepoll import _emote_ctx
from watchparty.chat.hub import HistoryStore, Hub, _close_sockets, ws_handler
from watchparty.identity import (
    JELLYFIN_MIN,
    JellyfinFinder,
    _jellyfin_ctx,
    jellyfin_admin_login,
    jellyfin_is_admin,
    jellyfin_whoami,
)
from watchparty.media import subsync
from watchparty.media.copies import (
    CopyCache,
    CopySlot,
    _copy_cache_ctx,
    _copy_cache_shutdown,
    _copy_slot_ctx,
    copies_file,
    copies_index,
    copies_rooms_post,
    copies_slot_post,
    jellyfin_can_see,
    jellyfin_stop_encoding,
)
from watchparty.room import timeline as tlmod
from watchparty.room.gifsearch import gif_search_post
from watchparty.room.mygifs import my_gif_delete, my_gif_get, my_gif_post
from watchparty.room.roomgifs import gif_delete, gif_get, gif_post
from watchparty.room.rooms import (
    picture_get,
    profile_get,
    profile_picture_delete,
    profile_picture_post,
    profile_post,
    room_page,
    rooms_create,
    rooms_delete,
    rooms_json,
)
from watchparty.telemetry import telemetry_post

if TYPE_CHECKING:
    from watchparty.call.calls import Turn
    from watchparty.chat.emotes import Fetcher
    from watchparty.config import Config
    from watchparty.identity import AdminCheck, AdminLogin, AskInfo, Whoami
    from watchparty.media.copies import CanSee, Notify, StopEncoding
    from watchparty.media.subsync import Runner

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")

# aiohttp's access log prints every request line, and a copy ticket (/copies/file?t=) is a key,
# good for hours. (access_token / ApiKey / api_key: Jellyfin's names, should one
# ever ride a URL here.)
_SECRET_QS = re.compile(r"((?:access_token|api_?key|(?<=[?&])t)=)[^&\s\"']+", re.I)


class _RedactSecrets(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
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


async def config_json(request: web.Request) -> web.Response:
    # no-cache: the pages must always read the CURRENT config (set id, emoteRev, etc.).
    pub = cfgmod.public_subset(request.app[keys.CONFIG])
    pub["subsync"] = (
        request.app[keys.SUBSYNC]["sync"] is not None
    )  # the party room can line subtitles up with the sound
    pub["build"] = request.app[keys.HUB].build
    pub["jellyfinMin"] = JELLYFIN_MIN
    return web.json_response(pub, headers={"Cache-Control": "private, no-cache"})


async def emotes_json(request: web.Request) -> web.Response:
    """The resolved 7TV emote map.

    ETagged on the map hash so repeat page loads are a cheap 304 — the global set is ~1500 emotes. ?room=<id>:
    that party room's map (its own sets, from its Settings), else the server's.
    """
    cache = request.app[keys.EMOTES]
    rid = request.query.get("room", "")
    group = tlmod.ROOM_PREFIX + rid if re.fullmatch(r"[a-z0-9]{6,32}", rid) else None
    _, h, rev = cache.view(group)
    # rev too: a restart bumps it with the map unchanged, and a hash-only ETag answered 304 --
    # the browser kept the old rev and refetched on every reconnect
    etag = '"%s-%d"' % (h, rev)
    headers = {"ETag": etag, "Cache-Control": "private, no-cache"}
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers=headers)
    resp = web.Response(body=cache.body(group), content_type="application/json", headers=headers)
    resp.enable_compression()
    return resp


async def healthz(request: web.Request) -> web.Response:
    return web.Response(text="ok")


def _address(v: str) -> str:
    """The IP address in one entry of a proxy's header, without a port or a zone; "" when it is none."""
    host = v[1:].split("]")[0] if v.startswith("[") else v.split(":")[0] if v.count(":") == 1 else v
    try:
        return str(ipaddress.ip_address(host.split("%")[0]))
    except ValueError:
        return ""


class AccessLog(AccessLogger):
    """The access log: no passing health checks, the viewer's own address, and how long each request took.

    aiohttp's access log minus the health checks that pass: the container's HEALTHCHECK and the ops probes
    were 92% of its lines (2026-10-21..28, 24k of 26k). A failing one is still logged.

    Each line carries how long the request took, in seconds, after the bytes sent (`%Tf`; the line is written
    when the response ends, so a WebSocket's is how long the socket was open and a download's how long it
    ran). Before 2026-12-11 the log had no server-side timing at all.

    The address is the viewer's (wire.client_ip), not the proxy's that carried the request; a header that
    holds no address (a client that got past the proxy can send anything) leaves the socket's peer.
    """

    FORMAT = '%a %t "%r" %s %b %Tfs "%{Referer}i" "%{User-Agent}i"'

    def __init__(self, logger: logging.Logger, log_format: str = FORMAT) -> None:
        super().__init__(logger, self.FORMAT)  # (whatever format the runner passes)

    def log(self, request: web.BaseRequest, response: web.StreamResponse, time: float) -> None:
        if request.path == "/healthz" and response.status == 200:
            return
        super().log(request, response, time)

    def _format_line(
        self, request: web.BaseRequest, response: web.StreamResponse, time: float
    ) -> list[tuple[str | tuple[str, str], str]]:
        # (aiohttp looks its _format_a up on its own class, so overriding that one does nothing)
        try:
            ip = _address(wire.client_ip(request)) if isinstance(request, web.Request) else ""
        except AssertionError:  # not HTTP at all: logged, but never matched to the app
            ip = ""
        return [(k, ip or v if k == "remote_address" else v) for k, v in super()._format_line(request, response, time)]


async def _history_ctx(app: web.Application) -> AsyncIterator[None]:
    app[keys.HUB].restore_history()
    yield
    app[keys.HUB].flush_history()


async def _profiles_ctx(app: web.Application) -> AsyncIterator[None]:
    """Persist what is still waiting: a debounced save, and `seen` bumps touch() left in memory."""
    yield
    app[keys.HUB].flush_profiles()


def create_app(
    cfg: Config,
    config_path: str,
    admin_pw: str,
    emote_fetcher: Fetcher | None = None,
    emote_poll: bool = False,
    config_on_disk_ok: bool = True,
    profiles_path: str | None = None,
    pictures_dir: str | None = None,
    profile_gifs_dir: str | None = None,
    gifs_dir: str | None = None,
    telemetry_path: str | None = None,
    admin_check: AdminCheck | None = None,
    admin_login: AdminLogin | None = None,
    turn: Turn | None = None,
    history_path: str | None = None,
    identity_check: Whoami | None = None,
    copy_cleanup: StopEncoding | None = None,
    copy_notify: Notify | None = None,
    copy_cache_dir: str | None = None,
    copy_cache_bytes: float | None = None,
    copy_access: CanSee | None = None,
    subsync_run: Runner | None = None,
    subsync_dir: str | None = None,
    jellyfin_finder: JellyfinFinder | None = None,
    jellyfin_info: AskInfo | None = None,
) -> web.Application:
    """The whole server.

    Every *_path (and *_dir) left None keeps that state in memory only (tests); identity_check None trusts
    each hello's user name (see identity.Identity; make_app wires Jellyfin, as config jellyfinAuth says).
    jellyfin_finder None: identity.JELLYFIN_URL stays as it is (tests).
    """
    app = web.Application()
    app[keys.CONFIG] = cfg
    app[keys.CONFIG_PATH] = config_path
    app[keys.ADMIN_FAILS] = new_admin_fails()  # admin.py: wrong sign-ins, per address (a dict: frozen app)
    # /admin is for Jellyfin's administrators: login(name, password) -> True / False / None (Jellyfin
    # can't be asked). login None (no Jellyfin to ask): the password (config adminPassword, hashed) is
    # the way in, and it counts only then (admin.py _ways). A dict: /admin's save changes them live
    # (apply_settings), with `jellyfin` the checks to turn back on.
    app[keys.AUTH] = {
        "login": admin_login,
        "pw": admin_pw,
        "jellyfin": (identity_check or jellyfin_whoami, admin_login or jellyfin_admin_login),
    }
    # where this server reaches Jellyfin (identity.JellyfinFinder), and how /admin's save checks an
    # address it is given (the finder's own way when there is one)
    app[keys.JELLYFIN_FINDER] = jellyfin_finder
    app[keys.JELLYFIN_INFO] = jellyfin_info or (jellyfin_finder.info if jellyfin_finder is not None else None)
    app[keys.ADMIN_LOGINS] = new_admin_logins()
    app[keys.ADMIN_SESSIONS] = new_admin_sessions()  # the browsers signed in (admin.py: a cookie each)
    app[keys.ADMIN_SIGNED_OUT] = {}  # hash of a token signed out on the pages -> when (admin_session_delete)
    app[keys.TELEMETRY_PATH] = telemetry_path
    # A dict for the same frozen-Application reason as config_state below.
    app[keys.TELEMETRY_STATE] = {"times": deque(), "warned": False}
    # the Jellyfin admin-token verifier (identity.check_admin_token), injectable for tests (default
    # asks the real Jellyfin at JELLYFIN_URL), and its verdicts (a dict, same reason)
    app[keys.ADMIN_CACHE] = {}
    app[keys.ADMIN_CHECK] = admin_check or jellyfin_is_admin
    # party copies: the one conversion slot, how a lapsed booking's encoding is stopped, and where
    # its notices go (both injectable for tests; defaults: the real Jellyfin, ntfy when configured)
    app[keys.COPY_SLOT] = CopySlot()
    app[keys.COPY_CLEANUP] = copy_cleanup or jellyfin_stop_encoding
    # None: ntfy_publish, to the server /admin names (config ntfyUrl), at each notice; none set, no notice
    app[keys.COPY_NOTIFY] = copy_notify
    app[keys.COPY_ENDED] = {}  # (user, item) -> when that copy's last booking ended
    app[keys.COPY_TASKS] = set()
    # the copy cache (copy_cache_dir None: off, each tab fetches its own from Jellyfin). Its size and
    # age are config copyCacheGb / copyCacheDays, changed live by /admin (0 GB: it keeps nothing)
    cap = cfg.get("copyCacheGb", 40) * 1e9 if copy_cache_bytes is None else copy_cache_bytes
    app[keys.COPY_CACHE] = None
    if copy_cache_dir:
        try:
            age = cfg.get("copyCacheDays", 30) * 86400
            app[keys.COPY_CACHE] = CopyCache(copy_cache_dir, cap, max_age_s=age).load()
        except OSError as e:  # (an unwritable data dir must not take the chat down)
            log.warning("copy cache off: can't use %s (%s)", copy_cache_dir, e)
    app[keys.COPY_ACCESS] = copy_access or jellyfin_can_see
    # the party room's subtitle sync (subsync_run None: ffmpeg + ffsubsync when installed, else off)
    subsync.setup(app, subsync_run, subsync_dir, ffmpeg=cfg.get("ffmpeg", "ffmpeg"))
    store = profilesmod.ProfileStore(profiles_path, pictures_dir, profile_gifs_dir).load()
    if store.recovered:
        log.warning("profiles.json was unreadable; moved to %s and started empty", store.recovered)
    if store.dropped:
        log.warning("dropped %d malformed profile entries", store.dropped)
    app[keys.PROFILES] = store
    calllog = calltel.CallLog(app[keys.TELEMETRY_PATH])
    calllog.load_tail()  # a deploy must not blank the admin Calls section
    app[keys.PROBE] = relayprobe.RelayProbe()  # the relay probe's tickets (handed out in call-ok)
    app[keys.PROBE_SOCKS] = set()  # its open sockets (closed on shutdown)
    app[keys.HUB] = Hub(
        cfg,
        profiles=store,
        calllog=calllog,
        turn=turn,
        probe=app[keys.PROBE],
        history=HistoryStore(history_path),
        identify=identity_check,
        gifs_dir=gifs_dir,
    )
    if admin_check is None:
        # Jellyfin's own admin check: the hello's /Users/Me already says whether the token is an
        # administrator's, so the room list's admin link asks nothing more (identity.Identity._ask)
        app[keys.HUB].ident.admin_cache = app[keys.ADMIN_CACHE]
    if jellyfin_finder is not None:
        # another address may be another Jellyfin (with no Id to check): what the old one said about
        # who is who, and who is an administrator, is forgotten
        def _jellyfin_moved() -> None:
            app[keys.HUB].ident.forget()
            app[keys.ADMIN_CACHE].clear()

        jellyfin_finder.on_move = _jellyfin_moved
    # /admin's saves, one at a time: each reads the settings, may wait on Jellyfin, then writes them
    app[keys.ADMIN_SAVE_LOCK] = asyncio.Lock()
    # A dict, not a bare key, because aiohttp freezes the Application mapping once the
    # runner starts -- app[...] = ... after that point is deprecated (a warning on 3.x, an
    # error later). Mutating this dict's
    # values (from refresh_emotes / admin_post) stays legal for the app's whole lifetime.
    # config_on_disk_ok=False means make_app found an invalid config.json on disk and
    # deliberately left it alone for the operator to fix (see make_app); refresh_emotes
    # must not clobber it with defaults just because the poll loop ran.
    app[keys.CONFIG_STATE] = {"on_disk_ok": config_on_disk_ok, "warned_unpersisted": False}
    # rev is seeded from config so it stays monotonic across restarts. The first refresh
    # after a restart always looks like a change and bumps it once — accepted, since a
    # restart already drops every WS client.
    app[keys.EMOTES] = emotesmod.EmoteCache(rev=cfg.get("emoteRev", 0))
    app[keys.HUB].emotes = app[keys.EMOTES]
    app[keys.HUB].build = web_build()
    app[keys.EMOTE_FETCH] = emote_fetcher
    app[keys.EMOTE_POLL] = emote_poll
    app.cleanup_ctx.append(_jellyfin_ctx)
    app.cleanup_ctx.append(_emote_ctx)
    app.cleanup_ctx.append(_profiles_ctx)
    app.cleanup_ctx.append(_history_ctx)
    app.cleanup_ctx.append(_copy_slot_ctx)
    app.cleanup_ctx.append(_copy_cache_ctx)
    app.on_shutdown.append(_close_sockets)
    app.on_shutdown.append(subsync.subsync_shutdown)
    app.on_shutdown.append(_copy_cache_shutdown)
    app.add_routes(
        [
            web.get("/healthz", healthz),
            web.get("/", room_page),
            web.get("/rooms.json", rooms_json),
            web.post("/rooms", rooms_create),
            web.delete("/rooms/{rid}", rooms_delete),
            web.post("/rooms/{rid}/gifs", gif_post),
            web.delete("/rooms/{rid}/gifs/{gid}", gif_delete),
            web.get("/gifs/{gid}.{ext}", gif_get),
            web.post("/rooms/{rid}/gif-search", gif_search_post),
            web.get("/profile", profile_get),
            web.post("/profile", profile_post),
            web.post("/profile/picture", profile_picture_post),
            web.delete("/profile/picture", profile_picture_delete),
            web.post("/profile/gifs", my_gif_post),
            web.delete("/profile/gifs/{gid}", my_gif_delete),
            web.get("/pictures/{pid}.jpg", picture_get),
            web.get("/profile-gifs/{gid}.{ext}", my_gif_get),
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
            web.post("/copies/slot", copies_slot_post),
            web.post("/copies/rooms", copies_rooms_post),
            web.get("/copies/file", copies_file),
            web.get("/copies/index", copies_index),
            web.post("/subsync", subsync.subsync_post),
            web.get("/subsync/file/{name}", subsync.subsync_file),
            web.get("/subs/{item}/{msid}/{sub}.{fmt}", subsync.subs_file),
        ]
        + [web.get("/" + name, web_asset(name)) for name in WEB_ASSETS]
    )
    return app


def make_app() -> web.Application:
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
            if err:  # (load_config has said which setting is at its default)
                config_on_disk_ok = False
        except Exception:
            config_on_disk_ok = False  # (and load_config has said so)
    if cfg["adminPassword"] and not cfg["adminPassword"].startswith("scrypt$"):
        # a password typed into config.json by hand: kept hashed from now on
        cfg["adminPassword"] = hash_password(cfg["adminPassword"])
        if config_on_disk_ok:
            try:
                cfgmod.save_config(settings.CONFIG_PATH, cfg)
            except OSError as e:
                log.warning("cannot write %s (%s): the admin password stays as typed there", settings.CONFIG_PATH, e)
    auth = cfg["jellyfinAuth"]
    return create_app(
        cfg,
        settings.CONFIG_PATH,
        cfg["adminPassword"],
        emote_poll=True,
        config_on_disk_ok=config_on_disk_ok,
        profiles_path=settings.PROFILES_PATH,
        pictures_dir=settings.PICTURES_DIR,
        profile_gifs_dir=settings.PROFILE_GIFS_DIR,
        gifs_dir=settings.GIFS_DIR,
        history_path=settings.HISTORY_PATH,
        telemetry_path=settings.TELEMETRY_PATH,
        identity_check=jellyfin_whoami if auth else None,
        admin_login=jellyfin_admin_login if auth else None,
        turn=callsmod.turn_from_config(cfg),
        copy_cache_dir=settings.beside_config("copies"),
        subsync_dir=settings.beside_config("subsync"),
        jellyfin_finder=JellyfinFinder(cfg),
    )


def _log_to_file(path: str) -> None:
    """Also log to a rotating file (settings.LOG_PATH): the records the filters above already cleaned."""
    if not path:
        return
    try:
        # (a first start with a new --config directory: config.json, which makes it, is written later)
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        h = logging.handlers.RotatingFileHandler(
            path, maxBytes=settings.LOG_MAX_BYTES, backupCount=settings.LOG_KEEP, encoding="utf-8"
        )
    except OSError as e:
        log.warning("can't log to %s (%s); docker logs only", path, e)
        return
    h.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
    logging.getLogger().addHandler(h)


def main(argv: list[str] | None = None) -> None:
    settings.parse_args(argv)
    why, can_serve = web_trouble()
    if not can_serve:
        raise SystemExit(why)
    _log_to_file(settings.LOG_PATH)
    if why:
        log.warning("%s", why)
    app = make_app()
    cfg = app[keys.CONFIG]
    auth = cfg["jellyfinAuth"]
    if not auth and cfg["turnKeyId"] + cfg["turnSecret"]:
        log.warning("TURN is set up but Jellyfin sign-in is off: TURN credentials are NOT handed out")
    if not auth and cfg["klipyKey"]:
        log.warning("a KLIPY key is set but Jellyfin sign-in is off: there is no GIF search")
    log.info(
        "watchparty server on %s:%d (config=%s, admin=%s, jellyfin=%s)",
        settings.HOST,
        settings.PORT,
        settings.CONFIG_PATH,
        "Jellyfin administrators" if auth else "password" if cfg["adminPassword"] else "DISABLED",
        cfg["jellyfinPublicUrl"] or "(no address set: found where it usually is)" if auth else "OFF",
    )
    web.run_app(app, host=settings.HOST, port=settings.PORT, print=None, access_log_class=AccessLog)
