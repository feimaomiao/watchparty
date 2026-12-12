"""The /admin page (server-rendered HTML) and its JSON. Who gets in: Jellyfin's administrators, and
nobody else (Jellyfin is asked, so it follows Jellyfin's own permissions). A browser gets in with
the Jellyfin sign-in it already has on this site, or a name and password typed into the sign-in
page; either opens a session (a cookie). A script sends the name and password as HTTP Basic.
The admin password (config adminPassword, kept hashed) counts only where there is no Jellyfin to ask
(config jellyfinAuth off)."""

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
from aiohttp import web
from watchparty import config as cfgmod
from watchparty import identity
from watchparty import wire

from watchparty.call import calls as callsmod
from watchparty.chat.emotepoll import refresh_emotes
from watchparty.room.rooms import PAGE_HEADERS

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
#   it with the token (_ADMIN_JS renew), so a role taken away in Jellyfin ends it within that time.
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


def _now():
    return time.monotonic()  # (tests move it; asyncio's own clock is time.monotonic too)


def new_admin_fails():
    """app["admin_fails"]: {by: {address: {n, last, until}}, all: [when of each recent wrong one],
    until: the backstop's lock, good: addresses that signed in, flying: {address: sign-ins of its
    that Jellyfin is being asked about right now}}."""
    return {"by": {}, "all": deque(), "until": 0.0, "good": set(), "flying": {}}


def new_admin_logins():
    """app["admin_logins"]: {key: this run's secret for the hashes, ok: {keyed hash of a name and
    password: [verified at, last used]}, pending: {hash: the check in flight}, stale: {hash of a name
    with the shared password that Jellyfin refused: last sent}}. Never the credentials."""
    return {"key": os.urandom(32), "ok": {}, "pending": {}, "stale": {}}


def new_admin_sessions():
    """app["admin_sessions"]: {hash of a session's id: {kind: "token" | "password", born, seen}}."""
    return {}


def _session_key(sid):
    return hashlib.sha256(sid.encode("utf-8", "replace")).hexdigest()


def _session_live(app, sid):
    """Is this cookie's session still good? Using it counts as use; one that has run out is forgotten."""
    if not sid or len(sid) > 128:
        return False
    sessions, now, key = app["admin_sessions"], _now(), _session_key(sid)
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


