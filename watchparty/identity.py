"""Who a Jellyfin token belongs to (the hello, the room list, copies), and whether it's an admin's."""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import hashlib
import logging
import re
import time
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from typing import TYPE_CHECKING, TypedDict

import aiohttp
from aiohttp import web

from watchparty import keys
from watchparty.wire import _clean_field

if TYPE_CHECKING:
    from watchparty.config import Config

# Where this server reaches Jellyfin now: set by JellyfinFinder (below) from the settings, and read at
# call time (tests set it). Who each chat socket is, and who is an administrator, are asked of it.
JELLYFIN_URL: str = "http://127.0.0.1:8096"
# The oldest Jellyfin rooms work with. 10.9 signs people in, but a jump to near the end of a converted video
# never starts there (10.9.0 and 10.9.11, 2026-12-23). 10.8 can't start Quick Connect: its POST is a 405.
JELLYFIN_MIN = "10.10"
_TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]{8,256}$")  # a Jellyfin access token's shape
IDENTITY_CACHE_OK_S = 60  # a verified token's account name is reused this long
IDENTITY_CACHE_BAD_S = 15
IDENTITY_CACHE_MAX = 256
# Is a token a Jellyfin administrator's (Jellyfin /Users/Me's IsAdministrator): /admin, and the pages'
# link to it. No shared secret to deploy, and nobody below administrator gets in.
ADMIN_CACHE_OK_S = 60  # verified-admin verdicts are cached this long per token
ADMIN_CACHE_BAD_S = 60  # a definite no (401/403, or not an administrator); can't-ask is never cached
ADMIN_CACHE_MAX = 64
# One connection pool for every question this module asks Jellyfin (who a token is, is it an admin's,
# /admin's sign-in, where Jellyfin is): opened and closed by _jellyfin_ctx, read at call time. None
# (tests, or before start-up): each question opens a session of its own.
SESSION: aiohttp.ClientSession | None = None
# While Identity asks jellyfin_whoami, where /Users/Me's own IsAdministrator goes (the same answer
# jellyfin_is_admin would fetch again): the room list's admin link then costs no second question.
_ADMIN_SEEN: contextvars.ContextVar[Callable[[bool], None] | None] = contextvars.ContextVar(
    "watchparty_admin_seen", default=None
)


class JellyfinInfo(TypedDict):
    id: str
    name: str
    version: str


class JellyfinState(TypedDict, total=False):
    """Where this server reaches Jellyfin (find_jellyfin): `url` None with an `error` when it can't."""

    url: str | None
    error: str
    id: str
    name: str
    version: str
    how: str
    checked: float


type Whoami = Callable[[str], Awaitable[str | None]]  # a token -> its account's name (jellyfin_whoami)
type AdminCheck = Callable[[str], Awaitable[bool | None]]  # a token -> is it an administrator's (jellyfin_is_admin)
type AdminLogin = Callable[[str, str], Awaitable[bool | None]]  # a name and password (jellyfin_admin_login)
type AskInfo = Callable[[str], Awaitable[JellyfinInfo | None]]  # an address -> which Jellyfin (jellyfin_public_info)
type AdminVerdicts = dict[str, tuple[bool, float]]  # a token's hash -> (administrator, until when)


def jellyfin_auth(token: str) -> str:
    """The Authorization header a Jellyfin access token goes in: the one form every version takes."""
    return 'MediaBrowser Token="%s"' % token


@contextlib.asynccontextmanager
async def _client() -> AsyncGenerator[aiohttp.ClientSession]:
    """The shared session when there is one, else a session for this question alone."""
    shared = SESSION
    if shared is not None and not shared.closed:
        yield shared
        return
    async with aiohttp.ClientSession() as s:
        yield s


def _seen_admin(ok: bool) -> None:
    sink = _ADMIN_SEEN.get()
    if sink is not None:
        sink(ok)


async def jellyfin_whoami(token: str) -> str | None:
    """The name of the Jellyfin account an access token belongs to.

    "" when Jellyfin says the token is no user's (401/403, or an API key's 400); None when Jellyfin could not
    be asked (down, 5xx) -- the hello is refused either way, but only a verdict is cached.
    """
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with _client() as s:
            hdr = {"Authorization": jellyfin_auth(token)}
            async with s.get(JELLYFIN_URL + "/Users/Me", headers=hdr, timeout=timeout) as r:
                if r.status in (400, 401, 403):
                    _seen_admin(False)  # (jellyfin_is_admin's no for the same answer)
                    return ""
                if r.status != 200:
                    return None
                data = await r.json(content_type=None)
    except Exception:
        return None
    if not isinstance(data, dict):
        return ""
    _seen_admin(bool((data.get("Policy") or {}).get("IsAdministrator")))
    return str(data.get("Name") or "")


