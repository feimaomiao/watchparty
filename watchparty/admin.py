"""The /admin page and its JSON: who gets in, the settings saved, the two pages (watchparty/pages/) filled in.

Who gets in: Jellyfin's administrators, and nobody else (Jellyfin is asked, so it follows Jellyfin's own
permissions). A browser gets in with the Jellyfin sign-in it already has on this site, or a name and password
typed into the sign-in page; either opens a session (a cookie). A script sends the name and password as HTTP
Basic. The admin password (config adminPassword, kept hashed) counts only where there is no Jellyfin to ask
(config jellyfinAuth off).
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
from collections import deque
from typing import TYPE_CHECKING, Literal, TypedDict

from aiohttp import web

from watchparty import config as cfgmod
from watchparty import identity, keys, wire
from watchparty.call import calls as callsmod
from watchparty.chat.emotepoll import refresh_emotes
from watchparty.room import gifsearch
from watchparty.room.rooms import PAGE_HEADERS

if TYPE_CHECKING:
    from watchparty.chat.emotes import EmoteCache
    from watchparty.config import Config
    from watchparty.identity import AdminLogin, Whoami
    from watchparty.jsonfile import Json

log = logging.getLogger("watchparty")

# A Jellyfin sign-in that was verified is not asked of Jellyfin again while the page keeps using it
# (the browser sends it with every request: Basic auth), so Jellyfin's activity log gets one line a
# visit, not one a request. Unused for ADMIN_LOGIN_IDLE_S, or ADMIN_LOGIN_MAX_S old, it is asked
# again: a changed password or a lost administrator role shows by then.
ADMIN_LOGIN_IDLE_S = 900
ADMIN_LOGIN_MAX_S = 12 * 3600
ADMIN_LOGINS_MAX = 64

# A browser's way in is a session, named by a cookie. POST /admin/session opens one: for the Jellyfin
# sign-in the browser already has on this site (X-Jellyfin-Token: the home page's, a party room's),
# or for a name and password typed into the sign-in page. /admin serves that page, as a 401 with no
# Basic challenge (the browser's own password prompt never shows), to a browser that has neither.
# What is kept here is a hash of the session's id.
# - A token's session lasts ADMIN_SESSION_S from the moment Jellyfin was asked. The open page renews
#   it with the token (web/admin.js renew), so a role taken away in Jellyfin ends it within that time.
# - A typed sign-in can't be renewed without typing again: it lasts as a Basic one does (unused for
#   ADMIN_LOGIN_IDLE_S, or ADMIN_LOGIN_MAX_S old).
# The cookie: HttpOnly, SameSite=Strict (no other site's request carries it; saving also needs the
# JSON content type, see admin_post), Secure on https, gone when the browser closes.
ADMIN_COOKIE = "wp_admin"
ADMIN_SESSION_S = 900
ADMIN_SESSIONS_MAX = 64
ADMIN_SESSION_BODY_MAX = 4096
# Where the browser sees /admin (the cookie's Path): the page says, since a proxy may serve this
# server under a sub-path and strip it. Only ever a path that ends in /admin.
_COOKIE_PATH_RE = re.compile(r"^(?:/[A-Za-z0-9._~-]{1,64}){0,8}/admin$")
NO_STORE = {"Cache-Control": "no-store"}

# Wrong sign-ins, per address (wire.client_ip: behind a public tunnel a stranger's guesses must not
# lock the owner out): the first ADMIN_FREE_TRIES are free, then each one locks that address for
# twice as long (1 s, 2 s, 4 s ... ADMIN_LOCK_MAX_S). A lock turns away the right password too until
# it ends (it can't be told apart: that's the point); a right one afterwards starts the count again,
# and so do ADMIN_FAIL_FORGET_S without a wrong one.
# The backstop, for guesses spread over many addresses: past ADMIN_ALL_FAILS wrong passwords in
# ADMIN_ALL_WINDOW_S from everyone together, the check locks for ADMIN_ALL_LOCK_S for every address
# that hasn't signed in since the server started. One address alone can't reach it (its own lock
# holds it to ~15 tries in the window), and the owner's own address is never held by it.
ADMIN_FREE_TRIES = 5
ADMIN_LOCK_MAX_S = 300
ADMIN_FAIL_FORGET_S = 900
ADMIN_ALL_FAILS = 50
ADMIN_ALL_WINDOW_S = 600
ADMIN_ALL_LOCK_S = 600
ADMIN_ADDRS_MAX = 4096  # addresses remembered (a bound against a flood of them)


class AddressFails(TypedDict):
    n: int
    last: float
    until: float


class AdminFails(TypedDict):
    by: dict[str, AddressFails]
    all: deque[float]
    until: float
    good: set[str]
    flying: dict[str, int]


class AdminLogins(TypedDict):
    key: bytes
    ok: dict[str, list[float]]
    pending: dict[str, asyncio.Future[bool | None]]


class AdminSession(TypedDict):
    kind: Literal["token", "password"]
    born: float
    seen: float


class Auth(TypedDict):
    """app[keys.AUTH]: how /admin is entered now, and the Jellyfin checks a save turns back on."""

    login: AdminLogin | None
    pw: str
    jellyfin: tuple[Whoami, AdminLogin]


def _now() -> float:
    return time.monotonic()  # (tests move it; asyncio's own clock is time.monotonic too)


def new_admin_fails() -> AdminFails:
    """The wrong sign-ins at /admin, and what they lock.

    app[keys.ADMIN_FAILS]: {by: {address: {n, last, until}}, all: [when of each recent wrong one], until: the
    backstop's lock, good: addresses that signed in, flying: {address: sign-ins of its that Jellyfin is being
    asked about right now}}.
    """
    return {"by": {}, "all": deque(), "until": 0.0, "good": set(), "flying": {}}


def new_admin_logins() -> AdminLogins:
    """The Jellyfin sign-ins verified lately, and the checks in flight, by keyed hash.

    app[keys.ADMIN_LOGINS]: {key: this run's secret for the hashes, ok: {keyed hash of a name and password:
    [verified at, last used]}, pending: {hash: the check in flight}}. Never the credentials.
    """
    return {"key": os.urandom(32), "ok": {}, "pending": {}}


def new_admin_sessions() -> dict[str, AdminSession]:
    """app[keys.ADMIN_SESSIONS]: {hash of a session's id: {kind: "token" | "password", born, seen}}."""
    return {}


def _session_key(sid: str) -> str:
    return hashlib.sha256(sid.encode("utf-8", "replace")).hexdigest()


def _session_live(app: web.Application, sid: str) -> bool:
    """Is this cookie's session still good? Using it counts as use; one that has run out is forgotten."""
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
    """A session for a sign-in that was just verified: its id, always a new one.

    The session the browser held (`held`, a renewal) ends: an id is never carried on, so one that someone else
    came to know, or one that had run out, is not kept alive by a renewal.
    """
    sessions, now = app[keys.ADMIN_SESSIONS], _now()
    if held and len(held) <= 128:
        sessions.pop(_session_key(held), None)
    if len(sessions) >= ADMIN_SESSIONS_MAX:  # (only verified sign-ins get here: make room, oldest first)
        for k in sorted(sessions, key=lambda k: sessions[k]["seen"])[: len(sessions) // 2 + 1]:
            del sessions[k]
    sid = secrets.token_urlsafe(32)
    sessions[_session_key(sid)] = {"kind": kind, "born": now, "seen": now}
    return sid


def _login_key(logins: AdminLogins, name: str, word: str) -> str:
    return hmac.new(logins["key"], (name + "\0" + word).encode("utf-8"), hashlib.sha256).hexdigest()


async def _jellyfin_login(app: web.Application, login: AdminLogin, name: str, word: str) -> tuple[bool | None, bool]:
    """Whether a Jellyfin name and password may open /admin, and whether Jellyfin was asked just now.

    A Jellyfin name + password at /admin, asked with `login` (_ways): (verdict, fresh). verdict True / False /
    None (Jellyfin can't be asked); fresh = Jellyfin was asked just now (a verified sign-in still in use
    isn't).
    """
    logins, now = app[keys.ADMIN_LOGINS], _now()
    key = _login_key(logins, name, word)
    hit = logins["ok"].get(key)
    if hit is not None:
        if now - hit[1] <= ADMIN_LOGIN_IDLE_S and now - hit[0] <= ADMIN_LOGIN_MAX_S:
            hit[1] = now
            return True, False
        del logins["ok"][key]
    task = logins["pending"].get(key)
    if task is None:  # (a page load is several requests at once: one question to Jellyfin)
        task = logins["pending"][key] = asyncio.ensure_future(login(name, word))
        task.add_done_callback(lambda _t: logins["pending"].pop(key, None))
    try:
        verdict = await asyncio.shield(task)
    except Exception:
        return None, True
    fresh = key not in logins["ok"]
    if verdict is True and fresh:
        if len(logins["ok"]) >= ADMIN_LOGINS_MAX:
            logins["ok"].clear()
        logins["ok"][key] = [now, now]
    return (verdict if verdict is None else bool(verdict)), fresh


def _ways(app: web.Application) -> tuple[str, AdminLogin | None]:
    """(the shared password, the Jellyfin sign-in check).

    The password counts only where there is no Jellyfin sign-in to ask (login None: config jellyfinAuth off).
    With one, who gets in is who Jellyfin calls an administrator, and nobody else.
    """
    login = app[keys.AUTH]["login"]
    return (app[keys.AUTH]["pw"] if login is None else ""), login


# The admin password is kept as scrypt's hash (config adminPassword "scrypt$<salt>$<hash>"); one typed
# into config.json by hand is plain until the next start hashes it (app.make_app), and counts as it is
# meanwhile. A browser sends HTTP Basic with every request, so a hash worked out is remembered.
_SCRYPT = {"n": 2**14, "r": 8, "p": 1, "dklen": 32}
_pw_seen: dict[str, bool] = {}


def hash_password(word: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(word.encode("utf-8"), salt=salt, **_SCRYPT)
    return "scrypt$%s$%s" % (base64.b64encode(salt).decode("ascii"), base64.b64encode(dk).decode("ascii"))


def password_ok(stored: str, word: str) -> bool:
    """Whether `word` is the password `stored` (a hash, or a plain one typed into config.json)."""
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


async def _admin_state(request: web.Request) -> str:
    app = request.app
    pw, login = _ways(app)
    if not pw and login is None:
        return "disabled"
    # a session first: its holder is not guessing, so a lock on the address (someone else's wrong
    # passwords from behind the same proxy) doesn't turn them away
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


async def _password_state(app: web.Application, ip: str, name: str, word: str) -> str:
    """What a name and password come to: "ok", "unauth", "locked" or "unavailable".

    They come by HTTP Basic or the sign-in page's form. "unavailable": Jellyfin can't be asked, which is not a
    wrong sign-in, and nothing is counted.
    """
    pw, login = _ways(app)
    state, logins, now = app[keys.ADMIN_FAILS], app[keys.ADMIN_LOGINS], _now()
    fails = state["by"].get(ip)
    if fails is not None and now < fails["until"]:
        return "locked"
    if now < state["until"] and ip not in state["good"]:
        return "locked"
    # bytes: compare_digest raises TypeError on a str with non-ASCII characters
    ok = bool(pw) and await asyncio.to_thread(password_ok, pw, word)  # (scrypt: off the event loop)
    key = _login_key(logins, name, word) if login is not None and name and word else ""
    if not ok and login is not None and key:
        # Guesses sent at once are held to the lock as guesses sent in turn are: the lock is looked
        # at before Jellyfin is asked and set after it answers, so an address may have only so many
        # questions with Jellyfin at a time: what is left of its free tries, then one. (A sign-in
        # already being asked about, or in use, is no new question: a page load is several requests.)
        asks = key not in logins["ok"] and key not in logins["pending"]
        if asks:
            if state["flying"].get(ip, 0) >= max(1, ADMIN_FREE_TRIES - (fails["n"] if fails is not None else 0)):
                return "locked"
            # ... and the backstop counts the ones being asked about from every address together
            while state["all"] and now - state["all"][0] > ADMIN_ALL_WINDOW_S:
                state["all"].popleft()
            if ip not in state["good"] and len(state["all"]) + sum(state["flying"].values()) > ADMIN_ALL_FAILS:
                return "locked"
            state["flying"][ip] = state["flying"].get(ip, 0) + 1
        try:
            ok, fresh = await _jellyfin_login(app, login, name, word)
        finally:
            if asks:
                left = state["flying"].get(ip, 1) - 1
                if left > 0:
                    state["flying"][ip] = left
                else:
                    state["flying"].pop(ip, None)
        if ok is None:
            return "unavailable"  # not a wrong sign-in: nothing is counted
        if ok and fresh:
            log.info("admin: Jellyfin administrator %s signed in from %s", wire._clean_field(name, 64), ip)
        fails = state["by"].get(ip)  # (other requests ran meanwhile)
    if ok:
        state["by"].pop(ip, None)
        if len(state["good"]) < ADMIN_ADDRS_MAX:
            state["good"].add(ip)
        return "ok"
    if fails is None or now - fails["last"] > ADMIN_FAIL_FORGET_S:
        fails = AddressFails(n=0, last=now, until=0.0)
    if ip not in state["by"] and len(state["by"]) >= ADMIN_ADDRS_MAX:
        _forget_addrs(state["by"], now)
    state["by"][ip] = fails
    fails["n"] += 1
    fails["last"] = now
    if fails["n"] > ADMIN_FREE_TRIES:
        lock = min(ADMIN_LOCK_MAX_S, 2 ** min(fails["n"] - ADMIN_FREE_TRIES - 1, 9))
        fails["until"] = now + lock
        log.warning("admin: %d wrong sign-ins in a row from %s; locked for %d s", fails["n"], ip, lock)
    recent = state["all"]
    recent.append(now)
    while recent and now - recent[0] > ADMIN_ALL_WINDOW_S:
        recent.popleft()
    if len(recent) > ADMIN_ALL_FAILS and now >= state["until"]:
        state["until"] = now + ADMIN_ALL_LOCK_S
        recent.clear()
        log.warning(
            "admin: more than %d wrong passwords in %d s from %d addresses; locked for %d s "
            "(except addresses that signed in)",
            ADMIN_ALL_FAILS,
            ADMIN_ALL_WINDOW_S,
            len(state["by"]),
            ADMIN_ALL_LOCK_S,
        )
    return "unauth"


def _forget_addrs(by: dict[str, AddressFails], now: float) -> None:
    """Make room: drop addresses that are neither locked nor recent, else the oldest half."""
    stale = [a for a, f in by.items() if f["until"] <= now and now - f["last"] > ADMIN_FAIL_FORGET_S]
    for a in stale:
        del by[a]
    if len(by) >= ADMIN_ADDRS_MAX:
        for a in sorted(by, key=lambda a: by[a]["last"])[: len(by) // 2]:
            del by[a]


def _lock_left(request: web.Request) -> float:
    state, now = request.app[keys.ADMIN_FAILS], _now()
    f = state["by"].get(wire.client_ip(request))
    return max(f["until"] if f is not None else 0.0, state["until"]) - now


def _who(app: web.Application) -> str:
    """Who may sign in, for the refusals."""
    return "the admin password" if app[keys.AUTH]["login"] is None else "a Jellyfin administrator's name and password"


_DISABLED = (
    "Admin disabled: Jellyfin sign-in is off (config jellyfinAuth) and no admin password is set: "
    'set "adminPassword" in config.json and restart.'
)
_NO_JELLYFIN = "Jellyfin can't be reached to check this sign-in. Try again in a moment."


def _refusal(request: web.Request, state: str) -> web.Response:
    """The answer to a sign-in that isn't "ok" or "unauth", as text."""
    if state == "disabled":
        return web.Response(status=503, text=_DISABLED)
    if state == "locked":
        wait = max(1, int(_lock_left(request) + 0.999))
        return web.Response(
            status=429, headers={"Retry-After": str(wait)}, text="Too many wrong sign-ins: try again in %d s." % wait
        )
    return web.Response(status=503, headers={"Retry-After": "5"}, text=_NO_JELLYFIN)


async def _admin_guard(request: web.Request, page: bool = False) -> web.Response | None:
    """Return an error Response if not authorized, else None.

    Nobody signed in is a 401 with no Basic challenge (a browser never shows its own prompt for it): the
    sign-in page for /admin itself (`page`), a line of text for the rest. /admin itself is the sign-in page
    too when a Basic sign-in was turned away for another reason (the address is locked, Jellyfin can't be
    asked), under that refusal's status: a browser still sending an old Basic sign-in must get to the page,
    where the sign-in it has on this site is not held up by a lock on passwords.
    """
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
    """Where the browser sees /admin, as the page said it (a proxy may serve a sub-path)."""
    path = data.get("path") if isinstance(data, dict) else None
    return path if isinstance(path, str) and _COOKIE_PATH_RE.match(path) else "/admin"


def _https(request: web.Request) -> bool:
    """Did the browser reach this over https? Its own word for the page (Origin) or the proxy's."""
    proto = request.headers.get("X-Forwarded-Proto", "").split(",")[-1].strip().lower()
    return request.secure or proto == "https" or request.headers.get("Origin", "").lower().startswith("https://")


async def admin_session_get(request: web.Request) -> web.Response:
    """Whether this browser holds a session.

    The sign-in page asks first: a link from another site arrives without the (SameSite=Strict) cookie, though
    the browser has it.
    """
    live = _session_live(request.app, request.cookies.get(ADMIN_COOKIE, ""))
    return web.json_response({"ok": live}, status=200 if live else 401, headers=NO_STORE)


async def admin_session_post(request: web.Request) -> web.Response:
    """Open a session, or renew a token's.

    For X-Jellyfin-Token when it is a Jellyfin administrator's, else for the body's name and password, counted
    and locked as HTTP Basic sign-ins are. A token that opens nothing is a 403 (someone's who is no
    administrator) or a 401 (nobody's: a sign-in that has ended), and is not counted: a viewer's browser sends
    theirs just by opening /admin, and a token is not something to guess.
    """
    app = request.app
    pw, login = _ways(app)
    if not pw and login is None:
        return web.json_response({"error": _DISABLED}, status=503, headers=NO_STORE)
    if request.content_type != "application/json":  # the same CSRF barrier as admin_post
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
                ended = True  # signed out on the pages a moment ago (a renewal that was under way)
            elif ident.on:
                # whose it is, first: one question (the pages have usually asked it already) tells a
                # sign-in that has ended from someone's who may be no administrator
                who = await ident.whoami(token)
                ok, ended = (None if who is None else False), who == ""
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
    """End this browser's session (signing out on the home page or in a room does).

    The pages send the token they are signing out with it: it opens no session for a while after (a renewal an
    open admin page had under way must not undo the sign-out), whatever is still remembered of it.
    """
    app = request.app
    app[keys.ADMIN_SESSIONS].pop(_session_key(request.cookies.get(ADMIN_COOKIE, "")), None)
    token = request.headers.get("X-Jellyfin-Token", "").strip()
    if identity._TOKEN_RE.match(token):
        key, out, now = hashlib.sha256(token.encode("utf-8")).hexdigest(), app[keys.ADMIN_SIGNED_OUT], _now()
        app[keys.ADMIN_CACHE].pop(key, None)  # (identity.check_admin_token's verdict)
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
    """One line for /admin: where this server reaches Jellyfin (identity.JellyfinFinder's last look)."""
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


# Keys whose change changes who may sign in here, or how this server reaches Jellyfin.
_JELLYFIN_KEYS = ("jellyfinPublicUrl", "jellyfinServerUrl", "jellyfinId", "jellyfinAuth")
_TURN_KEYS = ("turnKeyId", "turnKeyToken", "turnUrls", "turnSecret", "turnTtlS", "jellyfinAuth")


def apply_settings(app: web.Application, before: Config, saver: str = "") -> None:
    """Put a save's settings to work at once.

    What a save changes at once, beyond the config dict everyone reads at call time: who signs in (and how
    /admin is entered), the calls' relay, the copy cache's limits, where Jellyfin is. `saver`: the session
    cookie of whoever saved (theirs survives a new password; nothing else does).
    """
    cfg, hub = app[keys.CONFIG], app[keys.HUB]
    changed = {k for k in cfgmod.DEFAULTS if cfg.get(k) != before.get(k)}
    sessions = app[keys.ADMIN_SESSIONS]
    if "jellyfinAuth" in changed:
        sessions.clear()  # the other way in now: every session came in by the one that's gone
    elif "adminPassword" in changed and not cfg["jellyfinAuth"]:
        mine = sessions.get(_session_key(saver)) if saver and len(saver) <= 128 else None
        sessions.clear()  # a password that someone else may know is no way in any more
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
        # every room keeps the new number from now on (a lower one drops its oldest messages at once)
        for r in hub.rooms.values():
            r.history = deque(r.history, maxlen=cfg["historySize"])
        hub.save_history()
    if changed & set(_TURN_KEYS):
        hub.turn = callsmod.turn_from_config(cfg)
    cache = app[keys.COPY_CACHE]
    if cache is not None and changed & {"copyCacheGb", "copyCacheDays"}:
        cache.cap, cache.max_age = cfg["copyCacheGb"] * 1e9, cfg["copyCacheDays"] * 86400
        cache.evict(0)


async def admin_post(request: web.Request) -> web.Response:
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    app = request.app
    # CSRF posture: aiohttp's request.json() ignores Content-Type, so without this check a
    # cross-site HTML form (which can only send text/plain, application/x-www-form-urlencoded,
    # or multipart/form-data without triggering a CORS preflight) could reach this handler.
    # Requiring application/json forces a preflight, and /admin returns no CORS headers, so
    # the browser blocks the cross-site request before it ever lands here.
    if request.content_type != "application/json":
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "invalid JSON"}, status=400)
    if not isinstance(data, dict):
        return web.json_response({"error": "the settings must be a JSON object"}, status=400)
    # The keys sent go over the current ones; one left out keeps its value (a page that predates a
    # setting, an admin tab left open across a deploy, a secret nobody typed again).
    data.pop("emoteRev", None)  # (the server's own count)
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
    """admin_post, under the save lock: what the current settings become with `data` over them."""
    before = app[keys.CONFIG]
    for k in cfgmod.FILE_ONLY:
        if k in data and data[k] != before.get(k):
            # a program this server runs: set in config.json by whoever runs
            # the server, not from a page every Jellyfin administrator opens (Jellyfin took its own ffmpeg
            # path off its dashboard so)
            return web.json_response({"error": "%s is set in config.json on the server, not here" % k}, status=400)
    if before.get("jellyfinAuth") and data.get("jellyfinAuth", True) is False:
        # trusting every name is for a server with no Jellyfin to ask, set where FILE_ONLY's are (and
        # how /admin is entered when locked out); this page can only turn Jellyfin sign-in back on
        return web.json_response(
            {"error": "jellyfinAuth is turned off in config.json on the server, not here"}, status=400
        )
    cfg, err = cfgmod.validate_config(cfgmod.overlay(before, data))
    if cfg is None:
        return web.json_response({"error": err}, status=400)
    for secret, where in (("ntfyToken", "ntfyUrl"), ("turnSecret", "turnUrls")):
        if cfg[secret] and secret not in data and cfg[where] != before.get(where):
            # a secret kept from before goes only where it went before: whoever moves it types it again
            return web.json_response(
                {"error": "%s must be typed again (or cleared): it was saved for the old address" % secret}, status=400
            )
    # Nothing that would lock everyone out of this page: sign-in off needs a password to come in by,
    # and on, this server must find the Jellyfin it asks.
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
        cfgmod.save_config(app[keys.CONFIG_PATH], cfg)
    except OSError as e:
        # Same posture as refresh_emotes' save, but nothing is applied: a live config the
        # file doesn't hold would silently revert at the next restart.
        log.warning("admin save: cannot write config (%s); nothing applied", e)
        return web.json_response({"error": f"could not save config: {e.strerror or e}"}, status=500)
    # A successful save means the on-disk file is valid again by construction -- clear the
    # rejected-at-startup flag so refresh_emotes resumes persisting emoteRev. Do this before
    # the possible refresh_emotes() call below, or that refresh would still see the stale
    # flag and skip its own (now-safe) save.
    state = app[keys.CONFIG_STATE]
    state["on_disk_ok"] = True
    state["warned_unpersisted"] = False
    before = before.copy()
    app[keys.CONFIG].update(cfg)  # live apply (Hub holds the same dict; both have every setting)
    apply_settings(app, before, saver=request.cookies.get(ADMIN_COOKIE, ""))
    if any(cfg[k] != before.get(k) for k in gifsearch.SETTINGS):
        await app[keys.HUB].gif_search.renew()
    finder = app[keys.JELLYFIN_FINDER]
    if finder is not None and any(cfg[k] != before.get(k) for k in _JELLYFIN_KEYS):
        await finder.look()
    # Editing set IDs should take effect now, not at the next poll.
    if json.dumps(cfg["sevenTv"], sort_keys=True) != json.dumps(before.get("sevenTv"), sort_keys=True):
        await refresh_emotes(app)
    return web.json_response({"ok": True, "secrets": {k: bool(cfg[k]) for k in cfgmod.SECRET_KEYS}})


async def admin_calls_json(request: web.Request) -> web.Response:
    """The admin page's Calls section (fetched by the page every few seconds)."""
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    hub = request.app[keys.HUB]
    return web.json_response(hub.calllog.view(hub.calls.rosters()), headers={"Cache-Control": "no-store"})


async def admin_refresh_emotes(request: web.Request) -> web.Response:
    """Poll 7TV now.

    Live viewers get the new map over the WebSocket if it changed -- this is the manual escape hatch for "I
    just added an emote and don't want to wait for the poll".
    """
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    if request.content_type != "application/json":  # the same CSRF barrier as admin_post
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    changed = await refresh_emotes(request.app)
    cache = request.app[keys.EMOTES]
    return web.json_response(
        {"ok": True, "emoteRev": cache.rev, "changed": changed, "count": len(cache.merged), "error": cache.last_error}
    )


def _num(v: float) -> str:
    """A number for a form field: 40, not 40.0."""
    return str(int(v)) if float(v).is_integer() else str(v)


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
    """One-line health summary for the admin page.

    This is also how we confirm after a deploy that the server can actually reach 7tv.io.
    """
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


def _page(name: str) -> str:
    """One of the two pages, as str.format() takes it: a brace of its own is doubled."""
    with open(os.path.join(os.path.dirname(__file__), "pages", name), encoding="utf-8") as f:
        return f.read()


# Read as the server starts, so a page left out of a deploy stops it there and not at an administrator's visit.
_ADMIN_HTML = _page("admin.html")
_SIGNIN_HTML = _page("signin.html")


def render_signin(app: web.Application) -> str:
    """The sign-in page. Nothing of the settings is on it (the server's name is public: /config.json)."""
    jellyfin = app[keys.AUTH]["login"] is not None
    return _SIGNIN_HTML.format(
        name=_esc(app[keys.CONFIG]["instanceName"]),
        mode="jellyfin" if jellyfin else "password",
        qc="1" if jellyfin and app[keys.CONFIG].get("jellyfinPublicUrl") else "",
        lede="For Jellyfin administrators: sign in with your Jellyfin account."
        if jellyfin
        else "Enter this server's admin password.",
        name_hidden="" if jellyfin else " hidden",
    )


def render_admin(cfg: Config, cache: EmoteCache, ice_status: str = "", jellyfin_status: str = "") -> str:
    return _ADMIN_HTML.format(
        name=_esc(cfg["instanceName"]),
        reactions=_esc(" ".join(cfg["reactionSet"])),
        seven_checked=("checked" if cfg["sevenTv"]["enabled"] else ""),
        seven_setids=_esc("\n".join(cfg["sevenTv"]["setIds"])),
        history=int(cfg["historySize"]),
        status=_esc(_emote_status(cache)),
        call_stun=_esc("\n".join(cfg.get("callStun", []))),
        ice_status=_esc(ice_status),
        probe_checked=("checked" if cfg.get("relayProbe") else ""),
        copies_checked=("checked" if cfg.get("partyCopies") else ""),
        room_grace=int(cfg.get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])),
        jf_public=_esc(cfg.get("jellyfinPublicUrl", "")),
        jf_server=_esc(cfg.get("jellyfinServerUrl", "")),
        jf_server_open=" open" if cfg.get("jellyfinServerUrl") else "",
        jellyfin_status=_esc(jellyfin_status),
        auth_checked="checked disabled" if cfg.get("jellyfinAuth", True) else "",
        pw_kept="1" if cfg.get("adminPassword") else "",
        cache_gb=_esc(_num(cfg.get("copyCacheGb", 40))),
        cache_days=_esc(_num(cfg.get("copyCacheDays", 30))),
        poll_min=int(cfg.get("emotePollMin", 20)),
        klipy_key_kept="1" if cfg.get("klipyKey") else "",
        turn_key_id=_esc(cfg.get("turnKeyId", "")),
        turn_token_kept="1" if cfg.get("turnKeyToken") else "",
        turn_urls=_esc("\n".join(cfg.get("turnUrls", []))),
        turn_secret_kept="1" if cfg.get("turnSecret") else "",
        turn_ttl=int(cfg.get("turnTtlS", 86400)),
        force_checked=("checked" if cfg.get("turnForce") else ""),
        ntfy_url=_esc(cfg.get("ntfyUrl", "")),
        ntfy_topic=_esc(cfg.get("ntfyTopic", "watchparty")),
        ntfy_token_kept="1" if cfg.get("ntfyToken") else "",
        ip_header=_esc(cfg.get("clientIpHeader", "X-Forwarded-For")),
        ffmpeg=_esc(cfg.get("ffmpeg", "ffmpeg")),
    )
