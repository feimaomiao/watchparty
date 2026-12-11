"""Who a Jellyfin token belongs to (the hello, the room list, copies), and whether it's an admin's."""

import hashlib
import os
import re
import time
import aiohttp
from watchparty.wire import _clean_field

# /live.json — the Jellyfin admin dashboard decoration (web/dash-live.js) reads a per-viewer
# live view folded from the same telemetry. Gated by the caller's OWN Jellyfin access
# token: the page sends it, we ask Jellyfin /Users/Me and require IsAdministrator, so
# there is no shared secret to deploy and nobody below admin can read viewer IPs.
JELLYFIN_URL = os.environ.get("WATCHPARTY_JELLYFIN_URL", "http://127.0.0.1:8096").rstrip("/")
# Who a chat socket is: the Jellyfin account its hello's access token belongs to (asked of Jellyfin
# /Users/Me, cached per token), never the name the hello asserts. "off" trusts the hello's user
# name instead -- the old soft-access model, for a server that can't reach Jellyfin's API.
JELLYFIN_AUTH = os.environ.get("WATCHPARTY_JELLYFIN_AUTH", "on").strip().lower() not in ("0", "off", "false", "no")
_TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]{8,256}$")  # a Jellyfin access token's shape
IDENTITY_CACHE_OK_S = 60  # a verified token's account name is reused this long
IDENTITY_CACHE_BAD_S = 15
IDENTITY_CACHE_MAX = 256
# never open a chat WebSocket, the sampler's original trigger)
ADMIN_CACHE_OK_S = 60  # verified-admin verdicts are cached this long per token
ADMIN_CACHE_BAD_S = 15
ADMIN_CACHE_MAX = 64


async def jellyfin_whoami(token):
    """The Jellyfin account an access token belongs to: its name; "" when Jellyfin says the token
    is no user's (401/403, or an API key's 400); None when Jellyfin could not be asked (down,
    5xx) -- the hello is refused either way, but only a verdict is cached."""
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(JELLYFIN_URL + "/Users/Me", headers={"X-Emby-Token": token}) as r:
                if r.status in (400, 401, 403):
                    return ""
                if r.status != 200:
                    return None
                data = await r.json(content_type=None)
    except Exception:
        return None
    return str(data.get("Name") or "") if isinstance(data, dict) else ""


async def jellyfin_is_admin(token):
    """Ask Jellyfin who `token` is. True/False, or None when Jellyfin could not say: unreachable, or
    answering 5xx as it does while it starts (the caller answers 503 rather than caching a verdict
    it does not have; "no" here would tell a real administrator they aren't one)."""
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(JELLYFIN_URL + "/Users/Me", headers={"X-Emby-Token": token}) as r:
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


async def jellyfin_admin_login(username, password):
    """/admin's sign-in: is this a Jellyfin administrator's name and password? True; False when
    Jellyfin refuses them or the account is no administrator; None when Jellyfin could not be asked
    (down, 5xx). The session Jellyfin opens for the check is signed out again at once: nothing of it
    is kept here."""
    timeout = aiohttp.ClientTimeout(total=8)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.post(
                JELLYFIN_URL + "/Users/AuthenticateByName",
                json={"Username": username, "Pw": password},
                headers={"Authorization": _ADMIN_CLIENT},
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
                    async with s.post(JELLYFIN_URL + "/Sessions/Logout", headers=hdr):
                        pass
                except Exception:
                    pass  # (the session then ends by Jellyfin's own rules)
    except Exception:
        return None
    user = data.get("User") if isinstance(data, dict) else None
    policy = (user or {}).get("Policy") or {}
    return bool(policy.get("IsAdministrator"))


async def check_admin_token(app, token, now=None):
    """Cached admin verdict for a Jellyfin token (keyed by its hash, never the token)."""
    now = time.time() if now is None else now
    cache = app["admin_cache"]
    key = hashlib.sha256(token.encode("utf-8")).hexdigest()
    hit = cache.get(key)
    if hit and hit[1] > now:
        return hit[0]
    ok = await app["admin_check"](token)
    if ok is not None:
        if len(cache) >= ADMIN_CACHE_MAX:
            cache.clear()
        cache[key] = (ok, now + (ADMIN_CACHE_OK_S if ok else ADMIN_CACHE_BAD_S))
    return ok


def refusal_status(why):
    """The HTTP status for a refusal from Identity.user: Jellyfin couldn't be asked (503) or said no (403)."""
    return 503 if why == "jellyfin" else 403


class Identity:
    """Who a Jellyfin access token belongs to, for the hello and every HTTP route that acts for someone
    (the room list, the copies slot, the audio ticket): `check` (jellyfin_whoami) asked once per token
    and cached by the token's hash. check None trusts the name the caller claims (JELLYFIN_AUTH off)."""

    def __init__(self, check):
        self.check = check
        self._cache = {}  # sha256(token) -> (name, expires)

    @property
    def on(self):
        return self.check is not None

    async def whoami(self, token):
        """Its account name, "" to refuse, or None when Jellyfin can't be asked -- never cached, so the
        next try asks."""
        if not isinstance(token, str) or not _TOKEN_RE.match(token):
            return ""
        now = time.monotonic()
        key = hashlib.sha256(token.encode("utf-8")).hexdigest()
        hit = self._cache.get(key)
        if hit is not None and hit[1] > now:
            return hit[0]
        name = await self.check(token)
        if name is None:
            return None
        name = _clean_field(name, 64)
        self._cache.pop(key, None)
        if len(self._cache) >= IDENTITY_CACHE_MAX:
            for k in [k for k, v in self._cache.items() if v[1] <= now]:
                del self._cache[k]
            while len(self._cache) >= IDENTITY_CACHE_MAX:
                del self._cache[next(iter(self._cache))]  # the oldest entry
        self._cache[key] = (name, now + (IDENTITY_CACHE_OK_S if name else IDENTITY_CACHE_BAD_S))
        return name

    async def user(self, token, claimed, unnamed):
        """(name, None), or (None, "jellyfin") when Jellyfin can't be asked / (None, "auth") when the
        token is nobody's. With checks off, the claimed name (or `unnamed`)."""
        if self.check is None:
            return _clean_field(claimed, 64) or unnamed, None
        name = await self.whoami(token)
        if name is None:
            return None, "jellyfin"
        return (name, None) if name else (None, "auth")
