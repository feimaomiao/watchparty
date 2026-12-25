"""The relay probe: what a call routed through this server would feel like on a real link.

Calls go browser to browser (calls.py). Routing them through this server instead, over the one
HTTPS address every setup already has (Tailscale Serve, a reverse proxy, a Cloudflare Tunnel),
would make every setup the same with nothing to open or install. But that path carries only HTTP
and WebSockets, so the media would ride TCP, where one lost packet holds back everything behind it.
The chat socket's own round trip (chatRttMs) says that happens on some nights; it is sampled every
10 s, too coarse to judge a voice by.

So, before building any of it, measure: while /admin has the probe on, a caller's page opens a
WebSocket here beside its call and sends voice-sized packets at a voice's pace
(web/src/call/relay-probe.ts); each comes straight back, the page times them, and the numbers ride its
call-stats rows (relay*, calltel.py) next to the direct call's own round trip (rttMs) on the same
link at the same moment. A relayed pair's round trip would be about one caller's relayP50 plus the
other's.

Open to callers only: a ticket from the call-join (call-ok) is the socket's first frame. Bounded:
small frames, a frame rate, a few sockets.
"""

from __future__ import annotations

import asyncio
import secrets
import time

from aiohttp import WSMsgType, web

from watchparty import keys

PROBE_PATH = "/probe/ws"
PROBE_TICKET_TTL_S = 12 * 3600  # longer than a call; every call-ok hands out a new one
PROBE_TICKETS_PER_USER = 8
PROBE_HELLO_S = 5  # the ticket must come this soon
PROBE_FRAME_MAX = 1500  # bytes (the page sends 160)
PROBE_RATE = 120  # frames a second a socket gets back; more are dropped (the page sends 50)
PROBE_SOCKETS_MAX = 24
PROBE_SOCKETS_PER_USER = 3


class RelayProbe:
    """Tickets for the probe socket (who asked, until when) and how many sockets each user holds."""

    def __init__(self) -> None:
        self._tickets: dict[str, tuple[str, float]] = {}  # ticket -> (user, expires); oldest first
        self.open: dict[str, int] = {}  # user -> sockets open now

    def ticket(self, user: str, now: float | None = None) -> str:
        now = time.monotonic() if now is None else now
        for t in [t for t, (_, exp) in self._tickets.items() if exp <= now]:
            del self._tickets[t]
        mine = [t for t, (u, _) in self._tickets.items() if u == user]
        for t in mine[: max(0, len(mine) - PROBE_TICKETS_PER_USER + 1)]:
            del self._tickets[t]
        ticket = secrets.token_urlsafe(18)
        self._tickets[ticket] = (user, now + PROBE_TICKET_TTL_S)
        return ticket

    def user(self, ticket: object, now: float | None = None) -> str | None:
        """Whose ticket this is, or None (unknown, expired)."""
        now = time.monotonic() if now is None else now
        hit = self._tickets.get(ticket) if isinstance(ticket, str) else None
        return hit[0] if hit is not None and hit[1] > now else None


async def probe_ws(request: web.Request) -> web.StreamResponse:
    """GET /probe/ws (a WebSocket): first frame the ticket (text), then every binary frame comes straight back."""
    app = request.app
    probe, socks = app[keys.PROBE], app[keys.PROBE_SOCKS]
    if not app[keys.CONFIG].get("relayProbe"):
        return web.Response(status=404, text="relay probe off")
    if len(socks) >= PROBE_SOCKETS_MAX:
        return web.Response(status=503, text="relay probe busy")
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=PROBE_FRAME_MAX)
    await ws.prepare(request)
    socks.add(ws)
    user = None
    try:
        try:
            first = await asyncio.wait_for(ws.receive(), PROBE_HELLO_S)
        except asyncio.TimeoutError:
            first = None
        if first is not None and first.type == WSMsgType.TEXT:
            user = probe.user(first.data)
        if user is None or probe.open.get(user, 0) >= PROBE_SOCKETS_PER_USER:
            user = None
            await ws.close(code=4401, message=b"ticket")
            return ws
        probe.open[user] = probe.open.get(user, 0) + 1
        allowance, last = float(PROBE_RATE), time.monotonic()
        async for msg in ws:
            if msg.type != WSMsgType.BINARY:
                continue
            now = time.monotonic()
            allowance = min(PROBE_RATE, allowance + (now - last) * PROBE_RATE)
            last = now
            if allowance < 1:
                continue
            allowance -= 1
            await ws.send_bytes(msg.data)
    except Exception:
        pass  # (a socket that went away mid-send)
    finally:
        socks.discard(ws)
        if user is not None:
            left = probe.open.get(user, 1) - 1
            if left > 0:
                probe.open[user] = left
            else:
                probe.open.pop(user, None)
    return ws
