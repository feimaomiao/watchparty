"""Calls routed through LiveKit: join tokens, health, and the signaling proxy at SFU_PATH."""

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import time
import aiohttp
from aiohttp import web, WSMsgType

log = logging.getLogger("watchparty")

# Call routing through LiveKit (an SFU) on the host: signaling via this server's /sfu/* proxy,
# media straight to the host's tailnet address. Off unless the admin switch `callSfu` is on AND
# the key/secret are set; any trouble falls back to the peer-to-peer mesh.
LIVEKIT_URL = os.environ.get("WATCHPARTY_LIVEKIT_URL", "http://127.0.0.1:7880").rstrip("/")
LIVEKIT_KEY = os.environ.get("WATCHPARTY_LIVEKIT_KEY", "")
LIVEKIT_SECRET = os.environ.get("WATCHPARTY_LIVEKIT_SECRET", "")
SFU_PATH = "/sfu"
# Join/reconnect only: LiveKit refreshes a connected client's token itself. Short, because in
# SFU mode the token is the only gate -- someone who left keeps theirs until it expires.
SFU_TOKEN_TTL_S = int(os.environ.get("WATCHPARTY_SFU_TOKEN_TTL", "600"))
SFU_HEALTH_TIMEOUT_S = 1.0
SFU_HANDSHAKE_TIMEOUT_S = 10  # LiveKit's signaling handshake, before the browser is upgraded


def _b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def livekit_token(key, secret, identity, name, room, ttl=None, now=None):
    """A LiveKit access token (HS256 JWT): join `room` as `identity`, publish + subscribe."""
    ttl = SFU_TOKEN_TTL_S if ttl is None else ttl
    now = int(time.time() if now is None else now)
    head = _b64u(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    body = _b64u(
        json.dumps(
            {
                "iss": key,
                "sub": identity,
                "name": name,
                "nbf": now - 10,
                "exp": now + ttl,
                "video": {"room": room, "roomJoin": True, "canPublish": True, "canSubscribe": True},
            },
            separators=(",", ":"),
        ).encode()
    )
    signing = head + "." + body
    return signing + "." + _b64u(hmac.new(secret.encode(), signing.encode(), hashlib.sha256).digest())


class Sfu:
    """The LiveKit server on the host: is it usable, and join tokens for it."""

    def __init__(self, url=LIVEKIT_URL, key=LIVEKIT_KEY, secret=LIVEKIT_SECRET, health=None):
        self.url, self.key, self.secret = url.rstrip("/"), key, secret
        self._health = health  # tests inject an async () -> bool

    @property
    def configured(self):
        return bool(self.url and self.key and self.secret)

    async def healthy(self):
        if not self.configured:
            return False
        if self._health is not None:
            return await self._health()
        try:
            timeout = aiohttp.ClientTimeout(total=SFU_HEALTH_TIMEOUT_S)
            async with aiohttp.ClientSession(timeout=timeout) as s:
                async with s.get(self.url + "/") as r:
                    return r.status == 200
        except Exception:
            return False

    def token(self, identity, name, room):
        return livekit_token(self.key, self.secret, identity, name, room)


_SFU_CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
}
_SFU_TAIL_RE = re.compile(r"^rtc(/[A-Za-z0-9/_.-]{0,120})?$")  # livekit-client only uses rtc, rtc/v1, .../validate


async def sfu_options(request):
    return web.Response(status=204, headers=_SFU_CORS)


async def sfu_root(request):
    """GET/HEAD /sfu: livekit-client HEADs its signaling URL's http form to decide it is back
    online before a fast reconnect; a 404 here meant it never tried one."""
    return web.Response(status=200 if request.app["sfu"].configured else 404, headers=_SFU_CORS)


async def sfu_proxy(request):
    """/sfu/* -> the LiveKit server on the host: its signaling WebSocket (/rtc, /rtc/v1) and
    the plain GETs next to it (validate). The page is HTTPS and LiveKit is plain HTTP on the
    host's loopback, so the browser can only reach it through here. Media never comes this way
    (it goes straight to the host's tailnet address). Anyone reaching this still needs a token
    that only a call-join here hands out."""
    sfu = request.app["sfu"]
    tail = request.match_info.get("tail", "")
    if not sfu.configured or not _SFU_TAIL_RE.match(tail) or ".." in tail:
        return web.Response(status=404, headers=_SFU_CORS)
    target = sfu.url + "/" + tail + ("?" + request.query_string if request.query_string else "")
    if request.headers.get("Upgrade", "").lower() != "websocket":
        try:
            timeout = aiohttp.ClientTimeout(total=10)
            async with aiohttp.ClientSession(timeout=timeout) as s:
                hdrs = {k: v for k, v in request.headers.items() if k.lower() == "authorization"}
                async with s.get(target, headers=hdrs) as r:
                    body = await r.read()
                    return web.Response(
                        status=r.status,
                        body=body,
                        headers=dict(_SFU_CORS, **{"Content-Type": r.headers.get("Content-Type", "text/plain")}),
                    )
        except Exception:
            return web.Response(status=502, text="sfu unreachable", headers=_SFU_CORS)
    # LiveKit first, the browser's upgrade second: LiveKit refuses a join with an HTTP error (401
    # bad token, 404 an older path) that the SDK acts on (NotAllowed, the /rtc fallback), and an
    # upgraded-then-closed socket turned every one of those into a clean close 1000.
    session = aiohttp.ClientSession()
    try:
        up = await asyncio.wait_for(
            session.ws_connect("ws" + target[4:], max_msg_size=4 * 1024 * 1024, autoping=True), SFU_HANDSHAKE_TIMEOUT_S
        )
    except Exception as e:
        await session.close()
        if isinstance(e, aiohttp.WSServerHandshakeError) and 400 <= (e.status or 0) < 600:
            status, why = e.status, "LiveKit refused the join (%s)" % e.status
        elif isinstance(e, asyncio.TimeoutError):
            status, why = 504, "LiveKit did not answer in %s s" % SFU_HANDSHAKE_TIMEOUT_S
        else:
            status, why = 502, "cannot reach LiveKit (%s)" % type(e).__name__
        log.info("sfu proxy: %s", why)  # never the URL: it carries the join token
        return web.Response(status=status, text=why, headers=_SFU_CORS)
    down = web.WebSocketResponse(max_msg_size=4 * 1024 * 1024, autoping=True, heartbeat=None)
    try:
        await down.prepare(request)
    except Exception:
        await up.close()
        await session.close()
        raise
    socks = request.app["sfu_socks"]
    socks.add(down)
    try:

        async def pump(src, dst):
            async for msg in src:
                if msg.type == WSMsgType.BINARY:
                    await dst.send_bytes(msg.data)
                elif msg.type == WSMsgType.TEXT:
                    await dst.send_str(msg.data)
                else:
                    break

        tasks = [asyncio.ensure_future(pump(down, up)), asyncio.ensure_future(pump(up, down))]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in tasks:
            t.cancel()
    except Exception as e:
        log.info("sfu proxy: %s", type(e).__name__)
    finally:
        socks.discard(down)
        await up.close()
        await session.close()
        if not down.closed:
            await down.close()
    return down