async def jellyfin_is_admin(token: str) -> bool | None:
    """Ask Jellyfin who `token` is.

    True/False, or None when Jellyfin could not say: unreachable, or answering 5xx as it does while it starts
    (the caller answers 503 rather than caching a verdict it does not have; "no" here would tell a real
    administrator they aren't one).
    """
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with _client() as s:
            hdr = {"Authorization": jellyfin_auth(token)}
            async with s.get(JELLYFIN_URL + "/Users/Me", headers=hdr, timeout=timeout) as r:
                if r.status in (400, 401, 403):  # 401 bad token, 400 API key (no user) -> not admin
                    return False
                if r.status != 200:
                    return None
                data = await r.json(content_type=None)
    except Exception:
        return None
    policy = (data or {}).get("Policy") or {}
    return bool(policy.get("IsAdministrator"))


# How /admin's sign-in introduces itself to Jellyfin (it shows as this device in its activity log).
_ADMIN_CLIENT = 'MediaBrowser Client="Watch Party", Device="Admin page", DeviceId="watchparty-admin", Version="1"'


async def jellyfin_admin_login(username: str, password: str) -> bool | None:
    """Whether a name and password are a Jellyfin administrator's, or None when Jellyfin can't say.

    /admin's sign-in: is this a Jellyfin administrator's name and password? True; False when Jellyfin refuses
    them or the account is no administrator; None when Jellyfin could not be asked (down, 5xx). The session
    Jellyfin opens for the check is signed out again at once: nothing of it is kept here.
    """
    timeout = aiohttp.ClientTimeout(total=8)
    try:
        async with _client() as s:
            async with s.post(
                JELLYFIN_URL + "/Users/AuthenticateByName",
                json={"Username": username, "Pw": password},
                headers={"Authorization": _ADMIN_CLIENT},
                timeout=timeout,
            ) as r:
                if r.status in (400, 401, 403):
                    return False
                if r.status != 200:
                    return None
                data = await r.json(content_type=None)
            token = data.get("AccessToken") if isinstance(data, dict) else None
            if isinstance(token, str) and _TOKEN_RE.match(token):
                try:
                    hdr = {"Authorization": '%s, Token="%s"' % (_ADMIN_CLIENT, token)}
                    async with s.post(JELLYFIN_URL + "/Sessions/Logout", headers=hdr, timeout=timeout):
                        pass
                except Exception:
                    pass  # (the session then ends by Jellyfin's own rules)
    except Exception:
        return None
    user = data.get("User") if isinstance(data, dict) else None
    policy = (user or {}).get("Policy") or {}
    return bool(policy.get("IsAdministrator"))


async def check_admin_token(app: web.Application, token: str, now: float | None = None) -> bool | None:
    """Cached admin verdict for a Jellyfin token (keyed by its hash, never the token)."""
    now = time.time() if now is None else now
    cache = app[keys.ADMIN_CACHE]
    key = hashlib.sha256(token.encode("utf-8")).hexdigest()
    hit = cache.get(key)
    if hit and hit[1] > now:
        return hit[0]
    ok = await app[keys.ADMIN_CHECK](token)
    if ok is not None:
        remember_admin(cache, key, ok, now)
    return ok


def remember_admin(cache: AdminVerdicts, key: str, ok: bool, now: float | None = None) -> None:
    """Keep an admin verdict (check_admin_token's cache, keyed by the token's hash)."""
    now = time.time() if now is None else now
    if len(cache) >= ADMIN_CACHE_MAX:
        cache.clear()
    cache[key] = (bool(ok), now + (ADMIN_CACHE_OK_S if ok else ADMIN_CACHE_BAD_S))


def refusal_status(why: str | None) -> int:
    """The HTTP status for a refusal from Identity.user: Jellyfin couldn't be asked (503) or said no (403)."""
    return 503 if why == "jellyfin" else 403


