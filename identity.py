"""Who a Jellyfin token belongs to (the hello, the room list, copies), and whether it's an admin's."""
import hashlib, os, re, time
import aiohttp
# /live.json — the Jellyfin admin dashboard decoration (web/dash-live.js) reads a per-viewer
# live view folded from the same telemetry. Gated by the caller's OWN Jellyfin access
# token: the page sends it, we ask Jellyfin /Users/Me and require IsAdministrator, so
# there is no shared secret to deploy and nobody below admin can read viewer IPs.
JELLYFIN_URL = os.environ.get("WATCHPARTY_JELLYFIN_URL", "http://127.0.0.1:8096").rstrip("/")
# Who a chat socket is: the Jellyfin account its hello's access token belongs to (asked of Jellyfin
# /Users/Me, cached per token), never the name the hello asserts. "off" trusts the hello's user
# name instead -- the old soft-access model, for a server that can't reach Jellyfin's API.
JELLYFIN_AUTH = os.environ.get("WATCHPARTY_JELLYFIN_AUTH", "on").strip().lower() \
    not in ("0", "off", "false", "no")
_TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]{8,256}$")   # a Jellyfin access token's shape
IDENTITY_CACHE_OK_S = 60     # a verified token's account name is reused this long
IDENTITY_CACHE_BAD_S = 15
IDENTITY_CACHE_MAX = 256
                             # never open a chat WebSocket, the sampler's original trigger)
ADMIN_CACHE_OK_S = 60        # verified-admin verdicts are cached this long per token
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
    """Ask Jellyfin who `token` is. True/False, or None when Jellyfin was unreachable
    (the caller answers 503 rather than caching a verdict it does not have)."""
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(JELLYFIN_URL + "/Users/Me",
                             headers={"X-Emby-Token": token}) as r:
                if r.status != 200:      # 401 bad token, 400 API key (no user) -> not admin
                    return False
                data = await r.json(content_type=None)
    except Exception:
        return None
    policy = (data or {}).get("Policy") or {}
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
