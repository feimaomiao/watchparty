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

JELLYFIN_URL: str = "http://127.0.0.1:8096"
# The oldest Jellyfin rooms work with. 10.9 signs people in, but a jump to near the end of a converted video
# never starts there (10.9.0 and 10.9.11, 2026-12-23). 10.8 can't start Quick Connect: its POST is a 405.
JELLYFIN_MIN = "10.10"
_TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]{8,256}$")
IDENTITY_CACHE_OK_S = 60
IDENTITY_CACHE_BAD_S = 15
IDENTITY_CACHE_MAX = 256
ADMIN_CACHE_OK_S = 60
ADMIN_CACHE_BAD_S = 60
ADMIN_CACHE_MAX = 64
SESSION: aiohttp.ClientSession | None = None
_ADMIN_SEEN: contextvars.ContextVar[Callable[[bool], None] | None] = contextvars.ContextVar(
    "watchparty_admin_seen", default=None
)


class JellyfinInfo(TypedDict):
    id: str
    name: str
    version: str


class JellyfinState(TypedDict, total=False):
    url: str | None
    error: str
    id: str
    name: str
    version: str
    how: str
    checked: float


type Whoami = Callable[[str], Awaitable[str | None]]
type AdminCheck = Callable[[str], Awaitable[bool | None]]
type AdminLogin = Callable[[str, str], Awaitable[bool | None]]
type AskInfo = Callable[[str], Awaitable[JellyfinInfo | None]]
type AdminVerdicts = dict[str, tuple[bool, float]]


def jellyfin_auth(token: str) -> str:
    """The Authorization header a Jellyfin access token goes in: the one form every version takes."""
    return 'MediaBrowser Token="%s"' % token


@contextlib.asynccontextmanager
async def _client() -> AsyncGenerator[aiohttp.ClientSession]:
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

    "" when Jellyfin refuses the token (401/403, or 400 for an API key), None when Jellyfin can't be asked.
    """
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with _client() as s:
            hdr = {"Authorization": jellyfin_auth(token)}
            async with s.get(JELLYFIN_URL + "/Users/Me", headers=hdr, timeout=timeout) as r:
                if r.status in (400, 401, 403):
                    _seen_admin(False)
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
    """Ask Jellyfin whether `token` is an administrator's.

    None when Jellyfin can't say: unreachable, or 5xx as it answers while it starts.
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
    now = time.time() if now is None else now
    if len(cache) >= ADMIN_CACHE_MAX:
        cache.clear()
    cache[key] = (bool(ok), now + (ADMIN_CACHE_OK_S if ok else ADMIN_CACHE_BAD_S))


def refusal_status(why: str | None) -> int:
    return 503 if why == "jellyfin" else 403


class Identity:
    def __init__(self, check: Whoami | None) -> None:
        self.check = check
        self._cache: dict[str, tuple[str, float]] = {}
        self._pending: dict[str, asyncio.Task[str | None]] = {}
        self._gen = 0
        self.admin_cache: AdminVerdicts | None = None

    @property
    def on(self) -> bool:
        return self.check is not None

    def forget(self) -> None:
        self._gen += 1
        self._cache.clear()
        self._pending.clear()

    async def whoami(self, token: object, fresh: bool = False) -> str | None:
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
            return None
        mark = _ADMIN_SEEN.set(seen)
        try:
            name = await check(token)
        finally:
            _ADMIN_SEEN.reset(mark)
        if name is None:
            return None
        name = _clean_field(name, 64)
        if gen != self._gen:
            return name
        now = time.monotonic()
        self._cache.pop(key, None)
        if len(self._cache) >= IDENTITY_CACHE_MAX:
            for k in [k for k, v in self._cache.items() if v[1] <= now]:
                del self._cache[k]
            while len(self._cache) >= IDENTITY_CACHE_MAX:
                del self._cache[next(iter(self._cache))]
        self._cache[key] = (name, now + (IDENTITY_CACHE_OK_S if name else IDENTITY_CACHE_BAD_S))
        return name

    async def user(
        self, token: object, claimed: object, unnamed: str, fresh: bool = False
    ) -> tuple[str | None, str | None]:
        if self.check is None:
            return _clean_field(claimed, 64) or unnamed, None
        name = await self.whoami(token, fresh)
        if name is None:
            return None, "jellyfin"
        return (name, None) if name else (None, "auth")


LOCAL_GUESSES = ("http://host.docker.internal:8096", "http://127.0.0.1:8096")
JELLYFIN_CHECK_S = 60
log = logging.getLogger("watchparty")


async def jellyfin_public_info(url: str) -> JellyfinInfo | None:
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
    got = re.match(r"(\d+)\.(\d+)", version)
    major, minor = JELLYFIN_MIN.split(".")
    return got is not None and (int(got[1]), int(got[2])) < (int(major), int(minor))


def jellyfin_candidates(cfg: Config) -> list[str]:
    own = cfg.get("jellyfinServerUrl") or ""
    if own:
        return [own]
    pub = cfg.get("jellyfinPublicUrl") or ""
    return ([pub] if pub else []) + [g for g in LOCAL_GUESSES if g != pub]


async def find_jellyfin(cfg: Config, info: AskInfo = jellyfin_public_info) -> JellyfinState:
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
                    continue
            await self.look()


async def _jellyfin_ctx(app: web.Application) -> AsyncIterator[None]:
    global SESSION
    finder = app[keys.JELLYFIN_FINDER]
    if finder is None:
        yield
        return
    session = SESSION = aiohttp.ClientSession()
    try:
        await finder.look()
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