class Identity:
    """Who a Jellyfin access token belongs to.

    For the hello and every HTTP route that acts for someone (the room list, the copies slot): `check`
    (jellyfin_whoami) asked once per token and cached by the token's hash. check None trusts the name the
    caller claims (config jellyfinAuth off).
    """

    def __init__(self, check: Whoami | None) -> None:
        self.check = check
        self._cache: dict[str, tuple[str, float]] = {}  # sha256(token) -> (name, expires)
        # sha256(token) -> the question being asked of Jellyfin for it now
        self._pending: dict[str, asyncio.Task[str | None]] = {}
        self._gen = 0  # bumped by forget(): an answer to a question asked before is not kept
        # check_admin_token's verdicts (app[keys.ADMIN_CACHE]), when the admin check is Jellyfin's own:
        # /Users/Me's answer to `check` says whether the token is an administrator's too
        self.admin_cache: AdminVerdicts | None = None

    @property
    def on(self) -> bool:
        return self.check is not None

    def forget(self) -> None:
        """Drop every cached name.

        Jellyfin moved, or sign-in changed. Questions already asked still answer their callers, but what they
        say is not kept.
        """
        self._gen += 1
        self._cache.clear()
        self._pending.clear()

    async def whoami(self, token: object, fresh: bool = False) -> str | None:
        """Its account name, "" to refuse, or None when Jellyfin can't be asked -- never cached, so the next try asks.

        Callers asking about the same token at once share one question. fresh: a question of its own,
        whatever is cached or being asked (an account may have been disabled since).
        """
        if not isinstance(token, str) or not _TOKEN_RE.match(token):
            return ""
        now = time.monotonic()
        key = hashlib.sha256(token.encode("utf-8")).hexdigest()
        if fresh:
            return await self._ask(token, key)
        hit = self._cache.get(key)
        if hit is not None and hit[1] > now:
            return hit[0]
        fut = self._pending.get(key)
        if fut is None:
            fut = self._pending[key] = asyncio.ensure_future(self._ask(token, key))
            fut.add_done_callback(lambda f: self._settled(key, f))
        return await asyncio.shield(fut)

    def _settled(self, key: str, fut: asyncio.Task[str | None]) -> None:
        if self._pending.get(key) is fut:
            del self._pending[key]
        if not fut.cancelled():
            fut.exception()  # (retrieved: every waiter may have gone)

    async def _ask(self, token: str, key: str) -> str | None:
        gen, admin_cache = self._gen, self.admin_cache

        def seen(ok: bool) -> None:
            if admin_cache is not None and gen == self._gen:
                remember_admin(admin_cache, key, ok)

        check = self.check
        if check is None:
            return None  # (turned off since it was asked: nobody to ask)
        mark = _ADMIN_SEEN.set(seen)
        try:
            name = await check(token)
        finally:
            _ADMIN_SEEN.reset(mark)
        if name is None:
            return None
        name = _clean_field(name, 64)
        if gen != self._gen:
            return name  # (asked of what was forgotten since: answers, but isn't kept)
        now = time.monotonic()
        self._cache.pop(key, None)
        if len(self._cache) >= IDENTITY_CACHE_MAX:
            for k in [k for k, v in self._cache.items() if v[1] <= now]:
                del self._cache[k]
            while len(self._cache) >= IDENTITY_CACHE_MAX:
                del self._cache[next(iter(self._cache))]  # the oldest entry
        self._cache[key] = (name, now + (IDENTITY_CACHE_OK_S if name else IDENTITY_CACHE_BAD_S))
        return name

    async def user(
        self, token: object, claimed: object, unnamed: str, fresh: bool = False
    ) -> tuple[str | None, str | None]:
        """(name, None), or (None, "jellyfin") when Jellyfin can't be asked / (None, "auth") when the token is nobody's.

        With checks off, the claimed name (or `unnamed`).
        """
        if self.check is None:
            return _clean_field(claimed, 64) or unnamed, None
        name = await self.whoami(token, fresh)
        if name is None:
            return None, "jellyfin"
        return (name, None) if name else (None, "auth")


# ---- where this server reaches Jellyfin (one address in /admin serves the browsers and the server) ----
# The settings hold the address viewers' browsers reach Jellyfin at (jellyfinPublicUrl). The server uses
# that too when it can; in Docker it often can't (a tailnet name the container can't resolve), so it
# looks where Jellyfin usually is from here -- on the Docker host, or on this machine -- and takes the
# one that is the SAME Jellyfin: its server Id, as the admin's browser saw it (jellyfinId), when known.
# jellyfinServerUrl, when set, is the only address tried.
LOCAL_GUESSES = ("http://host.docker.internal:8096", "http://127.0.0.1:8096")
JELLYFIN_CHECK_S = 60  # how often the address in use is checked (and looked for again if it went)
log = logging.getLogger("watchparty")


async def jellyfin_public_info(url: str) -> JellyfinInfo | None:
    """What the Jellyfin at `url` says of itself to anyone, or None.

    Jellyfin's own public answer at `url` (/System/Info/Public): {"id", "name", "version"}, or None when
    nothing there answers as a Jellyfin.
    """
    timeout = aiohttp.ClientTimeout(total=4)
    try:
        async with _client() as s:
            async with s.get(url.rstrip("/") + "/System/Info/Public", allow_redirects=False, timeout=timeout) as r:
                if r.status != 200:
                    return None
                data = await r.json(content_type=None)
    except Exception:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("Id"), str):
        return None
    return {
        "id": data["Id"].lower().replace("-", ""),
        "name": _clean_field(str(data.get("ServerName") or ""), 64),
        "version": _clean_field(str(data.get("Version") or ""), 32),
    }


