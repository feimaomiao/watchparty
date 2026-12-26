from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
from collections import deque
from collections.abc import Generator
from typing import TYPE_CHECKING, Literal, NamedTuple, TypedDict

from aiohttp import web

from watchparty import config as cfgmod
from watchparty import identity, keys, wire
from watchparty.call import calls as callsmod
from watchparty.chat.emotepoll import refresh_emotes
from watchparty.identity import Refused
from watchparty.room import gifsearch
from watchparty.room.rooms import PAGE_HEADERS

if TYPE_CHECKING:
    from watchparty.chat.emotes import EmoteCache
    from watchparty.config import Config
    from watchparty.identity import AdminLogin, Whoami
    from watchparty.jsonfile import Json

log = logging.getLogger("watchparty")

ADMIN_LOGIN_IDLE_S = 900
ADMIN_LOGIN_MAX_S = 12 * 3600
ADMIN_LOGINS_MAX = 64

ADMIN_COOKIE = "wp_admin"
ADMIN_SESSION_S = 900
ADMIN_SESSIONS_MAX = 64
ADMIN_SESSION_BODY_MAX = 4096
_COOKIE_PATH_RE = re.compile(r"^(?:/[A-Za-z0-9._~-]{1,64}){0,8}/admin$")
NO_STORE = {"Cache-Control": "no-store"}

ADMIN_FREE_TRIES = 5
ADMIN_LOCK_MAX_S = 300
ADMIN_FAIL_FORGET_S = 900
ADMIN_ALL_FAILS = 50
ADMIN_ALL_WINDOW_S = 600
ADMIN_ALL_LOCK_S = 600
ADMIN_ADDRS_MAX = 4096


class AddressFails(TypedDict):
    n: int
    last: float
    until: float


class AdminLogins(TypedDict):
    key: bytes
    ok: dict[str, list[float]]
    pending: dict[str, asyncio.Future[bool | None]]


class AdminSession(TypedDict):
    kind: Literal["token", "password"]
    born: float
    seen: float


type SignIn = Literal["ok", "disabled", "locked", "unavailable", "unauth"]


class JellyfinAnswer(NamedTuple):
    admin: bool | None
    fresh: bool


class Ways(NamedTuple):
    password: str
    jellyfin: AdminLogin | None


class Auth(TypedDict):
    login: AdminLogin | None
    pw: str
    jellyfin: tuple[Whoami, AdminLogin]


def _now() -> float:
    return time.monotonic()


def new_admin_logins() -> AdminLogins:
    return {"key": os.urandom(32), "ok": {}, "pending": {}}


def new_admin_sessions() -> dict[str, AdminSession]:
    return {}


def _session_key(sid: str) -> str:
    return hashlib.sha256(sid.encode("utf-8", "replace")).hexdigest()


def _session_live(app: web.Application, sid: str) -> bool:
    if not sid or len(sid) > 128:
        return False
    sessions, now, key = app[keys.ADMIN_SESSIONS], _now(), _session_key(sid)
    ses = sessions.get(key)
    if ses is None:
        return False
    if ses["kind"] == "token":
        live = now - ses["born"] <= ADMIN_SESSION_S
    else:
        live = now - ses["seen"] <= ADMIN_LOGIN_IDLE_S and now - ses["born"] <= ADMIN_LOGIN_MAX_S
    if not live:
        del sessions[key]
        return False
    ses["seen"] = now
    return True