def _session_open(app, kind, held=""):
    """A session for a sign-in that was just verified: its id, always a new one. The session the
    browser held (`held`, a renewal) ends: an id is never carried on, so one that someone else came
    to know, or one that had run out, is not kept alive by a renewal."""
    sessions, now = app["admin_sessions"], _now()
    if held and len(held) <= 128:
        sessions.pop(_session_key(held), None)
    if len(sessions) >= ADMIN_SESSIONS_MAX:  # (only verified sign-ins get here: make room, oldest first)
        for k in sorted(sessions, key=lambda k: sessions[k]["seen"])[: len(sessions) // 2 + 1]:
            del sessions[k]
    sid = secrets.token_urlsafe(32)
    sessions[_session_key(sid)] = {"kind": kind, "born": now, "seen": now}
    return sid


def _login_key(logins, name, word):
    return hmac.new(logins["key"], (name + "\0" + word).encode("utf-8"), hashlib.sha256).hexdigest()


async def _jellyfin_login(app, name, word):
    """A Jellyfin name + password at /admin: (verdict, fresh). verdict True / False / None (Jellyfin
    can't be asked); fresh = Jellyfin was asked just now (a verified sign-in still in use isn't)."""
    logins, now = app["admin_logins"], _now()
    key = _login_key(logins, name, word)
    hit = logins["ok"].get(key)
    if hit is not None:
        if now - hit[1] <= ADMIN_LOGIN_IDLE_S and now - hit[0] <= ADMIN_LOGIN_MAX_S:
            hit[1] = now
            return True, False
        del logins["ok"][key]
    task = logins["pending"].get(key)
    if task is None:  # (a page load is several requests at once: one question to Jellyfin)
        task = logins["pending"][key] = asyncio.ensure_future(app["auth"]["login"](name, word))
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


def _ways(app):
    """(the shared password, the Jellyfin sign-in check). The password counts only where there is no
    Jellyfin sign-in to ask (login None: config jellyfinAuth off). With one, who gets in is who
    Jellyfin calls an administrator, and nobody else."""
    login = app["auth"]["login"]
    return (app["auth"]["pw"] if login is None else ""), login


# The admin password is kept as scrypt's hash (config adminPassword "scrypt$<salt>$<hash>"); one typed
# into config.json by hand is plain until the next start hashes it (app.make_app), and counts as it is
# meanwhile. A browser sends HTTP Basic with every request, so a hash worked out is remembered.
_SCRYPT = {"n": 2**14, "r": 8, "p": 1, "dklen": 32}
_pw_seen = {}


def hash_password(word):
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(word.encode("utf-8"), salt=salt, **_SCRYPT)
    return "scrypt$%s$%s" % (base64.b64encode(salt).decode("ascii"), base64.b64encode(dk).decode("ascii"))


def password_ok(stored, word):
    """Is `word` the password `stored` (a hash, or a plain one typed into config.json)?"""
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


async def _admin_state(request):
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


async def _password_state(app, ip, name, word):
    """A name and password (HTTP Basic, or the sign-in page's form): "ok", "unauth", "locked", or
    "unavailable" (Jellyfin can't be asked: that is not a wrong sign-in, and nothing is counted)."""
    pw, login = _ways(app)
    state, logins, now = app["admin_fails"], app["admin_logins"], _now()
    fails = state["by"].get(ip)
    if fails is not None and now < fails["until"]:
        return "locked"
    if now < state["until"] and ip not in state["good"]:
        return "locked"
    # bytes: compare_digest raises TypeError on a str with non-ASCII characters
    ok = bool(pw) and password_ok(pw, word)
    key = _login_key(logins, name, word) if login is not None and name and word else ""
    # The shared password, where Jellyfin is asked: no way in any more, yet a browser that used it
    # before keeps sending it (HTTP Basic is replayed with every request until the browser closes,
    # and an open admin page asks every few seconds). That is one stale sign-in, not guesses. Jellyfin
    # is asked about it once per name (it may be that account's own password as well); refused, it is
    # neither asked nor counted again while it keeps coming: each asking would be a failed sign-in on
    # that Jellyfin account, and each count a longer lock on the address.
    old = app["auth"]["pw"]
    stale = login is not None and bool(old) and password_ok(old, word)
    if stale:
        sent = logins["stale"].get(key) if key else now
        if sent is not None and now - sent <= ADMIN_LOGIN_IDLE_S:
            if key:
                logins["stale"][key] = now
            return "unauth"
    if not ok and key:
        # Guesses sent at once are held to the lock as guesses sent in turn are: the lock is looked
        # at before Jellyfin is asked and set after it answers, so an address may have only so many
        # questions with Jellyfin at a time: what is left of its free tries, then one. (A sign-in
        # already being asked about, or in use, is no new question: a page load is several requests.)
        asks = key not in logins["ok"] and key not in logins["pending"]
        if asks:
            if state["flying"].get(ip, 0) >= max(1, ADMIN_FREE_TRIES - (fails["n"] if fails is not None else 0)):
                return "locked"
            state["flying"][ip] = state["flying"].get(ip, 0) + 1
        try:
            ok, fresh = await _jellyfin_login(app, name, word)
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
        if not ok and stale:
            if len(logins["stale"]) >= ADMIN_LOGINS_MAX:
                logins["stale"].clear()
            logins["stale"][key] = now
            return "unauth"
        fails = state["by"].get(ip)  # (other requests ran meanwhile)
    if ok:
        state["by"].pop(ip, None)
        if len(state["good"]) < ADMIN_ADDRS_MAX:
            state["good"].add(ip)
        return "ok"
    if fails is None or now - fails["last"] > ADMIN_FAIL_FORGET_S:
        fails = {"n": 0, "last": now, "until": 0.0}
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


def _forget_addrs(by, now):
    """Make room: drop addresses that are neither locked nor recent, else the oldest half."""
    stale = [a for a, f in by.items() if f["until"] <= now and now - f["last"] > ADMIN_FAIL_FORGET_S]
    for a in stale:
        del by[a]
    if len(by) >= ADMIN_ADDRS_MAX:
        for a in sorted(by, key=lambda a: by[a]["last"])[: len(by) // 2]:
            del by[a]


def _lock_left(request):
    state, now = request.app["admin_fails"], _now()
    f = state["by"].get(wire.client_ip(request))
    return max(f["until"] if f is not None else 0.0, state["until"]) - now


def _who(app):
    """Who may sign in, for the refusals."""
    return "the admin password" if app["auth"]["login"] is None else "a Jellyfin administrator's name and password"


_DISABLED = (
    "Admin disabled: Jellyfin sign-in is off (config jellyfinAuth) and no admin password is set: "
    'set "adminPassword" in config.json and restart.'
)
_NO_JELLYFIN = "Jellyfin can't be reached to check this sign-in. Try again in a moment."


def _refusal(request, state):
    """The answer to a sign-in that isn't "ok" or "unauth", as text."""
    if state == "disabled":
        return web.Response(status=503, text=_DISABLED)
    if state == "locked":
        wait = max(1, int(_lock_left(request) + 0.999))
        return web.Response(
            status=429, headers={"Retry-After": str(wait)}, text="Too many wrong sign-ins: try again in %d s." % wait
        )
    return web.Response(status=503, headers={"Retry-After": "5"}, text=_NO_JELLYFIN)


async def _admin_guard(request, page=False):
    """Return an error Response if not authorized, else None. Nobody signed in is a 401 with no Basic
    challenge (a browser never shows its own prompt for it): the sign-in page for /admin itself
    (`page`), a line of text for the rest. /admin itself is the sign-in page too when a Basic sign-in
    was turned away for another reason (the address is locked, Jellyfin can't be asked), under that
    refusal's status: a browser still sending an old Basic sign-in must get to the page, where the
    sign-in it has on this site is not held up by a lock on passwords."""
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


def _cookie_path(data):
    """Where the browser sees /admin, as the page said it (a proxy may serve a sub-path)."""
    path = data.get("path") if isinstance(data, dict) else None
    return path if isinstance(path, str) and _COOKIE_PATH_RE.match(path) else "/admin"


def _https(request):
    """Did the browser reach this over https? Its own word for the page (Origin) or the proxy's."""
    proto = request.headers.get("X-Forwarded-Proto", "").split(",")[-1].strip().lower()
    return request.secure or proto == "https" or request.headers.get("Origin", "").lower().startswith("https://")


async def admin_session_get(request):
    """Does this browser hold a session? The sign-in page asks first: a link from another site
    arrives without the (SameSite=Strict) cookie, though the browser has it."""
    live = _session_live(request.app, request.cookies.get(ADMIN_COOKIE, ""))
    return web.json_response({"ok": live}, status=200 if live else 401, headers=NO_STORE)


async def admin_session_post(request):
    """Open a session (or renew a token's): for X-Jellyfin-Token when it is a Jellyfin administrator's,
    else for the body's name and password, counted and locked as HTTP Basic sign-ins are. A token
    that opens nothing is a 403 (someone's who is no administrator) or a 401 (nobody's: a sign-in
    that has ended), and is not counted: a viewer's browser sends theirs just by opening /admin, and
    a token is not something to guess."""
    app = request.app
    pw, login = _ways(app)
    if not pw and login is None:
        return web.json_response({"error": _DISABLED}, status=503, headers=NO_STORE)
    if request.content_type != "application/json":  # the same CSRF barrier as admin_post
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    data, bad = await wire.read_json_object(request, ADMIN_SESSION_BODY_MAX)
    if bad:
        return web.json_response({"error": bad[0]}, status=bad[1], headers=NO_STORE)
    ip, token = wire.client_ip(request), request.headers.get("X-Jellyfin-Token", "").strip()
    held = request.cookies.get(ADMIN_COOKIE, "")
    if token:
        ok, ended, who = False, False, ""
        if login is not None and identity._TOKEN_RE.match(token):
            out = app["admin_signed_out"].get(hashlib.sha256(token.encode("utf-8")).hexdigest())
            ident = app["hub"].ident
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
        renewal = bool(held) and len(held) <= 128 and _session_key(held) in app["admin_sessions"]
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


async def admin_session_delete(request):
    """End this browser's session (signing out on the home page or in a room does). The pages send
    the token they are signing out with it: it opens no session for a while after (a renewal an open
    admin page had under way must not undo the sign-out), whatever is still remembered of it."""
    app = request.app
    app["admin_sessions"].pop(_session_key(request.cookies.get(ADMIN_COOKIE, "")), None)
    token = request.headers.get("X-Jellyfin-Token", "").strip()
    if identity._TOKEN_RE.match(token):
        key, out, now = hashlib.sha256(token.encode("utf-8")).hexdigest(), app["admin_signed_out"], _now()
        app["admin_cache"].pop(key, None)  # (identity.check_admin_token's verdict)
        for k in [k for k, t in out.items() if now - t > ADMIN_SESSION_S]:
            del out[k]
        if len(out) >= ADMIN_SESSIONS_MAX * 4:
            out.clear()
        out[key] = now
    data, _bad = await wire.read_json_object(request, ADMIN_SESSION_BODY_MAX)
    resp = web.json_response({"ok": True}, headers=NO_STORE)
    resp.del_cookie(ADMIN_COOKIE, path=_cookie_path(data))
    return resp


async def admin_get(request):
    guard = await _admin_guard(request, page=True)
    if guard is not None:
        return guard
    app = request.app
    return web.Response(
        text=render_admin(
            app["config"],
            app["emotes"],
            ice_status=callsmod.ice_status(app["config"], app["hub"].turn),
            jellyfin_status=jellyfin_status(app),
        ),
        content_type="text/html",
        headers=dict(PAGE_HEADERS, **NO_STORE),
    )


def jellyfin_status(app):
    """One line for /admin: where this server reaches Jellyfin (identity.JellyfinFinder's last look)."""
    off = "" if app["auth"]["login"] is not None else "Jellyfin sign-in is off. "
    finder = app["jellyfin_finder"]
    if finder is None:
        return off + "This server asks Jellyfin at %s." % identity.JELLYFIN_URL
    st = finder.state
    if not st.get("url"):
        return off + "This server can't find Jellyfin: %s. Nothing that asks it works until it can." % st.get(
            "error", ""
        )
    who = "Jellyfin “%s”%s" % (st["name"] or st["id"], " (%s)" % st["version"] if st.get("version") else "")
    if st["how"] == "same":
        return off + "This server reaches %s at the Jellyfin address, as viewers do." % who
    if st["how"] == "set":
        return off + "This server reaches %s at %s, the address set for it below." % (who, st["url"])
    where = "on the Docker host" if "host.docker.internal" in st["url"] else "on this machine"
    found = "This server reaches %s %s, at %s: found by itself, nothing to set." % (who, where, st["url"])
    return off + found + " Viewers still use the Jellyfin address."


# Keys whose change changes who may sign in here, or how this server reaches Jellyfin.
_JELLYFIN_KEYS = ("jellyfinPublicUrl", "jellyfinServerUrl", "jellyfinId", "jellyfinAuth")
_TURN_KEYS = ("turnKeyId", "turnKeyToken", "turnUrls", "turnSecret", "turnTtlS", "jellyfinAuth")


def apply_settings(app, before, saver=""):
    """What a save changes at once, beyond the config dict everyone reads at call time: who signs in
    (and how /admin is entered), the calls' relay, the copy cache's limits, where Jellyfin is.
    `saver`: the session cookie of whoever saved (theirs survives a new password; nothing else does)."""
    cfg, hub = app["config"], app["hub"]
    changed = {k for k in cfgmod.DEFAULTS if cfg.get(k) != before.get(k)}
    sessions = app["admin_sessions"]
    if "jellyfinAuth" in changed:
        sessions.clear()  # the other way in now: every session came in by the one that's gone
    elif "adminPassword" in changed and not cfg["jellyfinAuth"]:
        mine = sessions.get(_session_key(saver)) if saver and len(saver) <= 128 else None
        sessions.clear()  # a password that someone else may know is no way in any more
        if mine is not None:
            sessions[_session_key(saver)] = mine
    if changed & {"jellyfinAuth", "adminPassword"}:
        whoami, login = app["auth"]["jellyfin"]
        on = cfg["jellyfinAuth"]
        app["auth"]["login"] = login if on else None
        app["auth"]["pw"] = cfg["adminPassword"]
        hub.ident.check = whoami if on else None
        hub.ident._cache.clear()
        app["admin_cache"].clear()
        app["admin_logins"]["ok"].clear()
        if "jellyfinAuth" in changed:
            log.warning("admin: Jellyfin sign-in turned %s", "on" if on else "OFF (names are trusted)")
    if changed & set(_TURN_KEYS):
        hub.turn = callsmod.turn_from_config(cfg)
    cache = app["copy_cache"]
    if cache is not None and changed & {"copyCacheGb", "copyCacheDays"}:
        cache.cap, cache.max_age = cfg["copyCacheGb"] * 1e9, cfg["copyCacheDays"] * 86400
        cache.evict(0)


async def admin_post(request):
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
        data["adminPassword"] = hash_password(word)
    async with app["admin_save_lock"]:
        return await _save(request, app, data)


async def _save(request, app, data):
    """admin_post, under the save lock: what the current settings become with `data` over them."""
    before = app["config"]
    for k in cfgmod.FILE_ONLY:
        if k in data and data[k] != before.get(k):
            # a program this server runs, a file or a host it trusts: set in config.json by whoever runs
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
    if err:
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
    probe = app["jellyfin_info"]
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
        cfgmod.save_config(app["config_path"], cfg)
    except OSError as e:
        # Same posture as refresh_emotes' save, but nothing is applied: a live config the
        # file doesn't hold would silently revert at the next restart.
        log.warning("admin save: cannot write config (%s); nothing applied", e)
        return web.json_response({"error": f"could not save config: {e.strerror or e}"}, status=500)
    # A successful save means the on-disk file is valid again by construction -- clear the
    # rejected-at-startup flag so refresh_emotes resumes persisting emoteRev. Do this before
    # the possible refresh_emotes() call below, or that refresh would still see the stale
    # flag and skip its own (now-safe) save.
    state = app["config_state"]
    state["on_disk_ok"] = True
    state["warned_unpersisted"] = False
    before = dict(before)
    app["config"].clear()
    app["config"].update(cfg)  # live apply (Hub holds the same dict)
    apply_settings(app, before, saver=request.cookies.get(ADMIN_COOKIE, ""))
    finder = app["jellyfin_finder"]
    if finder is not None and any(cfg[k] != before.get(k) for k in _JELLYFIN_KEYS):
        await finder.look()
    # Editing set IDs should take effect now, not at the next poll.
    if json.dumps(cfg["sevenTv"], sort_keys=True) != json.dumps(before.get("sevenTv"), sort_keys=True):
        await refresh_emotes(app)
    return web.json_response({"ok": True, "secrets": {k: bool(cfg[k]) for k in cfgmod.SECRET_KEYS}})


async def admin_calls_json(request):
    """The admin page's Calls section (fetched by the page every few seconds)."""
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    hub = request.app["hub"]
    return web.json_response(hub.calllog.view(hub.calls.rosters()), headers={"Cache-Control": "no-store"})


async def admin_refresh_emotes(request):
    """Poll 7TV now. Live viewers get the new map over the WebSocket if it changed --
    this is the manual escape hatch for "I just added an emote and don't want to wait
    for the poll"."""
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    if request.content_type != "application/json":  # the same CSRF barrier as admin_post
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    changed = await refresh_emotes(request.app)
    cache = request.app["emotes"]
    return web.json_response(
        {"ok": True, "emoteRev": cache.rev, "changed": changed, "count": len(cache.merged), "error": cache.last_error}
    )


def _num(v):
    """A number for a form field: 40, not 40.0."""
    return str(int(v)) if float(v).is_integer() else str(v)


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _ago(seconds):
    s = int(max(0, seconds))
    if s < 90:
        return "%ds" % s
    if s < 5400:
        return "%dm" % (s // 60)
    return "%dh" % (s // 3600)


def _emote_status(cache):
    """One-line health summary for the admin page. This is also how we confirm after a
    deploy that the server can actually reach 7tv.io."""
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


# The page is laid out and dressed as Jellyfin's own dashboard (measured on 10.11's: its dark theme's
# colors, the drawer with its group titles, a page per group of settings, a label over each field and
# its description under it, one wide Save), so an administrator coming from Jellyfin's dashboard reads
# it the same way. The CSS and the scripts are format() VALUES (not part of the template), so their
# braces need no doubling.
_ADMIN_CSS = r"""
@font-face{font-family:"Material Icons";font-style:normal;font-weight:400;font-display:block;
 src:url("material-icons.woff2") format("woff2")}
.mi{font-family:"Material Icons";font-weight:400;font-style:normal;font-size:24px;line-height:1;letter-spacing:normal;
 text-transform:none;display:inline-block;white-space:nowrap;direction:ltr;-webkit-font-smoothing:antialiased;
 font-feature-settings:"liga";vertical-align:middle;flex:none;width:1em;overflow:hidden}
:root{--bg:#101010;--paper:#202020;--field:#292929;--accent:#00a4dc;--accent-rgb:0,164,220;
 --text:rgba(255,255,255,.87);--body:rgba(255,255,255,.8);--dim:rgba(255,255,255,.7);--line:rgba(255,255,255,.12);
 --bad:#f2b8b5;--warn:#ffc107;--ok:#81c784;--drawer:240px}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--body);font:14.88px/1.35 "Noto Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
body{margin:0;min-height:100vh}
a{color:var(--accent)}
code{font:.92em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
[hidden]{display:none!important}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
/* the drawer: Jellyfin's, a title over each group */
.drawer{position:fixed;inset:0 auto 0 0;width:var(--drawer);background:var(--paper);overflow-y:auto;z-index:30;
 display:flex;flex-direction:column;padding-bottom:16px}
.brand{display:flex;align-items:center;gap:14px;padding:14px 16px;color:#fff;text-decoration:none;min-height:76px}
.brand .mi{font-size:26px;width:40px;height:40px;line-height:40px;text-align:center;border-radius:8px;
 background:rgba(var(--accent-rgb),.2);color:var(--accent)}
.brand b{display:block;font-size:18.6px;font-weight:500;line-height:1.25;overflow-wrap:anywhere}
.brand small{display:block;font-size:13px;color:var(--dim)}
.sub{font-size:13px;font-weight:500;color:var(--dim);line-height:48px;padding:0 16px}
.nav{display:flex;align-items:center;gap:12px;padding:11px 16px;color:#fff;text-decoration:none;min-height:46px}
.nav:hover{background:rgba(255,255,255,.08)}
.nav[aria-current="page"]{background:rgba(var(--accent-rgb),.2)}
.nav .mi:first-child{margin-right:0}
.nav .ext{font-size:16px;margin-left:auto;color:var(--dim)}
.nav .dot{width:8px;height:8px;border-radius:50%;background:var(--warn);margin-left:auto;display:none}
.nav.changed .dot{display:block}
.drawer .grow{flex:1}
/* the bar over the page: back to the home page (as Jellyfin's back arrow leaves its dashboard) */
.bar{position:sticky;top:0;z-index:20;height:48px;display:flex;align-items:center;gap:4px;padding:0 12px;
 margin-left:var(--drawer);background:var(--bg)}
.bar .sp{flex:1}
.ib{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:50%;border:0;
 background:none;color:#fff;cursor:pointer;text-decoration:none}
.ib:hover{background:rgba(255,255,255,.08)}
#menu{display:none}
#unsaved{font-size:13px;color:var(--warn);padding:0 8px}
main{margin-left:var(--drawer);padding:0 24px 64px 15px}
.page{max-width:54em}
.page.wide{max-width:none}
h1{font-size:26.8px;font-weight:400;line-height:1.2;margin:0 0 20px;color:var(--body)}
h2{font-size:22.3px;font-weight:400;line-height:1.2;margin:1.6em 0 .8em;color:var(--body)}
h3{font-size:16px;font-weight:500;margin:1.4em 0 .5em;color:var(--text)}
.lede{color:var(--dim);margin:-10px 0 22px;max-width:54em}
/* a field: its label over it, what it does under it (Jellyfin's inputContainer / fieldDescription) */
.field{margin-bottom:1.8em}
.field>label{display:block;color:var(--dim);margin-bottom:.25em}
input[type=text],input[type=url],input[type=number],input[type=password],textarea{display:block;width:100%;font:inherit;font-size:110%;
 color:var(--body);background:var(--field);border:2px solid var(--field);border-radius:.2em;padding:.4em .25em;outline:0}
textarea{resize:vertical;line-height:1.4;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:100%}
input:focus,textarea:focus{border-color:var(--accent)}
input[readonly]{background:transparent;border-color:var(--field);color:var(--dim)}
[aria-invalid="true"]{border-color:var(--bad)!important}
.desc{color:var(--dim);margin-top:.25em}
.desc+.desc{margin-top:.6em}
.err{color:var(--bad);margin-top:.35em}
.err:empty{display:none}
/* a checkbox: the box, its label beside it, its description under the label */
.check{margin-bottom:1.8em}
.check label{display:flex;align-items:center;gap:.75em;color:var(--body);cursor:pointer;min-height:1.83em}
.check input{appearance:none;-webkit-appearance:none;flex:none;width:1.83em;height:1.83em;margin:0;cursor:pointer;
 border:.14em solid rgba(255,255,255,.8);border-radius:.14em;background:none;position:relative}
.check input:checked{background:var(--accent);border-color:var(--accent)}
.check input:checked::after{content:"";position:absolute;left:32%;top:10%;width:28%;height:56%;
 border:solid rgba(0,0,0,.87);border-width:0 .18em .18em 0;transform:rotate(45deg)}
.check .desc{margin-left:2.58em}
/* buttons: Jellyfin's Save is as wide as the form */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;font:inherit;font-weight:700;cursor:pointer;
 border:0;border-radius:4px;padding:8px 22px;min-height:42px;background:var(--accent);color:rgba(0,0,0,.87);text-decoration:none}
.btn:hover{filter:brightness(1.1)}
.btn[disabled]{opacity:.5;cursor:default;filter:none}
.btn.block{display:flex;width:100%;margin-top:.5em}
.btn.plain{background:rgba(255,255,255,.12);color:#fff;font-weight:500;min-height:36px;padding:6px 16px}
.btn .mi{font-size:20px}
.note{margin-top:.6em;min-height:1.35em}
/* a secret (a token, a password): never shown back; "Saved" while one is kept, Clear to remove it */
.secret{display:flex;gap:8px;align-items:stretch}
.secret input{flex:1}
.secret .btn.plain{min-height:0}
.kept{color:var(--ok);font-size:13px;margin-left:.5em}
/* the rarely needed, folded away */
details.adv{margin:0 0 1.8em}
details.adv>summary{cursor:pointer;color:var(--dim);margin-bottom:1em}
.note.ok{color:var(--ok)} .note.bad{color:var(--bad)}
#jfCheck:empty{display:none}
/* what something is doing now: Jellyfin's info alert */
.alert{display:flex;gap:12px;align-items:flex-start;padding:10px 16px;border-radius:4px;margin:0 0 1.8em;
 background:rgba(var(--accent-rgb),.12);color:#b8e7fb}
.alert .mi{font-size:22px;color:var(--accent)}
.alert.warn{background:rgba(255,193,7,.12);color:#ffe9a6}
.alert.warn .mi{color:var(--warn)}
.alert a{color:inherit}
.paper{background:var(--paper);border-radius:4px;padding:16px}
.kv{display:grid;grid-template-columns:minmax(7em,11em) minmax(0,1fr);gap:10px 16px;margin:0}
.kv dt{font-weight:700;color:var(--text)} .kv dd{margin:0;overflow-wrap:anywhere}
#preview{font-size:22px;letter-spacing:4px;min-height:1.4em;margin-top:.3em}
/* the calls' tables */
#callsNow table{border-collapse:collapse;width:100%;font-size:13px}
#callsNow th,#callsNow td{border-bottom:1px solid var(--line);padding:8px 10px;text-align:left;white-space:nowrap}
#callsNow tr:last-child td{border-bottom:0}
#callsNow th{color:var(--dim);font-weight:500}
#callsNow .scroll{overflow-x:auto;background:var(--paper);border-radius:4px;margin:6px 0 14px}
#callsNow p{margin:6px 0 14px}
#callsNow .muted{color:var(--dim)} #callsNow .bad{color:var(--bad)} #callsNow .ok{color:var(--ok)} #callsNow .warn{color:var(--warn)}
/* saved: Jellyfin's toast */
#toast{position:fixed;left:16px;bottom:16px;z-index:50;background:#303030;color:#fff;padding:1em 1.5em;border-radius:.15em;
 box-shadow:0 4px 12px rgba(0,0,0,.5);transform:translateY(200%);visibility:hidden;
 transition:transform .3s ease-out,visibility 0s .3s}
#toast.on{transform:none;visibility:visible;transition:transform .3s ease-out}
#scrim{display:none}
@media (max-width:840px){
 .drawer{transform:translateX(-100%);visibility:hidden;transition:transform .2s ease-out,visibility 0s .2s;box-shadow:0 0 24px rgba(0,0,0,.6)}
 body.nav-open .drawer{transform:none;visibility:visible;transition:transform .2s ease-out}
 body.nav-open #scrim{display:block;position:fixed;inset:0;z-index:25;background:rgba(0,0,0,.5)}
 .bar,main{margin-left:0}
 main{padding:0 16px 64px}
 #menu{display:inline-flex}
 .kv{grid-template-columns:1fr;gap:2px 0} .kv dd{margin-bottom:10px}
}
@media (prefers-reduced-motion:reduce){.drawer,#toast{transition:none}}
"""

# The Dashboard page's calls: filled from /admin/calls.json every 10 s. Every name and string from
# the data goes in with textContent (nicknames are user-controlled).
_ADMIN_CALLS = r"""
<h2>Calls</h2>
<div id="callsNow"><span class="muted">Loading…</span></div>
<script>
(function(){
 var box=document.getElementById('callsNow');
 function el(tag,text,cls){var e=document.createElement(tag);if(text!=null)e.textContent=String(text);if(cls)e.className=cls;return e;}
 function table(head,rows){var w=el('div',null,'scroll'),t=el('table'),tr=el('tr');
   head.forEach(function(h){var th=el('th',h);th.scope='col';tr.appendChild(th);});t.appendChild(tr);
   rows.forEach(function(r){var row=el('tr');r.forEach(function(c){var td=el('td');
     if(c&&typeof c==='object'&&c.t!==undefined){td.textContent=c.t;td.className=c.c||'';}else td.textContent=c==null?'—':String(c);
     row.appendChild(td);});t.appendChild(row);});w.appendChild(t);return w;}
 function ago(t,now){var s=Math.max(0,Math.round(now-t));return s<90?s+' s ago':s<5400?Math.round(s/60)+' min ago':Math.round(s/3600)+' h ago';}
 function dur(s){s=Math.round(s);return s<60?s+' s':s<3600?Math.floor(s/60)+' min':Math.floor(s/3600)+' h '+Math.round(s%3600/60)+' min';}
 function when(t){return new Date(t*1000).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});}
 function ms(v,warn,bad){return v==null?null:{t:v+' ms',c:v>=bad?'bad':v>=warn?'warn':''};}
 // the relay probe (relayprobe.py): this viewer's round trip through the server, typical / worst 1%, and the longest silence
 function relay(r){if(r.relayP50==null)return null;var g=r.relayGapMs||0;
   return {t:r.relayP50+' / '+r.relayP99+' ms'+(g>=300?' · gap '+g+' ms':''),c:g>=1000||r.relayP99>=400?'bad':g>=300||r.relayP99>=150?'warn':''};}
 function skew(v){if(v==null)return null;var a=Math.abs(v);return {t:a<20?'in sync':'voice '+a+' ms '+(v>0?'ahead':'behind'),c:a>=400?'bad':a>=150?'warn':''};}
 function people(p){return Object.keys(p).map(function(u){var q=p[u],x=u+(q.cam?' (camera)':'');
   if(q.reconnects)x+=' · '+q.reconnects+(q.reconnects===1?' reconnect':' reconnects');
   if(q.drops)x+=' · '+q.drops+(q.drops===1?' drop':' drops'); return x;}).join(', ');}
 function render(j){
   box.textContent='';
   if(j.writeFailing)box.appendChild(el('p','telemetry.jsonl is not writable: history will not survive a restart.','bad'));
   box.appendChild(el('h3','Now'));
   if(!j.live.length)box.appendChild(el('p','No call right now.','muted'));
   j.live.forEach(function(s){
     box.appendChild(el('p','Call running '+dur(s.durationS)+' · peak '+s.peak+' · joins '+s.joins+' · reconnects '+s.reconnects+' · drops '+s.drops+(s.afterRestart?' · started right after a server restart':''),''));
     box.appendChild(table(['Person','Camera','Mic','State'],s.roster.map(function(m){
       return [m.nick?m.nick+' ('+m.user+')':m.user,m.cam?'on':'off',m.mic?'on':{t:'muted',c:'warn'},m.grace?{t:'reconnecting',c:'warn'}:{t:'connected',c:'ok'}];})));
     if(s.pairs.length)box.appendChild(table(['From → to','Call RTT','Chat RTT','Relay probe','In','Out','Loss','Jitter','Lip sync','Receiving','Sending','Path','Layout','Voice iso','Updated'],
       s.pairs.map(function(r){return [r.user+' → '+r.peer,ms(r.rttMs,150,400),ms(r.chatRttMs,150,400),relay(r),
         r.inKbps!=null?r.inKbps+' kbps':null,r.outKbps!=null?r.outKbps+' kbps':null,
         r.lossPct!=null?{t:r.lossPct+'%',c:r.lossPct>=5?'bad':r.lossPct>=1?'warn':''}:null,
         r.jitterMs!=null?r.jitterMs+' ms':null,skew(r.avSkewMs),r.inH?r.inH+'p'+(r.inFps?' @'+Math.round(r.inFps):''):'—',
         r.outH?r.outH+'p'+(r.outFps?' @'+Math.round(r.outFps):''):'—',
         r.cand?(r.cand==='relay'||r.candRemote==='relay'?{t:'relayed',c:'warn'}:{t:'direct ('+r.cand+'/'+(r.candRemote||'?')+')',c:''}):null,
         (r.chat||'?')+' chat · '+(r.video||'?')+' video',r.voiceIso||'off',ago(r.t,j.now)];})));
     else box.appendChild(el('p','No connection stats yet (the first report comes 30 s into the call).','muted'));
   });
   box.appendChild(el('h3','Recent calls'));
   if(!j.recent.length)box.appendChild(el('p','None yet.','muted'));
   else box.appendChild(table(['Started','Length','People','Peak','Joins','Reconnects','Drops','Note'],j.recent.map(function(s){
     return [when(s.start),dur(s.durationS),people(s.people),s.peak,s.joins,s.reconnects,s.drops?{t:s.drops,c:'warn'}:0,
       s.cut?{t:'cut by a server restart',c:'warn'}:s.afterRestart?'started just after a restart (may continue an earlier call)':''];})));
   box.appendChild(el('h3','Layouts in use'));
   var lu=Object.keys(j.layoutUsage);
   box.appendChild(lu.length?table(['Chat · video','People'],lu.map(function(k){return [k,j.layoutUsage[k]];})):el('p','No reports yet.','muted'));
   box.appendChild(el('h3','Events'));
   box.appendChild(j.events.length?table(['When','Person','Event','How','Error'],j.events.map(function(e){
     return [ago(e.t,j.now),e.user,/fail|error/.test(e.ev)?{t:e.ev,c:'bad'}:e.ev==='join-fallback'?{t:e.ev,c:'warn'}:e.ev,e.method,e.detail||e.err];})):el('p','None.','muted'));
 }
 function load(){__wpAdminFetch(location.pathname.replace(/\/$/,'')+'/calls.json',{cache:'no-store'})
   .then(function(r){if(r.status===401)throw new Error('your sign-in here ended: reload the page');
     if(!r.ok)throw new Error(r.status);return r.json();}).then(render)
   .catch(function(e){box.textContent='';box.appendChild(el('p','Could not load call data ('+e.message+').','bad'));});}
 load(); setInterval(load,10000);
})();
</script>
"""

# The pages (one shown at a time, by the address's #page), the form's Save (every page's fields in one
# POST: an edit left on another page is saved too, and the drawer marks the pages with unsaved edits),
# and what the server refuses shown under the field it names.
_ADMIN_JS = r"""
(function(){
 var $=function(id){return document.getElementById(id)};
 var PAGES=['dashboard','general','jellyfin','rooms','chat','calls','notify','advanced'],
   TITLES={dashboard:'Dashboard',general:'General',jellyfin:'Jellyfin',rooms:'Party rooms',chat:'Chat',calls:'Calls',notify:'Notifications',advanced:'Advanced'};
 var lines=function(id){return $(id).value.split('\n').map(function(s){return s.trim();}).filter(Boolean);};
 var num=function(id){var v=$(id).value.trim();return v===''?null:Number(v);};
 var text=function(id){return function(){return $(id).value.trim();};};
 // each setting: the key the server knows it by, the page it is on, the field an error about it goes under
 var FIELDS={
   instanceName:{page:'general',el:'instanceName',label:'Server name',get:function(){return $('instanceName').value;}},
   reactionSet:{page:'chat',el:'reactionSet',label:'Reactions',get:function(){return $('reactionSet').value.trim().split(/\s+/).filter(Boolean);}},
   sevenTv:{page:'chat',el:'sevenSetIds',label:'Emote sets',get:function(){return {enabled:$('sevenEnabled').checked,setIds:lines('sevenSetIds')};}},
   historySize:{page:'chat',el:'historySize',label:'Messages kept per room',get:function(){return parseInt($('historySize').value,10);}},
   callStun:{page:'calls',el:'callStun',label:'STUN servers',get:function(){return lines('callStun');}},
   relayProbe:{page:'calls',el:'relayProbe',label:'The relay probe',get:function(){return $('relayProbe').checked;}},
   netSampler:{page:'advanced',el:'netSampler',label:'Wire numbers',get:function(){return $('netSampler').checked;}},
   partyCopies:{page:'rooms',el:'partyCopies',label:'Party copies',get:function(){return $('partyCopies').checked;}},
   roomGraceMin:{page:'rooms',el:'roomGraceMin',label:'Keep an empty room for',get:function(){return parseInt($('roomGraceMin').value,10);}},
   copyCacheGb:{page:'rooms',el:'copyCacheGb',label:'Copy cache',get:function(){return num('copyCacheGb');}},
   copyCacheDays:{page:'rooms',el:'copyCacheDays',label:'Delete a cached copy unread for',get:function(){return num('copyCacheDays');}},
   jellyfinPublicUrl:{page:'jellyfin',el:'jellyfinPublicUrl',label:'Jellyfin address',get:text('jellyfinPublicUrl')},
   jellyfinServerUrl:{page:'jellyfin',el:'jellyfinServerUrl',label:'Address this server uses',get:text('jellyfinServerUrl')},
   jellyfinAuth:{page:'jellyfin',el:'jellyfinAuth',label:'Sign in with Jellyfin',get:function(){return $('jellyfinAuth').checked;}},
   adminPassword:{page:'jellyfin',el:'adminPassword',label:'Admin password',secret:true},
   emotePollMin:{page:'chat',el:'emotePollMin',label:'Check 7TV every',get:function(){return parseInt($('emotePollMin').value,10);}},
   turnKeyId:{page:'calls',el:'turnKeyId',label:'Cloudflare TURN key ID',get:text('turnKeyId')},
   turnKeyToken:{page:'calls',el:'turnKeyToken',label:'Cloudflare TURN API token',secret:true},
   turnUrls:{page:'calls',el:'turnUrls',label:'Your own TURN server',get:function(){return lines('turnUrls');}},
   turnSecret:{page:'calls',el:'turnSecret',label:'Its shared secret',secret:true},
   turnTtlS:{page:'calls',el:'turnTtlS',label:'A credential lasts',get:function(){return parseInt($('turnTtlS').value,10);}},
   turnForce:{page:'calls',el:'turnForce',label:'Always use the relay',get:function(){return $('turnForce').checked;}},
   ntfyUrl:{page:'notify',el:'ntfyUrl',label:'ntfy server',get:text('ntfyUrl')},
   ntfyTopic:{page:'notify',el:'ntfyTopic',label:'Topic',get:text('ntfyTopic')},
   ntfyToken:{page:'notify',el:'ntfyToken',label:'Access token',secret:true},
   clientIpHeader:{page:'advanced',el:'clientIpHeader',label:'Viewer address header',get:text('clientIpHeader')}
 };
 // A secret is never shown back: its field is empty, "Saved" beside it while one is kept. It is sent
 // only when typed (a new one) or cleared (""); left alone, the server keeps what it has.
 var cleared={};
 function secretVal(k){var v=$(FIELDS[k].el).value;return v?v:cleared[k]?'':undefined;}
 function drawSecrets(){
   Object.keys(FIELDS).forEach(function(k){if(!FIELDS[k].secret)return;
     var f=$(FIELDS[k].el),kept=f.getAttribute('data-kept')==='1'&&!cleared[k];
     f.placeholder=kept?'Saved. Type a new one to replace it':cleared[k]?'Cleared when you save':'Not set';
     var b=document.querySelector('.clr[data-for="'+k+'"]'); if(b)b.hidden=!kept;});
 }
 [].forEach.call(document.querySelectorAll('.clr'),function(b){b.addEventListener('click',function(){
   var k=b.getAttribute('data-for');cleared[k]=true;$(FIELDS[k].el).value='';drawSecrets();mark();});});
 drawSecrets();
 function payload(){
   var out={};
   Object.keys(FIELDS).forEach(function(k){out[k]=FIELDS[k].secret?secretVal(k):FIELDS[k].get();});
   return out;
 }
 // ---- pages ----
 // the drawer over a narrow page: shut with focus inside it (a link was picked), focus goes to its button
 function nav(open){
   var had=!open&&document.body.classList.contains('nav-open')&&$('drawer').contains(document.activeElement);
   document.body.classList.toggle('nav-open',!!open); $('menu').setAttribute('aria-expanded',open?'true':'false');
   if(had)$('menu').focus();
 }
 var shown=null;
 function show(){
   var want=location.hash.slice(1); if(PAGES.indexOf(want)<0)want='dashboard';
   if(want===shown)return; shown=want;
   PAGES.forEach(function(p){
     $('page-'+p).hidden=p!==want;
     var a=$('nav-'+p); if(p===want)a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current');
   });
   document.title=TITLES[want]+' · '+document.body.getAttribute('data-name')+' server';
   nav(false);
   window.scrollTo(0,0);
 }
 window.addEventListener('hashchange',show); show();
 $('menu').addEventListener('click',function(){nav(!document.body.classList.contains('nav-open'));});
 $('scrim').addEventListener('click',function(){nav(false);});
 document.addEventListener('keydown',function(e){
   if(e.key==='Escape'&&document.body.classList.contains('nav-open')){nav(false);$('menu').focus();}
 });
 // ---- what is saved, and what isn't yet ----
 var saved=payload();
 function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
 function changedPages(){
   var now=payload(),out={};
   Object.keys(FIELDS).forEach(function(k){if(!same(now[k],saved[k]))out[FIELDS[k].page]=true;});
   return out;
 }
 function mark(){
   var ch=changedPages(),any=Object.keys(ch).length>0;
   PAGES.forEach(function(p){$('nav-'+p).classList.toggle('changed',!!ch[p]);});
   $('unsaved').hidden=!any;
   return any;
 }
 $('adminForm').addEventListener('input',mark);
 $('adminForm').addEventListener('change',mark);
 window.addEventListener('beforeunload',function(e){if(mark()){e.preventDefault();e.returnValue='';}});
 // the dashboard's summary, from what is saved
 function summary(){
   $('sumName').textContent=saved.instanceName;
   var r=$('sumRooms'); r.textContent='';
   if(saved.jellyfinPublicUrl)r.textContent='On, with Jellyfin at '+saved.jellyfinPublicUrl;
   else{r.appendChild(document.createTextNode('Off: no Jellyfin address is set. '));
     var a=document.createElement('a');a.href='#jellyfin';a.textContent='Set it under Jellyfin';r.appendChild(a);}
   $('sumCopies').textContent=saved.partyCopies?'Allowed in party rooms':'Not allowed: everything streams';
   $('roomsOff').hidden=!!saved.jellyfinPublicUrl;
   document.body.setAttribute('data-name',saved.instanceName);
   $('brandName').textContent=saved.instanceName;
 }
 summary();
 // the two lines the server writes (the emotes it has, how callers connect), again after a save
 function refreshStatus(){
   return __wpAdminFetch(location.pathname,{cache:'no-store'}).then(function(r){return r.ok?r.text():'';}).then(function(html){
     if(!html)return; var doc=new DOMParser().parseFromString(html,'text/html');
     ['emoteStatus','iceStatus','sumEmotes','sumCalls','jfStatus','sumJellyfin'].forEach(function(id){var n=doc.getElementById(id);if(n)$(id).textContent=n.textContent;});
   }).catch(function(){});
 }
 // ---- save ----
 var toastT=null;
 function toast(text){var t=$('toast');t.textContent=text;t.classList.add('on');clearTimeout(toastT);toastT=setTimeout(function(){t.classList.remove('on');},3300);}
 function clearErrors(){
   Object.keys(FIELDS).forEach(function(k){var f=$(FIELDS[k].el),e=$(FIELDS[k].el+'Err');
     f.removeAttribute('aria-invalid'); if(e)e.textContent='';});
   [].forEach.call(document.querySelectorAll('.saveNote'),function(n){n.textContent='';n.className='note saveNote';});
 }
 // the server names the setting first ("historySize must be ..."): said under that field, in its own words
 function showError(msg){
   var key=String(msg).split(/[ .]/)[0],f=FIELDS[key];
   if(!f){[].forEach.call(document.querySelectorAll('.saveNote'),function(n){n.textContent="Couldn't save: "+msg;n.className='note saveNote bad';});return;}
   var text=f.label+String(msg).slice(String(msg).indexOf(' '));
   if(location.hash.slice(1)!==f.page){location.hash='#'+f.page;show();}
   var field=$(f.el),e=$(f.el+'Err');
   field.setAttribute('aria-invalid','true'); if(e)e.textContent=text;
   [].forEach.call(document.querySelectorAll('.saveNote'),function(n){n.textContent="Not saved: "+text;n.className='note saveNote bad';});
   field.focus();
 }
 // the sign-in ended and could not be renewed (a typed one, or no administrator any more): what is
 // typed here stays, and signing in again in another tab makes Save work in this one
 function signedOut(){
   [].forEach.call(document.querySelectorAll('.saveNote'),function(n){
     n.textContent='Not saved: your sign-in here ended. '; n.className='note saveNote bad';
     var a=document.createElement('a'); a.href=location.pathname; a.target='_blank'; a.rel='noopener'; a.textContent='Sign in again';
     n.appendChild(a); n.appendChild(document.createTextNode(' (a new tab), then press Save here.'));
   });
 }
 // The Jellyfin address, asked from this browser as viewers' browsers will ask it: its server Id goes
 // with the save, so the server can tell the same Jellyfin when it has to find its own way to it.
 function jellyfinFromHere(url){
   var c=$('jfCheck'); c.className='note'; c.textContent='';
   if(!url)return Promise.resolve('');
   c.textContent='Asking Jellyfin at '+url+' from this browser…';
   var ctrl=window.AbortController?new AbortController():null,t=setTimeout(function(){if(ctrl)ctrl.abort();},8000);
   return fetch(url.replace(/\/+$/,'')+'/System/Info/Public',{cache:'no-store',signal:ctrl?ctrl.signal:undefined})
     .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json();})
     .then(function(j){clearTimeout(t);
       if(!j||typeof j.Id!=='string')throw new Error('not a Jellyfin');
       c.className='note ok'; c.textContent='This browser reaches Jellyfin “'+(j.ServerName||j.Id)+'” there.';
       return j.Id.toLowerCase().replace(/-/g,'');},
       function(e){clearTimeout(t);
       c.className='note bad'; c.textContent="This browser can't reach Jellyfin there ("+(e&&e.name==='AbortError'?'no answer':(e&&e.message)||'blocked')+"): viewers' browsers need to.";
       return null;});  // (the Id saved stays: an address no browser checked can't take it away)
 }
 function save(){
   var btns=document.querySelectorAll('.save'),body=payload();
   clearErrors();
   [].forEach.call(btns,function(b){b.disabled=true;});
   var ask=body.jellyfinPublicUrl!==saved.jellyfinPublicUrl?jellyfinFromHere(body.jellyfinPublicUrl):Promise.resolve(null);
   ask.then(function(id){
     if(id!==null)body.jellyfinId=id;  // (null: the address didn't change, or this browser can't say: its Id stays)
     return __wpAdminFetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   })
     .then(function(r){if(r.status===401)return {out:true};
       return r.json().then(function(j){return {ok:r.ok,j:j}},function(){return {ok:false,j:{error:'the server answered '+r.status}}})})
     .then(function(res){
       if(res.out){signedOut();return;}
       if(!res.ok){showError(res.j.error||'failed');return;}
       var kept=res.j.secrets||{};
       Object.keys(FIELDS).forEach(function(k){if(!FIELDS[k].secret)return;
         $(FIELDS[k].el).value=''; $(FIELDS[k].el).setAttribute('data-kept',kept[k]?'1':''); delete body[k];});
       cleared={}; drawSecrets(); delete body.jellyfinId;
       saved=body; mark(); summary(); toast('Settings saved.'); refreshStatus();
     },function(){showError('the server could not be reached');})
     .then(function(){[].forEach.call(btns,function(b){b.disabled=false;});});
 }
 $('adminForm').addEventListener('submit',function(e){e.preventDefault();save();});
 // a field's error goes once it is edited
 Object.keys(FIELDS).forEach(function(k){var f=$(FIELDS[k].el);
   f.addEventListener('input',function(){f.removeAttribute('aria-invalid');var e=$(FIELDS[k].el+'Err');if(e)e.textContent='';});});
 // ---- chat: the reactions as they will look; 7TV, asked again now ----
 function renderPreview(){
   var p=$('preview');p.textContent='';
   FIELDS.reactionSet.get().forEach(function(e){p.appendChild(document.createTextNode(e+' '));});
 }
 $('reactionSet').addEventListener('input',renderPreview); renderPreview();
 $('refreshEmotes').addEventListener('click',function(){
   var b=this,m=$('refreshMsg'); b.disabled=true; m.textContent='Asking 7TV…'; m.className='note';
   __wpAdminFetch(location.pathname.replace(/\/$/,'')+'/refresh-emotes',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(function(r){return r.json();}).then(function(j){
     m.textContent=j.ok?(j.changed?('Updated to rev '+j.emoteRev+': '+j.count+' emotes. Viewers already have them.'):(j.count+' emotes, unchanged.')):'Refresh failed.';
     m.className='note '+(j.ok?'ok':'bad'); refreshStatus();
   }).catch(function(){m.textContent='Refresh failed.';m.className='note bad';}).then(function(){b.disabled=false;});
 });
})();
"""

_ICON_LINK = '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 100 100%27%3E%3Ctext y=%27.9em%27 font-size=%2790%27%3E%F0%9F%8D%BF%3C/text%3E%3C/svg%3E">'

# The admin page's own requests. A session that has run out answers 401: with the Jellyfin sign-in
# this browser has on this site (the home page's: wp_room_auth) a new one is opened and the request
# is sent again, unseen. The same sign-in renews the session while the page is open (a token's
# session is short on purpose: ADMIN_SESSION_S).
_ADMIN_NET = r"""
(function(){
 var path=location.pathname.replace(/\/$/,''),going=null,refused='';
 // the sign-in page's marks: it got in, and the page (#calls) the address named when it did
 try{
   var at=sessionStorage.getItem('wp_admin_at');
   sessionStorage.removeItem('wp_admin_at'); sessionStorage.removeItem('wp_admin_in');
   if(at&&/^#[a-z]+$/.test(at)&&!location.hash)history.replaceState(null,'',at);
 }catch(e){}
 function token(){try{return (JSON.parse(localStorage.getItem('wp_room_auth')||'null')||{}).token||'';}catch(e){return '';}}
 function renew(){
   var t=token(); if(!t||t===refused)return Promise.resolve(false);  // (no administrator's: not asked again)
   if(!going)going=fetch(path+'/session',{method:'POST',cache:'no-store',
       headers:{'Content-Type':'application/json','X-Jellyfin-Token':t},body:JSON.stringify({path:path})})
     .then(function(r){if(r.status===403||r.status===401)refused=t;return r.ok;},function(){return false;})
     .then(function(ok){going=null;return ok;});
   return going;
 }
 window.__wpAdminFetch=function(url,opts){
   return fetch(url,opts).then(function(r){
     if(r.status!==401)return r;
     return renew().then(function(ok){return ok?fetch(url,opts):r;});
   });
 };
 setInterval(renew,300000);
})();
"""

# The sign-in page: what /admin answers a browser that isn't signed in. In order: a session the
# browser already holds (a link on another site arrives without its cookie); the Jellyfin sign-in it
# has on this site, so an administrator signed in on the home page is in at once; then the form, laid
# out as Jellyfin's own sign-in is: User, Password, Sign in, and under it Use Quick Connect. That one
# is the home page's sign-in (room.js signIn: the code, the wait, the browser's own token), which
# brings the tab back here once it is done (the wp_admin_qc mark; room.js backToAdmin). It is offered
# where party rooms have their Jellyfin address, and not to a browser already signed in as someone
# who is no administrator (the home page would not ask again).
_SIGNIN_CSS = r"""
main.signin{max-width:24em;margin:0 auto;padding:9vh 16px 48px}
.signin .brand{padding:0;margin-bottom:30px}
.signin h1{margin-bottom:10px}
.signin .lede{margin:0 0 22px}
.signin input[type=password]{display:block;width:100%;font:inherit;font-size:110%;color:var(--body);
 background:var(--field);border:2px solid var(--field);border-radius:.2em;padding:.4em .25em;outline:0}
.signin .note{margin:0 0 1.2em}
.signin .note:empty{display:none}
.signin #qc{margin-top:12px}
.signin .foot{margin-top:30px}
"""

_SIGNIN_JS = r"""
(function(){
 var $=function(id){return document.getElementById(id)};
 var JELLYFIN=document.body.getAttribute('data-mode')==='jellyfin';
 var path=location.pathname.replace(/\/$/,''),S=path+'/session',form=$('signin');
 function say(text,bad){var n=$('note');n.textContent=text||'';n.className='note'+(bad?' bad':'');}
 var QC=JELLYFIN&&document.body.getAttribute('data-qc')==='1';
 function ask(text,bad,signedIn){
   say(text,bad); $('lede').hidden=false; form.hidden=false; $('qc').hidden=!QC||!!signedIn;
   $(JELLYFIN?'name':'password').focus();
 }
 $('qc').addEventListener('click',function(){
   try{sessionStorage.setItem('wp_admin_qc',JSON.stringify({t:Date.now(),at:location.hash}));}catch(e){}
   location.href=path.replace(/\/admin$/,'')+'/';
 });
 function post(headers,body){
   headers['Content-Type']='application/json'; body.path=path;
   return fetch(S,{method:'POST',cache:'no-store',headers:headers,body:JSON.stringify(body)});
 }
 // In: this address again, now with the session. A navigation of this page's own, so the cookie goes
 // with it even when the way here was a link on another site; and without the #page, which is kept
 // aside for the admin page to put back (to the same address WITH one, a browser only scrolls: it
 // loads nothing). Back on this page straight after, the browser did not keep the session: say so,
 // instead of going round.
 function enter(){
   try{
     sessionStorage.setItem('wp_admin_in',String(Date.now()));
     if(location.hash)sessionStorage.setItem('wp_admin_at',location.hash);
   }catch(e){}
   location.replace(location.pathname+location.search);
 }
 var last=0; try{last=+sessionStorage.getItem('wp_admin_in')||0;sessionStorage.removeItem('wp_admin_in');}catch(e){}
 form.addEventListener('submit',function(e){
   e.preventDefault();
   var b=$('go'),name=JELLYFIN?$('name').value.trim():'',word=$('password').value;
   if(JELLYFIN&&!name){say('Enter your Jellyfin user name.',true);$('name').focus();return;}
   if(!word){say('Enter your password.',true);$('password').focus();return;}
   b.disabled=true; say('Signing in…');
   post({},{name:name,password:word}).then(function(r){
     if(r.ok)return enter();
     b.disabled=false;
     if(r.status===429)return say('Too many wrong sign-ins: try again in '+(r.headers.get('Retry-After')||'a few')+' s.',true);
     if(r.status===503)return say("Jellyfin can't be reached to check this sign-in. Try again in a moment.",true);
     say(JELLYFIN?"That isn't a Jellyfin administrator's name and password.":'Wrong password.',true);
     $('password').select();
   },function(){b.disabled=false;say("The server can't be reached.",true);});
 });
 if(Date.now()-last<15000){ask("Signed in, but this browser didn't keep it. Are cookies blocked for this site?",true);return;}
 var token=''; try{token=(JSON.parse(localStorage.getItem('wp_room_auth')||'null')||{}).token||'';}catch(e){}
 say('Signing in…');
 fetch(S,{cache:'no-store'}).then(function(r){return r.ok;},function(){return false;}).then(function(live){
   if(live)return enter();
   if(!token||!JELLYFIN)return ask('');
   return post({'X-Jellyfin-Token':token},{}).then(function(r){
     if(r.ok)return enter();
     if(r.status===403)return ask("The Jellyfin account signed in on this site isn't an administrator. Sign in as one:",false,true);
     if(r.status===503)return ask("Jellyfin can't be reached to check your sign-in. Try again in a moment.",true,true);
     // (401: that sign-in has ended. Forgotten here as the home page would, so Quick Connect asks afresh)
     if(r.status===401){try{localStorage.removeItem('wp_room_auth');}catch(e){}}
     ask('');
   },function(){ask('');});
 });
})();
"""

_SIGNIN_HTML = (
    """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · {name} server</title>"""
    + _ICON_LINK
    + """
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>{css}{signin_css}</style></head><body data-mode="{mode}" data-qc="{qc}">
<main class="signin">
 <a class="brand" href="./"><span class="mi" aria-hidden="true">theaters</span><span><b>{name}</b><small>Watch Party server</small></span></a>
 <h1>Server settings</h1>
 <p class="lede" id="lede" hidden>{lede}</p>
 <p class="note" id="note" role="status"></p>
 <form id="signin" novalidate hidden>
  <div class="field"{name_hidden}><label for="name">User</label><input id="name" type="text" autocomplete="username" autocapitalize="none" spellcheck="false"></div>
  <div class="field"><label for="password">Password</label><input id="password" type="password" autocomplete="current-password"></div>
  <button class="btn block" id="go" type="submit">Sign in</button>
 </form>
 <button class="btn block plain" id="qc" type="button" hidden>Use Quick Connect</button>
 <noscript><p class="note bad">This page needs JavaScript to sign you in.</p></noscript>
 <p class="foot"><a href="./">Back to the home page</a></p>
</main>
<script>{js}</script></body></html>"""
)


def render_signin(app):
    """The sign-in page. Nothing of the settings is on it (the server's name is public: /config.json)."""
    jellyfin = app["auth"]["login"] is not None
    return _SIGNIN_HTML.format(
        css=_ADMIN_CSS,
        signin_css=_SIGNIN_CSS,
        js=_SIGNIN_JS,
        name=_esc(app["config"]["instanceName"]),
        mode="jellyfin" if jellyfin else "password",
        qc="1" if jellyfin and app["config"].get("jellyfinPublicUrl") else "",
        lede="For Jellyfin administrators: sign in with your Jellyfin account."
        if jellyfin
        else "Enter this server's admin password.",
        name_hidden="" if jellyfin else " hidden",
    )


_ADMIN_HTML = (
    """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Server settings · {name}</title>"""
    + _ICON_LINK
    + """
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>{css}</style><script>{net}</script></head><body data-name="{name}">
<nav class="drawer" id="drawer" aria-label="Server settings">
 <a class="brand" href="#dashboard"><span class="mi" aria-hidden="true">theaters</span><span><b id="brandName">{name}</b><small>Watch Party server</small></span></a>
 <div class="sub">Server</div>
 <a class="nav" id="nav-dashboard" href="#dashboard"><span class="mi" aria-hidden="true">dashboard</span>Dashboard</a>
 <a class="nav" id="nav-general" href="#general"><span class="mi" aria-hidden="true">settings</span>General<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-jellyfin" href="#jellyfin"><span class="mi" aria-hidden="true">live_tv</span>Jellyfin<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-rooms" href="#rooms"><span class="mi" aria-hidden="true">weekend</span>Party rooms<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-chat" href="#chat"><span class="mi" aria-hidden="true">chat</span>Chat<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-calls" href="#calls"><span class="mi" aria-hidden="true">call</span>Calls<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-notify" href="#notify"><span class="mi" aria-hidden="true">notifications</span>Notifications<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-advanced" href="#advanced"><span class="mi" aria-hidden="true">tune</span>Advanced<span class="dot" title="Unsaved changes"></span></a>
 <div class="sub">Watch Party</div>
 <a class="nav" href="./"><span class="mi" aria-hidden="true">home</span>Home page</a>
 <a class="nav" href="help.html" target="_blank" rel="noopener" title="What the people watching see: rooms, downloads, chat, calls (a new tab)"><span class="mi" aria-hidden="true">help_outline</span>Viewers' guide<span class="mi ext" aria-hidden="true">open_in_new</span></a>
</nav>
<div id="scrim"></div>
<header class="bar">
 <button class="ib" id="menu" type="button" aria-label="Menu" aria-controls="drawer" aria-expanded="false"><span class="mi" aria-hidden="true">menu</span></button>
 <a class="ib" href="./" title="Back to the home page" aria-label="Back to the home page"><span class="mi" aria-hidden="true">arrow_back</span></a>
 <span class="sp"></span>
 <span id="unsaved" role="status" hidden>Unsaved changes</span>
</header>
<main>
<section class="page wide" id="page-dashboard">
 <h1>Dashboard</h1>
 <div class="alert warn" id="roomsOff" hidden><span class="mi" aria-hidden="true">warning</span><span>Party rooms are off: this server has no Jellyfin address yet. <a href="#jellyfin">Set it under Jellyfin.</a></span></div>
 <dl class="paper kv" style="max-width:54em">
  <dt>Server name</dt><dd id="sumName">{name}</dd>
  <dt>Jellyfin</dt><dd id="sumJellyfin">{jellyfin_status}</dd>
  <dt>Party rooms</dt><dd id="sumRooms"></dd>
  <dt>Party copies</dt><dd id="sumCopies"></dd>
  <dt>Emotes</dt><dd id="sumEmotes">{status}</dd>
  <dt>Calls</dt><dd id="sumCalls">{ice_status}</dd>
 </dl>
 {calls}
</section>
<form id="adminForm" novalidate autocomplete="off">
<section class="page" id="page-general" hidden>
 <h1>General</h1>
 <div class="field"><label for="instanceName">Server name</label><input id="instanceName" type="text" maxlength="64" value="{name}" aria-describedby="instanceNameDesc instanceNameErr">
  <div class="desc" id="instanceNameDesc">The title of the home page and of the chat.</div><div class="err" id="instanceNameErr" role="alert"></div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
<section class="page" id="page-jellyfin" hidden>
 <h1>Jellyfin</h1>
 <div class="alert"><span class="mi" aria-hidden="true">info</span><span id="jfStatus">{jellyfin_status}</span></div>
 <div class="field"><label for="jellyfinPublicUrl">Jellyfin address</label><input id="jellyfinPublicUrl" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://jellyfin.example.ts.net" value="{jf_public}" aria-describedby="jellyfinPublicUrlDesc jellyfinPublicUrlErr">
  <div class="desc" id="jellyfinPublicUrlDesc">The address viewers open Jellyfin at from their own devices, such as its tailnet name or public domain: a room signs them in with Quick Connect there and plays straight from it. So not an address only this machine knows, like host.docker.internal or 127.0.0.1. Party rooms and the home page are off while this is empty.</div><div class="err" id="jellyfinPublicUrlErr" role="alert"></div><div class="note" id="jfCheck" role="status"></div></div>
 <details class="adv"{jf_server_open}><summary>Address this server uses</summary>
 <div class="field"><label for="jellyfinServerUrl">Address this server uses</label><input id="jellyfinServerUrl" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="Found by itself" value="{jf_server}" aria-describedby="jellyfinServerUrlDesc jellyfinServerUrlErr">
  <div class="desc" id="jellyfinServerUrlDesc">Where this server itself, not the viewers, asks Jellyfin: to check who signs in and to fetch what rooms need. Empty, it uses the Jellyfin address above when it can reach it, else finds the same Jellyfin on the Docker host (host.docker.internal:8096) or on this machine (127.0.0.1:8096); the note at the top says which. Set it only when it finds none, such as Jellyfin on another machine or port: then it is the only address tried.</div><div class="err" id="jellyfinServerUrlErr" role="alert"></div></div>
 </details>
 <h2>Sign-in</h2>
 <div class="check"><label><input id="jellyfinAuth" type="checkbox" {auth_checked} aria-describedby="jellyfinAuthDesc jellyfinAuthErr">Sign in with Jellyfin</label>
  <div class="desc" id="jellyfinAuthDesc">Everyone is who their Jellyfin sign-in says, and this page is for Jellyfin's administrators. Off: anyone who reaches this server says who they are, and this page takes the admin password below instead. Only for a server that can't ask Jellyfin, so it is turned off in config.json on the server (<code>"jellyfinAuth": false</code>), never here; here it can only be turned back on.</div><div class="err" id="jellyfinAuthErr" role="alert"></div></div>
 <div class="field"><label for="adminPassword">Admin password</label><div class="secret"><input id="adminPassword" type="password" autocomplete="new-password" data-kept="{pw_kept}" aria-describedby="adminPasswordDesc adminPasswordErr"><button class="btn plain clr" type="button" data-for="adminPassword">Clear</button></div>
  <div class="desc" id="adminPasswordDesc">The way into this page while Jellyfin sign-in is off; not used while it's on.</div><div class="err" id="adminPasswordErr" role="alert"></div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
<section class="page" id="page-rooms" hidden>
 <h1>Party rooms</h1>
 <p class="lede">Rooms play from the Jellyfin address set under <a href="#jellyfin">Jellyfin</a>.</p>
 <div class="field"><label for="roomGraceMin">Keep an empty room for (minutes)</label><input id="roomGraceMin" type="number" min="2" max="10080" value="{room_grace}" aria-describedby="roomGraceMinDesc roomGraceMinErr">
  <div class="desc" id="roomGraceMinDesc">A room's chat and its place in the movie stay this long after the last viewer leaves. A link opened later starts fresh, from Jellyfin's resume position.</div><div class="err" id="roomGraceMinErr" role="alert"></div></div>
 <h2>Downloads</h2>
 <div class="check"><label><input id="partyCopies" type="checkbox" {copies_checked} aria-describedby="partyCopiesDesc">Allow party copies</label>
  <div class="desc" id="partyCopiesDesc">In a party room, a viewer's browser downloads what the room will watch ahead and plays its own copy instead of streaming. Desktop Chrome or Edge over HTTPS; each viewer needs Jellyfin's download permission.</div>
  <div class="desc">Most movies are converted for the browser (picture copied, sound to AAC). While a viewer downloads a conversion, Jellyfin holds a full-size temporary copy on this server (50–80 GB for a 4K movie), so one conversion runs at a time; that copy is deleted when the download ends.</div></div>
 <div class="field"><label for="copyCacheGb">Copy cache (GB)</label><input id="copyCacheGb" type="number" min="0" max="100000" step="any" value="{cache_gb}" aria-describedby="copyCacheGbDesc copyCacheGbErr">
  <div class="desc" id="copyCacheGbDesc">Converted copies are kept here (the copies folder beside the settings) so a movie is converted once for everyone; the least recently read goes first. 0: nothing is kept, and each viewer's browser has Jellyfin convert its own.</div><div class="err" id="copyCacheGbErr" role="alert"></div></div>
 <div class="field"><label for="copyCacheDays">Delete a cached copy unread for (days)</label><input id="copyCacheDays" type="number" min="0" max="3650" step="any" value="{cache_days}" aria-describedby="copyCacheDaysDesc copyCacheDaysErr">
  <div class="desc" id="copyCacheDaysDesc">0: only the size above limits it.</div><div class="err" id="copyCacheDaysErr" role="alert"></div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
<section class="page" id="page-chat" hidden>
 <h1>Chat</h1>
 <div class="field"><label for="reactionSet">Reactions</label><input id="reactionSet" type="text" autocomplete="off" value="{reactions}" aria-describedby="reactionSetDesc reactionSetErr">
  <div id="preview" aria-hidden="true"></div>
  <div class="desc" id="reactionSetDesc">The emoji offered under each message, separated by spaces: 1 to 24.</div><div class="err" id="reactionSetErr" role="alert"></div></div>
 <div class="field"><label for="historySize">Messages kept per room</label><input id="historySize" type="number" min="1" max="500" value="{history}" aria-describedby="historySizeDesc historySizeErr">
  <div class="desc" id="historySizeDesc">What someone joining later sees of the chat so far: 1 to 500.</div><div class="err" id="historySizeErr" role="alert"></div></div>
 <h2>7TV emotes</h2>
 <div class="check"><label><input id="sevenEnabled" type="checkbox" {seven_checked} aria-describedby="sevenEnabledDesc">Enable 7TV emotes</label>
  <div class="desc" id="sevenEnabledDesc">Off: no 7TV emotes anywhere, rooms' own sets included.</div></div>
 <div class="field"><label for="sevenSetIds">Default emote sets</label><textarea id="sevenSetIds" rows="4" placeholder="global" spellcheck="false" aria-describedby="sevenSetIdsDesc sevenSetIdsErr">{seven_setids}</textarea>
  <div class="desc" id="sevenSetIdsDesc">One set ID per line, up to 20. The top line wins when two sets share an emote's name; <code>global</code> is 7TV's built-in set. Every party room that hasn't picked its own in Edit room uses these.</div><div class="err" id="sevenSetIdsErr" role="alert"></div></div>
 <div class="field"><label for="emotePollMin">Check 7TV every (minutes)</label><input id="emotePollMin" type="number" min="1" max="1440" value="{poll_min}" aria-describedby="emotePollMinDesc emotePollMinErr">
  <div class="desc" id="emotePollMinDesc">How often the sets are asked again for emotes added or removed (Refresh emotes below asks now).</div><div class="err" id="emotePollMinErr" role="alert"></div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
 <h2>Emotes loaded now</h2>
 <p class="desc" id="emoteStatus" style="margin:0 0 .8em">{status}</p>
 <button class="btn plain" id="refreshEmotes" type="button" title="Ask 7TV now instead of waiting for the next check"><span class="mi" aria-hidden="true">refresh</span>Refresh emotes</button><div class="note" id="refreshMsg" role="status"></div>
</section>
<section class="page" id="page-calls" hidden>
 <h1>Calls</h1>
 <div class="alert"><span class="mi" aria-hidden="true">info</span><span id="iceStatus">{ice_status}</span></div>
 <div class="field"><label for="callStun">STUN servers</label><textarea id="callStun" rows="2" placeholder="stun:stun.cloudflare.com:3478" spellcheck="false" aria-describedby="callStunDesc callStunErr">{call_stun}</textarea>
  <div class="desc" id="callStunDesc">One per line, up to 4. Calls go browser to browser; this server only introduces the callers. A STUN server tells each caller's browser its public address, so two people behind home routers can connect; it carries no sound or picture. With none, calls connect on a tailnet or a LAN only, and nothing outside is contacted.</div><div class="err" id="callStunErr" role="alert"></div></div>
 <div class="check"><label><input id="relayProbe" type="checkbox" {probe_checked} aria-describedby="relayProbeDesc">Measure a relay through this server during calls</label>
  <div class="desc" id="relayProbeDesc">Each caller's page also sends voice-sized test packets through this server (about 64 kbps each way) and reports how late they come back, beside the call's own numbers: the Relay probe column on the Dashboard, <code>relay*</code> in telemetry. It carries no call.</div></div>
 <h2>Relay (TURN)</h2>
 <p class="lede" style="margin-top:0">Optional, and most setups need none: for the networks where two browsers can't reach each other even with STUN (some office, campus and phone networks), a TURN server carries the call between them. Handed to signed-in callers only. Either a Cloudflare Realtime TURN key, or a TURN server of your own (coturn).</p>
 <div class="field"><label for="turnKeyId">Cloudflare TURN key ID</label><input id="turnKeyId" type="text" autocomplete="off" spellcheck="false" value="{turn_key_id}" aria-describedby="turnKeyIdDesc turnKeyIdErr">
  <div class="desc" id="turnKeyIdDesc">From Cloudflare's dashboard: Realtime → TURN Server. With its API token below, it wins over a server of your own.</div><div class="err" id="turnKeyIdErr" role="alert"></div></div>
 <div class="field"><label for="turnKeyToken">Cloudflare TURN API token</label><div class="secret"><input id="turnKeyToken" type="password" autocomplete="off" data-kept="{turn_token_kept}" aria-describedby="turnKeyTokenErr"><button class="btn plain clr" type="button" data-for="turnKeyToken">Clear</button></div><div class="err" id="turnKeyTokenErr" role="alert"></div></div>
 <div class="field"><label for="turnUrls">Your own TURN server</label><textarea id="turnUrls" rows="2" placeholder="turn:turn.example.com:3478" spellcheck="false" aria-describedby="turnUrlsDesc turnUrlsErr">{turn_urls}</textarea>
  <div class="desc" id="turnUrlsDesc">Its turn: and turns: addresses, one per line (stun: ones too, if it has them).</div><div class="err" id="turnUrlsErr" role="alert"></div></div>
 <div class="field"><label for="turnSecret">Its shared secret</label><div class="secret"><input id="turnSecret" type="password" autocomplete="off" data-kept="{turn_secret_kept}" aria-describedby="turnSecretDesc turnSecretErr"><button class="btn plain clr" type="button" data-for="turnSecret">Clear</button></div>
  <div class="desc" id="turnSecretDesc">coturn's <code>static-auth-secret</code>: each caller gets credentials made from it.</div><div class="err" id="turnSecretErr" role="alert"></div></div>
 <div class="field"><label for="turnTtlS">A credential lasts (seconds)</label><input id="turnTtlS" type="number" min="600" max="604800" value="{turn_ttl}" aria-describedby="turnTtlSErr"><div class="err" id="turnTtlSErr" role="alert"></div></div>
 <div class="check"><label><input id="turnForce" type="checkbox" {force_checked} aria-describedby="turnForceDesc">Always use the relay</label>
  <div class="desc" id="turnForceDesc">Every call goes through the relay above, never browser to browser, so callers never learn each other's addresses. It adds the trip to the relay and back, and all of every call's video crosses the relay's link. Only while a relay is handed out: without one, calls connect directly. A call already going keeps its path until its people leave and join again.</div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
<section class="page" id="page-notify" hidden>
 <h1>Notifications</h1>
 <p class="lede">A message to an <a href="https://ntfy.sh" target="_blank" rel="noopener">ntfy</a> server for each party copy this server converts (started, ready, stopped, failed, or its tab went quiet), so whoever runs it sees them without reading logs.</p>
 <div class="field"><label for="ntfyUrl">ntfy server</label><input id="ntfyUrl" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://ntfy.sh" value="{ntfy_url}" aria-describedby="ntfyUrlDesc ntfyUrlErr">
  <div class="desc" id="ntfyUrlDesc">Its base address, as this server reaches it (e.g. http://host.docker.internal:2586 for one on the Docker host). Empty: no notifications.</div><div class="err" id="ntfyUrlErr" role="alert"></div></div>
 <div class="field"><label for="ntfyTopic">Topic</label><input id="ntfyTopic" type="text" autocomplete="off" spellcheck="false" value="{ntfy_topic}" aria-describedby="ntfyTopicErr"><div class="err" id="ntfyTopicErr" role="alert"></div></div>
 <div class="field"><label for="ntfyToken">Access token</label><div class="secret"><input id="ntfyToken" type="password" autocomplete="off" data-kept="{ntfy_token_kept}" aria-describedby="ntfyTokenDesc ntfyTokenErr"><button class="btn plain clr" type="button" data-for="ntfyToken">Clear</button></div>
  <div class="desc" id="ntfyTokenDesc">One allowed to publish to that topic, if the server asks for one.</div><div class="err" id="ntfyTokenErr" role="alert"></div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
<section class="page" id="page-advanced" hidden>
 <h1>Advanced</h1>
 <div class="field"><label for="clientIpHeader">Viewer address header</label><input id="clientIpHeader" type="text" autocomplete="off" spellcheck="false" value="{ip_header}" aria-describedby="clientIpHeaderDesc clientIpHeaderErr">
  <div class="desc" id="clientIpHeaderDesc">The header the proxy in front of this server puts each viewer's address in (its last entry is taken), for the logs and the sign-in lock: X-Forwarded-For behind Tailscale Serve and most proxies, CF-Connecting-IP behind a Cloudflare Tunnel.</div><div class="err" id="clientIpHeaderErr" role="alert"></div></div>
 <div class="field"><label for="ffmpeg">ffmpeg</label><input id="ffmpeg" type="text" readonly value="{ffmpeg}" placeholder="None" aria-describedby="ffmpegDesc">
  <div class="desc" id="ffmpegDesc">For the subtitle timing check in party rooms (the Docker image has it). A program this server runs, so not set from this page: <code>"ffmpeg"</code> in config.json on the server (a command name or a path; empty: no check), read when the server starts.</div></div>
 <div class="check"><label><input id="netSampler" type="checkbox" {net_checked} aria-describedby="netSamplerDesc">Wire numbers from Tailscale</label>
  <div class="desc" id="netSamplerDesc">While anyone is in a room, this server reads Tailscale's byte counts for each viewer every 20 s, beside the players' own telemetry rows (<code>net</code> rows). Only with Tailscale on this host; in a container it also needs Tailscale's LocalAPI proof mounted, and where Tailscale is (<code>"tailscaleBin"</code>, <code>"tailscaleProofGlob"</code>, <code>"tailscaleApiHost"</code>) is set in config.json on the server, if not in the usual place.</div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
</form>
</main>
<div id="toast" role="status" aria-live="polite"></div>
<script>{js}</script></body></html>"""
)


def render_admin(cfg, cache, ice_status="", jellyfin_status=""):
    return _ADMIN_HTML.format(
        css=_ADMIN_CSS,
        js=_ADMIN_JS,
        net=_ADMIN_NET,
        name=_esc(cfg["instanceName"]),
        reactions=_esc(" ".join(cfg["reactionSet"])),
        seven_checked=("checked" if cfg["sevenTv"]["enabled"] else ""),
        seven_setids=_esc("\n".join(cfg["sevenTv"]["setIds"])),
        history=int(cfg["historySize"]),
        status=_esc(_emote_status(cache)),
        call_stun=_esc("\n".join(cfg.get("callStun", []))),
        ice_status=_esc(ice_status),
        probe_checked=("checked" if cfg.get("relayProbe") else ""),
        net_checked=("checked" if cfg.get("netSampler") else ""),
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
        calls=_ADMIN_CALLS,
    )