def jellyfin_too_old(version: str) -> bool:
    """Whether a Jellyfin's version is below JELLYFIN_MIN (False for one that can't be read)."""
    got = re.match(r"(\d+)\.(\d+)", version)
    major, minor = JELLYFIN_MIN.split(".")
    return got is not None and (int(got[1]), int(got[2])) < (int(major), int(minor))


def jellyfin_candidates(cfg: Config) -> list[str]:
    """The addresses to try, in order.

    The one set for the server alone, else the browsers' and then the usual places.
    """
    own = cfg.get("jellyfinServerUrl") or ""
    if own:
        return [own]
    pub = cfg.get("jellyfinPublicUrl") or ""
    return ([pub] if pub else []) + [g for g in LOCAL_GUESSES if g != pub]


async def find_jellyfin(cfg: Config, info: AskInfo = jellyfin_public_info) -> JellyfinState:
    """Look for the settings' Jellyfin at each address it may have.

    -> {"url", "id", "name", "version", "how"} for the first address where the settings' Jellyfin answers
    ("how": "set" = jellyfinServerUrl, "same" = the browsers' address, "found" = a usual place), or {"url":
    None, "error"} when none does.
    """
    want = cfg.get("jellyfinId") or ""
    own, pub = cfg.get("jellyfinServerUrl") or "", cfg.get("jellyfinPublicUrl") or ""
    tried = jellyfin_candidates(cfg)
    answers = await asyncio.gather(*(info(u) for u in tried))
    other = None
    for url, got in zip(tried, answers, strict=True):
        if got is None:
            continue
        if want and got["id"] != want:
            other = other or (url, got)
            continue
        how = "set" if url == own else "same" if url == pub else "found"
        return JellyfinState(**got, url=url, how=how)
    if other is not None:
        return {
            "url": None,
            "error": "%s answers, but it is another Jellyfin (%s), not the one at %s"
            % (other[0], other[1]["name"] or other[1]["id"], pub or "the address set"),
        }
    return {"url": None, "error": "no Jellyfin answers at " + ", ".join(tried)}


class JellyfinFinder:
    """Finds the settings' Jellyfin, and finds it again when it moves.

    Keeps identity.JELLYFIN_URL on the settings' Jellyfin: looked for at start and after each save in /admin,
    then every JELLYFIN_CHECK_S again while it is not found or only found at a usual place (so the address set
    wins back once it answers), else only when the one in use stops answering. `state` is what /admin shows;
    `on_move()` runs when the address changes (the app forgets what the old one said about whom).
    """

    def __init__(
        self, config: Config, info: AskInfo = jellyfin_public_info, on_move: Callable[[], object] | None = None
    ) -> None:
        self.config, self.info, self.on_move = config, info, on_move
        self.state: JellyfinState = {"url": None, "error": "not looked for yet"}

    async def look(self) -> JellyfinState:
        global JELLYFIN_URL
        found = await find_jellyfin(self.config, self.info)
        was = self.state.get("url")
        url = found.get("url")
        if url:
            JELLYFIN_URL = url
            if url != was:
                log.info("Jellyfin: %s (%s, %s)", url, found["name"] or found["id"], found["how"])
                if self.on_move is not None:
                    self.on_move()
        elif was or self.state.get("error") != found.get("error"):
            log.warning("Jellyfin: not found (%s); nothing that asks it works until it is", found["error"])
        self.state = found | {"checked": time.time()}
        return found

    async def run(self) -> None:
        while True:
            await asyncio.sleep(JELLYFIN_CHECK_S)
            url = self.state.get("url")
            if url and self.state.get("how") in ("same", "set"):
                if await self.info(url) is not None:
                    continue  # (it answers: nothing to do; that it is the same one is checked on a change)
            await self.look()  # not found, a usual place only, or it went (restarted elsewhere, or down)


async def _jellyfin_ctx(app: web.Application) -> AsyncIterator[None]:
    global SESSION
    finder = app[keys.JELLYFIN_FINDER]
    if finder is None:
        yield
        return
    session = SESSION = aiohttp.ClientSession()
    try:
        await finder.look()  # before the first request: a sign-in must not be asked of the wrong place
        task = asyncio.ensure_future(finder.run())
        yield
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    finally:
        if SESSION is session:
            SESSION = None
        await session.close()