def _session_open(app: web.Application, kind: Literal["token", "password"], held: str = "") -> str:
    sessions, now = app[keys.ADMIN_SESSIONS], _now()
    if held and len(held) <= 128:
        sessions.pop(_session_key(held), None)
    if len(sessions) >= ADMIN_SESSIONS_MAX:
        for k in sorted(sessions, key=lambda k: sessions[k]["seen"])[: len(sessions) // 2 + 1]:
            del sessions[k]
    sid = secrets.token_urlsafe(32)
    sessions[_session_key(sid)] = {"kind": kind, "born": now, "seen": now}
    return sid


def _login_key(logins: AdminLogins, name: str, word: str) -> str:
    return hmac.new(logins["key"], (name + "\0" + word).encode("utf-8"), hashlib.sha256).hexdigest()


async def _jellyfin_login(app: web.Application, login: AdminLogin, name: str, word: str) -> JellyfinAnswer:
    logins, now = app[keys.ADMIN_LOGINS], _now()
    key = _login_key(logins, name, word)
    hit = logins["ok"].get(key)
    if hit is not None:
        if now - hit[1] <= ADMIN_LOGIN_IDLE_S and now - hit[0] <= ADMIN_LOGIN_MAX_S:
            hit[1] = now
            return JellyfinAnswer(admin=True, fresh=False)
        del logins["ok"][key]
    task = logins["pending"].get(key)
    if task is None:
        task = logins["pending"][key] = asyncio.ensure_future(login(name, word))
        task.add_done_callback(lambda _t: logins["pending"].pop(key, None))
    try:
        verdict = await asyncio.shield(task)
    except Exception:
        return JellyfinAnswer(admin=None, fresh=True)
    fresh = key not in logins["ok"]
    if verdict is True and fresh:
        if len(logins["ok"]) >= ADMIN_LOGINS_MAX:
            logins["ok"].clear()
        logins["ok"][key] = [now, now]
    return JellyfinAnswer(admin=verdict if verdict is None else bool(verdict), fresh=fresh)


def _ways(app: web.Application) -> Ways:
    login = app[keys.AUTH]["login"]
    return Ways(password=app[keys.AUTH]["pw"] if login is None else "", jellyfin=login)


_SCRYPT = {"n": 2**14, "r": 8, "p": 1, "dklen": 32}
_pw_seen: dict[str, bool] = {}


def hash_password(word: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(word.encode("utf-8"), salt=salt, **_SCRYPT)
    return "scrypt$%s$%s" % (base64.b64encode(salt).decode("ascii"), base64.b64encode(dk).decode("ascii"))


def password_ok(stored: str, word: str) -> bool:
    if not stored or not word:
        return False
    if not stored.startswith("scrypt$"):
        return hmac.compare_digest(word.encode("utf-8"), stored.encode("utf-8"))
    key = hashlib.sha256((stored + "\0" + word).encode("utf-8")).hexdigest()
    if key in _pw_seen:
        return _pw_seen[key]
    try:
        _, salt, want = stored.split("$")
        got = hashlib.scrypt(word.encode("utf-8"), salt=base64.b64decode(salt), **_SCRYPT)
        ok = hmac.compare_digest(got, base64.b64decode(want))
    except (ValueError, TypeError):
        ok = False
    if len(_pw_seen) >= 64:
        _pw_seen.clear()
    _pw_seen[key] = ok
    return ok


async def _admin_state(request: web.Request) -> SignIn:
    app = request.app
    ways = _ways(app)
    if not ways.password and ways.jellyfin is None:
        return "disabled"
    if _session_live(app, request.cookies.get(ADMIN_COOKIE, "")):
        return "ok"
    hdr = request.headers.get("Authorization", "")
    if hdr.startswith("Basic "):
        try:
            supplied = base64.b64decode(hdr[6:]).decode("utf-8", "replace")
        except Exception:
            supplied = ""
        name, word = supplied.split(":", 1) if ":" in supplied else ("", supplied)
        return await _password_state(app, wire.client_ip(request), name, word)
    return "unauth"


class LoginThrottle:
    def __init__(self) -> None:
        self.by: dict[str, AddressFails] = {}
        self.recent: deque[float] = deque()
        self.until = 0.0
        self.good: set[str] = set()
        self.flying: dict[str, int] = {}

    def locked(self, ip: str, now: float) -> bool:
        fails = self.by.get(ip)
        if fails is not None and now < fails["until"]:
            return True
        return now < self.until and ip not in self.good

    def lock_left(self, ip: str, now: float) -> float:
        f = self.by.get(ip)
        return max(f["until"] if f is not None else 0.0, self.until) - now

    @contextlib.contextmanager
    def guess(self, ip: str, now: float) -> Generator[bool]:
        """Holds one of the address's guesses in flight; False when none is left to take."""
        fails = self.by.get(ip)
        if self.flying.get(ip, 0) >= max(1, ADMIN_FREE_TRIES - (fails["n"] if fails is not None else 0)):
            yield False
            return
        while self.recent and now - self.recent[0] > ADMIN_ALL_WINDOW_S:
            self.recent.popleft()
        if ip not in self.good and len(self.recent) + sum(self.flying.values()) > ADMIN_ALL_FAILS:
            yield False
            return
        self.flying[ip] = self.flying.get(ip, 0) + 1
        try:
            yield True
        finally:
            left = self.flying.get(ip, 1) - 1
            if left > 0:
                self.flying[ip] = left
            else:
                self.flying.pop(ip, None)

    def passed(self, ip: str) -> None:
        self.by.pop(ip, None)
        if len(self.good) < ADMIN_ADDRS_MAX:
            self.good.add(ip)

    def failed(self, ip: str, now: float) -> None:
        fails = self.by.get(ip)
        if fails is None or now - fails["last"] > ADMIN_FAIL_FORGET_S:
            fails = AddressFails(n=0, last=now, until=0.0)
        if ip not in self.by and len(self.by) >= ADMIN_ADDRS_MAX:
            self._forget_addrs(now)
        self.by[ip] = fails
        fails["n"] += 1
        fails["last"] = now
        if fails["n"] > ADMIN_FREE_TRIES:
            lock = min(ADMIN_LOCK_MAX_S, 2 ** min(fails["n"] - ADMIN_FREE_TRIES - 1, 9))
            fails["until"] = now + lock
            log.warning("admin: %d wrong sign-ins in a row from %s; locked for %d s", fails["n"], ip, lock)
        recent = self.recent
        recent.append(now)
        while recent and now - recent[0] > ADMIN_ALL_WINDOW_S:
            recent.popleft()
        if len(recent) > ADMIN_ALL_FAILS and now >= self.until:
            self.until = now + ADMIN_ALL_LOCK_S
            recent.clear()
            log.warning(
                "admin: more than %d wrong passwords in %d s from %d addresses; locked for %d s "
                "(except addresses that signed in)",
                ADMIN_ALL_FAILS,
                ADMIN_ALL_WINDOW_S,
                len(self.by),
                ADMIN_ALL_LOCK_S,
            )

    def _forget_addrs(self, now: float) -> None:
        by = self.by
        stale = [a for a, f in by.items() if f["until"] <= now and now - f["last"] > ADMIN_FAIL_FORGET_S]
        for a in stale:
            del by[a]
        if len(by) >= ADMIN_ADDRS_MAX:
            for a in sorted(by, key=lambda a: by[a]["last"])[: len(by) // 2]:
                del by[a]


async def _password_state(app: web.Application, ip: str, name: str, word: str) -> SignIn:
    pw, login = _ways(app)
    throttle, logins, now = app[keys.ADMIN_THROTTLE], app[keys.ADMIN_LOGINS], _now()
    if throttle.locked(ip, now):
        return "locked"
    ok = bool(pw) and await asyncio.to_thread(password_ok, pw, word)
    key = _login_key(logins, name, word) if login is not None and name and word else ""
    if not ok and login is not None and key:
        asks = key not in logins["ok"] and key not in logins["pending"]
        with throttle.guess(ip, now) if asks else contextlib.nullcontext(True) as allowed:
            if not allowed:
                return "locked"
            answer = await _jellyfin_login(app, login, name, word)
        if answer.admin is None:
            return "unavailable"
        ok = answer.admin
        if ok and answer.fresh:
            log.info("admin: Jellyfin administrator %s signed in from %s", wire._clean_field(name, 64), ip)
    if ok:
        throttle.passed(ip)
        return "ok"
    throttle.failed(ip, now)
    return "unauth"


def _lock_left(request: web.Request) -> float:
    return request.app[keys.ADMIN_THROTTLE].lock_left(wire.client_ip(request), _now())


def _who(app: web.Application) -> str:
    return "the admin password" if app[keys.AUTH]["login"] is None else "a Jellyfin administrator's name and password"


_DISABLED = (
    "Admin disabled: Jellyfin sign-in is off (config jellyfinAuth) and no admin password is set: "
    'set "adminPassword" in config.json and restart.'
)
_NO_JELLYFIN = "Jellyfin can't be reached to check this sign-in. Try again in a moment."


def _refusal(request: web.Request, state: SignIn) -> web.Response:
    if state == "disabled":
        return web.Response(status=503, text=_DISABLED)
    if state == "locked":
        wait = max(1, int(_lock_left(request) + 0.999))
        return web.Response(
            status=429, headers={"Retry-After": str(wait)}, text="Too many wrong sign-ins: try again in %d s." % wait
        )
    return web.Response(status=503, headers={"Retry-After": "5"}, text=_NO_JELLYFIN)


async def _admin_guard(request: web.Request, page: bool = False) -> web.Response | None:
    state = await _admin_state(request)
    if state == "ok":
        return None
    no = _refusal(request, state) if state != "unauth" else None
    if page and state != "disabled":
        hdrs = dict(PAGE_HEADERS, **NO_STORE)
        if no is not None and "Retry-After" in no.headers:
            hdrs["Retry-After"] = no.headers["Retry-After"]
        return web.Response(
            status=no.status if no is not None else 401,
            text=render_signin(request.app),
            content_type="text/html",
            headers=hdrs,
        )
    if no is not None:
        return no
    return web.Response(status=401, headers=NO_STORE, text="Sign in with %s." % _who(request.app))


def _cookie_path(data: object) -> str:
    path = data.get("path") if isinstance(data, dict) else None
    return path if isinstance(path, str) and _COOKIE_PATH_RE.match(path) else "/admin"


def _https(request: web.Request) -> bool:
    proto = request.headers.get("X-Forwarded-Proto", "").split(",")[-1].strip().lower()
    return request.secure or proto == "https" or request.headers.get("Origin", "").lower().startswith("https://")


async def admin_session_get(request: web.Request) -> web.Response:
    """Whether this browser holds a session.

    A navigation from another site arrives without a SameSite=Strict cookie, so the sign-in page asks again.
    """
    live = _session_live(request.app, request.cookies.get(ADMIN_COOKIE, ""))
    return web.json_response({"ok": live}, status=200 if live else 401, headers=NO_STORE)


async def admin_session_post(request: web.Request) -> web.Response:
    """Open a session, or renew one that a token opened.

    Takes X-Jellyfin-Token, else a JSON name and password. 403: the token is no administrator's. 401: the token is
    nobody's. Neither counts toward the sign-in lock.
    """
    app = request.app
    pw, login = _ways(app)
    if not pw and login is None:
        return web.json_response({"error": _DISABLED}, status=503, headers=NO_STORE)
    if request.content_type != "application/json":
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    data = await wire.read_json_object(request, ADMIN_SESSION_BODY_MAX)
    if isinstance(data, wire.BadBody):
        return web.json_response({"error": data.error}, status=data.status, headers=NO_STORE)
    ip, token = wire.client_ip(request), request.headers.get("X-Jellyfin-Token", "").strip()
    held = request.cookies.get(ADMIN_COOKIE, "")
    if token:
        ok, ended, who = False, False, ""
        if login is not None and identity._TOKEN_RE.match(token):
            out = app[keys.ADMIN_SIGNED_OUT].get(hashlib.sha256(token.encode("utf-8")).hexdigest())
            ident = app[keys.HUB].ident
            if out is not None and _now() - out <= ADMIN_SESSION_S:
                ended = True
            elif ident.on:
                got = await ident.whoami(token)
                if not isinstance(got, Refused):
                    who = got
                elif got.why == "jellyfin":
                    ok = None
                else:
                    ended = True
            if not ended and ok is not None:
                ok = await identity.check_admin_token(app, token)
        if ok is None:
            return web.json_response(
                {"error": _NO_JELLYFIN}, status=503, headers=dict(NO_STORE, **{"Retry-After": "5"})
            )
        if not ok:
            return web.json_response(
                {"error": "that Jellyfin sign-in has ended" if ended else "not a Jellyfin administrator's sign-in"},
                status=401 if ended else 403,
                headers=NO_STORE,
            )
        renewal = bool(held) and len(held) <= 128 and _session_key(held) in app[keys.ADMIN_SESSIONS]
        sid = _session_open(app, "token", held)
        if not renewal:
            log.info(
                "admin: Jellyfin administrator %s signed in from %s (the sign-in their browser has here)",
                who or "(name not asked)",
                ip,
            )
    else:
        name = wire._clean_text(data.get("name") or "")[:256]
        word = wire._clean_text(data.get("password") or "")[:1024]
        state = await _password_state(app, ip, name, word) if word else "unauth"
        if state == "unauth":
            return web.json_response({"error": "wrong sign-in"}, status=401, headers=NO_STORE)
        if state != "ok":
            no = _refusal(request, state)
            hdrs = dict(NO_STORE, **{k: v for k, v in no.headers.items() if k == "Retry-After"})
            return web.json_response({"error": no.text}, status=no.status, headers=hdrs)
        sid = _session_open(app, "password", held)
    resp = web.json_response({"ok": True}, headers=NO_STORE)
    resp.set_cookie(
        ADMIN_COOKIE, sid, httponly=True, samesite="Strict", secure=_https(request), path=_cookie_path(data)
    )
    return resp


async def admin_session_delete(request: web.Request) -> web.Response:
    """End this browser's session.

    A token sent along opens no session for a while after.
    """
    app = request.app
    app[keys.ADMIN_SESSIONS].pop(_session_key(request.cookies.get(ADMIN_COOKIE, "")), None)
    token = request.headers.get("X-Jellyfin-Token", "").strip()
    if identity._TOKEN_RE.match(token):
        key, out, now = hashlib.sha256(token.encode("utf-8")).hexdigest(), app[keys.ADMIN_SIGNED_OUT], _now()
        app[keys.ADMIN_CACHE].pop(key, None)
        for k in [k for k, t in out.items() if now - t > ADMIN_SESSION_S]:
            del out[k]
        if len(out) >= ADMIN_SESSIONS_MAX * 4:
            out.clear()
        out[key] = now
    data = await wire.read_json_object(request, ADMIN_SESSION_BODY_MAX)
    resp = web.json_response({"ok": True}, headers=NO_STORE)
    resp.del_cookie(ADMIN_COOKIE, path=_cookie_path(data))
    return resp


async def admin_get(request: web.Request) -> web.Response:
    guard = await _admin_guard(request, page=True)
    if guard is not None:
        return guard
    app = request.app
    return web.Response(
        text=render_admin(
            app[keys.CONFIG],
            app[keys.EMOTES],
            ice_status=callsmod.ice_status(app[keys.CONFIG], app[keys.HUB].turn),
            jellyfin_status=jellyfin_status(app),
        ),
        content_type="text/html",
        headers=dict(PAGE_HEADERS, **NO_STORE),
    )


def jellyfin_status(app: web.Application) -> str:
    off = "" if app[keys.AUTH]["login"] is not None else "Jellyfin sign-in is off. "
    finder = app[keys.JELLYFIN_FINDER]
    if finder is None:
        return off + "This server asks Jellyfin at %s." % identity.JELLYFIN_URL
    st = finder.state
    url = st.get("url")
    if not url:
        return off + "This server can't find Jellyfin: %s. Nothing that asks it works until it can." % st.get(
            "error", ""
        )
    who = "Jellyfin “%s”%s" % (st["name"] or st["id"], " (%s)" % st["version"] if st.get("version") else "")
    if identity.jellyfin_too_old(st.get("version", "")):
        off += "This Jellyfin is too old: party rooms need Jellyfin %s or newer. " % identity.JELLYFIN_MIN
    if st["how"] == "same":
        return off + "This server reaches %s at the Jellyfin address, as viewers do." % who
    if st["how"] == "set":
        return off + "This server reaches %s at %s, the address set for it below." % (who, url)
    where = "on the Docker host" if "host.docker.internal" in url else "on this machine"
    found = "This server reaches %s %s, at %s: found by itself, nothing to set." % (who, where, url)
    return off + found + " Viewers still use the Jellyfin address."


_JELLYFIN_KEYS = ("jellyfinPublicUrl", "jellyfinServerUrl", "jellyfinId", "jellyfinAuth")
_TURN_KEYS = ("turnKeyId", "turnKeyToken", "turnUrls", "turnSecret", "turnTtlS", "jellyfinAuth")


def apply_settings(app: web.Application, before: Config, saver: str = "") -> None:
    cfg, hub = app[keys.CONFIG], app[keys.HUB]
    changed = {k for k in cfgmod.DEFAULTS if cfg.get(k) != before.get(k)}
    sessions = app[keys.ADMIN_SESSIONS]
    if "jellyfinAuth" in changed:
        sessions.clear()
    elif "adminPassword" in changed and not cfg["jellyfinAuth"]:
        mine = sessions.get(_session_key(saver)) if saver and len(saver) <= 128 else None
        sessions.clear()
        if mine is not None:
            sessions[_session_key(saver)] = mine
    if changed & {"jellyfinAuth", "adminPassword"}:
        whoami, login = app[keys.AUTH]["jellyfin"]
        on = cfg["jellyfinAuth"]
        app[keys.AUTH]["login"] = login if on else None
        app[keys.AUTH]["pw"] = cfg["adminPassword"]
        hub.ident.check = whoami if on else None
        hub.ident.forget()
        app[keys.ADMIN_CACHE].clear()
        app[keys.ADMIN_LOGINS]["ok"].clear()
        if "jellyfinAuth" in changed:
            log.warning("admin: Jellyfin sign-in turned %s", "on" if on else "OFF (names are trusted)")
    if "historySize" in changed:
        for r in hub.rooms.values():
            r.history = deque(r.history, maxlen=cfg["historySize"])
        hub.save_history()
    if changed & set(_TURN_KEYS):
        hub.turn = callsmod.turn_from_config(cfg)
    cache = app[keys.COPY_CACHE]
    if cache is not None and changed & {"copyCacheGb", "copyCacheDays"}:
        cache.cap, cache.max_age = cfg["copyCacheGb"] * 1e9, cfg["copyCacheDays"] * 86400
        cache.evict(0)


def _write_config(app: web.Application, cfg: Config) -> None:
    cfgmod.save_config(app[keys.CONFIG_PATH], cfg)
    state = app[keys.CONFIG_STATE]
    state["on_disk_ok"] = True
    state["warned_unpersisted"] = False


async def admin_post(request: web.Request) -> web.Response:
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    app = request.app
    # aiohttp's request.json() ignores Content-Type, and a cross-site form can post without a CORS preflight only as
    # a form type: requiring application/json forces the preflight, which /admin answers with no CORS headers.
    if request.content_type != "application/json":
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "invalid JSON"}, status=400)
    if not isinstance(data, dict):
        return web.json_response({"error": "the settings must be a JSON object"}, status=400)
    data.pop("emoteRev", None)
    word = data.get("adminPassword")
    if isinstance(word, str) and word:
        try:
            word.encode("utf-8")
        except UnicodeEncodeError:
            word = None  # (a lone surrogate: JSON lets one through)
        if word is None or len(word) > 1024:
            return web.json_response({"error": "adminPassword must be text, up to 1024 chars"}, status=400)
        data["adminPassword"] = await asyncio.to_thread(hash_password, word)
    async with app[keys.ADMIN_SAVE_LOCK]:
        return await _save(request, app, data)


async def _save(request: web.Request, app: web.Application, data: dict[str, Json]) -> web.Response:
    before = app[keys.CONFIG]
    for k in cfgmod.FILE_ONLY:
        if k in data and data[k] != before.get(k):
            return web.json_response({"error": "%s is set in config.json on the server, not here" % k}, status=400)
    if before.get("jellyfinAuth") and data.get("jellyfinAuth", True) is False:
        return web.json_response(
            {"error": "jellyfinAuth is turned off in config.json on the server, not here"}, status=400
        )
    cfg, err = cfgmod.validate_config(cfgmod.overlay(before, data))
    if cfg is None:
        return web.json_response({"error": err}, status=400)
    for secret, where in (("ntfyToken", "ntfyUrl"), ("turnSecret", "turnUrls")):
        if cfg[secret] and secret not in data and cfg[where] != before.get(where):
            return web.json_response(
                {"error": "%s must be typed again (or cleared): it was saved for the old address" % secret}, status=400
            )
    if not cfg["jellyfinAuth"] and not cfg["adminPassword"]:
        return web.json_response(
            {"error": "adminPassword is needed with Jellyfin sign-in off: it is then the only way into this page"},
            status=400,
        )
    probe = app[keys.JELLYFIN_INFO]
    if cfg["jellyfinAuth"] and probe is not None and any(cfg[k] != before.get(k) for k in _JELLYFIN_KEYS):
        found = await identity.find_jellyfin(cfg, probe)
        if not found.get("url"):
            key = "jellyfinServerUrl" if cfg["jellyfinServerUrl"] else "jellyfinPublicUrl"
            return web.json_response(
                {
                    "error": "%s can't be reached from this server (%s). Nothing was saved: with it, nobody could "
                    "sign in. Check the address, or set the one this server uses." % (key, found["error"])
                },
                status=400,
            )
    try:
        _write_config(app, cfg)
    except OSError as e:
        log.warning("admin save: cannot write config (%s); nothing applied", e)
        return web.json_response({"error": f"could not save config: {e.strerror or e}"}, status=500)
    before = before.copy()
    app[keys.CONFIG].update(cfg)
    apply_settings(app, before, saver=request.cookies.get(ADMIN_COOKIE, ""))
    if any(cfg[k] != before.get(k) for k in gifsearch.SETTINGS):
        await app[keys.HUB].gif_search.renew()
    finder = app[keys.JELLYFIN_FINDER]
    if finder is not None and any(cfg[k] != before.get(k) for k in _JELLYFIN_KEYS):
        await finder.look()
    if json.dumps(cfg["sevenTv"], sort_keys=True) != json.dumps(before.get("sevenTv"), sort_keys=True):
        await refresh_emotes(app)
    return web.json_response({"ok": True, "secrets": {k: bool(cfg[k]) for k in cfgmod.SECRET_KEYS}})


async def admin_calls_json(request: web.Request) -> web.Response:
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    hub = request.app[keys.HUB]
    return web.json_response(hub.calllog.view(hub.calls.rosters()), headers={"Cache-Control": "no-store"})


async def admin_refresh_emotes(request: web.Request) -> web.Response:
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    if request.content_type != "application/json":
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    changed = await refresh_emotes(request.app)
    cache = request.app[keys.EMOTES]
    return web.json_response(
        {"ok": True, "emoteRev": cache.rev, "changed": changed, "count": len(cache.merged), "error": cache.last_error}
    )


def _esc(s: object) -> str:
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _ago(seconds: float) -> str:
    s = int(max(0, seconds))
    if s < 90:
        return "%ds" % s
    if s < 5400:
        return "%dm" % (s // 60)
    return "%dh" % (s // 3600)


def _emote_status(cache: EmoteCache) -> str:
    parts = ["%d emotes loaded (rev %d)" % (len(cache.merged), cache.rev)]
    if cache.rooms:
        parts.append(
            "%d room%s with %s own sets"
            % (len(cache.rooms), "" if len(cache.rooms) == 1 else "s", "its" if len(cache.rooms) == 1 else "their")
        )
    parts.append("last refreshed %s ago" % _ago(time.time() - cache.last_ok) if cache.last_ok else "never refreshed")
    if cache.last_error:
        parts.append("last error: " + cache.last_error)
    return " · ".join(parts)


def _fill(page: str, **values: str) -> str:
    return re.sub(r"\{(%s)\}" % "|".join(values), lambda m: values[m[1]], page)


def _page(name: str) -> str:
    with open(os.path.join(os.path.dirname(__file__), "pages", name), encoding="utf-8") as f:
        return f.read()


_ADMIN_HTML = _page("admin.html")
_SIGNIN_HTML = _page("signin.html")


def render_signin(app: web.Application) -> str:
    jellyfin = app[keys.AUTH]["login"] is not None
    return _fill(
        _SIGNIN_HTML,
        name=_esc(app[keys.CONFIG]["instanceName"]),
        mode="jellyfin" if jellyfin else "password",
        qc="1" if jellyfin and app[keys.CONFIG].get("jellyfinPublicUrl") else "",
    )


class PageStatus(TypedDict):
    emotes: str
    calls: str
    jellyfin: str


class AdminPage(TypedDict):
    settings: dict[str, object]
    kept: dict[str, bool]
    status: PageStatus


_SHOWN = (
    *("instanceName", "reactionSet", "sevenTv", "historySize", "callStun", "relayProbe", "partyCopies"),
    *("roomGraceMin", "copyCacheGb", "copyCacheDays", "jellyfinPublicUrl", "jellyfinServerUrl", "jellyfinAuth"),
    *("emotePollMin", "turnKeyId", "turnUrls", "turnTtlS", "turnForce", "ntfyUrl", "ntfyTopic", "clientIpHeader"),
    "ffmpeg",
)


def admin_page(cfg: Config, cache: EmoteCache, ice_status: str = "", jellyfin_status: str = "") -> AdminPage:
    have: dict[str, object] = {**cfgmod.DEFAULTS, **cfg}
    return {
        "settings": {k: have[k] for k in _SHOWN},
        "kept": {k: bool(have[k]) for k in cfgmod.SECRET_KEYS},
        "status": {"emotes": _emote_status(cache), "calls": ice_status, "jellyfin": jellyfin_status},
    }


def render_admin(cfg: Config, cache: EmoteCache, ice_status: str = "", jellyfin_status: str = "") -> str:
    data = json.dumps(admin_page(cfg, cache, ice_status, jellyfin_status))
    # (in a <script>, only "<" could end it or open a comment, and in JSON it is always inside a string)
    return _fill(_ADMIN_HTML, name=_esc(cfg["instanceName"]), data=data.replace("<", "\\u003c"))
