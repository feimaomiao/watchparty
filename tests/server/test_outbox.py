"""Per-connection send queues (review 2026-10-10 #4).

A socket that reads slowly, or not at all, must delay only its own frames: never the sender's read loop, never the
rest of the room.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import socket
import struct
import time
from typing import TYPE_CHECKING, NotRequired, TypedDict

import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, scratch_path, serve
from helpers import join as _join

from watchparty import keys
from watchparty.app import create_app
from watchparty.call import calls
from watchparty.chat import hub

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection


class Count(TypedDict):
    """The chat messages a socket got, and when the last one came."""

    n: int
    last: NotRequired[float]


def _mask_frame(payload: bytes, opcode: int = 0x1) -> bytes:
    hdr = bytes([0x80 | opcode])
    n = len(payload)
    if n < 126:
        hdr += bytes([0x80 | n])
    elif n < 65536:
        hdr += bytes([0x80 | 126]) + struct.pack("!H", n)
    else:
        hdr += bytes([0x80 | 127]) + struct.pack("!Q", n)
    key = os.urandom(4)
    return hdr + key + bytes(b ^ key[i % 4] for i, b in enumerate(payload))


def _stuck_client(port: int, group: str, user: str) -> socket.socket:
    """A raw WebSocket that says hello and then never reads again (a frozen tab, a wedged proxy)."""
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
    s.connect(("127.0.0.1", port))
    key = base64.b64encode(os.urandom(16)).decode()
    s.sendall(
        (
            "GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n" % key
        ).encode()
    )
    buf = b""
    while b"\r\n\r\n" not in buf:
        buf += s.recv(1)
    s.sendall(_mask_frame(json.dumps({"type": "hello", "groupId": group, "user": user}).encode()))
    return s


async def _start() -> tuple[web.AppRunner, str, int, web.Application]:
    app = create_app(default_cfg(), scratch_path(), "")
    runner, base = await serve(app)
    port = int(base.rsplit(":", 1)[1])
    return runner, chat_ws(base), port, app


async def _count_msgs(ws: ClientConnection, want: int, out: Count) -> None:
    while out["n"] < want:
        m = json.loads(await ws.recv())
        if m["type"] == "msg":
            out["n"] += 1
            out["last"] = time.monotonic()


def test_a_socket_that_stops_reading_does_not_stall_the_room() -> None:
    async def scenario() -> None:
        runner, url, port, app = await _start()
        stuck = await asyncio.to_thread(_stuck_client, port, "room:group1", "Frozen")
        try:
            async with websockets.connect(url, max_queue=None) as a, websockets.connect(url, max_queue=None) as b:
                await _join(a, "room:group1", "Alice")
                await _join(b, "room:group1", "Bob")
                await asyncio.sleep(0.2)
                n = 1500  # ~3 MB to the frozen socket: far past its buffers
                got_a, got_b = Count(n=0), Count(n=0)
                ta = asyncio.create_task(_count_msgs(a, n, got_a))
                tb = asyncio.create_task(_count_msgs(b, n, got_b))
                text = "x" * 1990
                t0 = time.monotonic()
                for _ in range(n):
                    await a.send(json.dumps({"type": "msg", "text": text}))
                await asyncio.wait_for(asyncio.gather(ta, tb), timeout=10)
                assert got_b["n"] == n and got_b["last"] - t0 < 10
        finally:
            stuck.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_socket_past_its_send_cap_is_dropped_and_cleaned_up(monkeypatch: pytest.MonkeyPatch) -> None:
    # a cap well above what a reading socket ever holds mid-burst (one read stretch, ~64 KB)
    monkeypatch.setattr(hub, "OUTBOX_MAX_BYTES", 1_000_000)

    async def scenario() -> None:
        runner, url, port, app = await _start()
        stuck = await asyncio.to_thread(_stuck_client, port, "room:group1", "Frozen")
        try:
            async with websockets.connect(url, max_queue=None) as a:
                await _join(a, "room:group1", "Alice")
                await asyncio.sleep(0.2)
                room = app[keys.HUB].rooms["room:group1"]
                assert sorted(r["user"] for r in room.clients.values()) == ["Alice", "Frozen"]
                got = Count(n=0)
                reader = asyncio.create_task(_count_msgs(a, 10**9, got))
                # ~4 MB for the frozen socket, paced: the test's client shares the server's event
                # loop, and an unpaced burst piles up in Alice's queue before her reader runs
                for i in range(2000):
                    await a.send(json.dumps({"type": "msg", "text": "y" * 1990}))
                    if i % 20 == 19:
                        await asyncio.sleep(0.005)
                for _ in range(50):
                    await asyncio.sleep(0.1)
                    if [r["user"] for r in room.clients.values()] == ["Alice"]:
                        break
                assert [r["user"] for r in room.clients.values()] == ["Alice"]
                assert app[keys.HUB]._present(room) == ["Alice"]
                reader.cancel()
        finally:
            stuck.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_send_cap_holds_every_photo_a_viewer_may_have_open() -> None:
    # A slow viewer with PHOTO_OPEN_MAX whole photos in flight must not be cut off for it.
    assert hub.OUTBOX_MAX_BYTES > calls.PHOTO_OPEN_MAX * calls.PHOTO_TOTAL_MAX + 2 * calls.PHOTO_PART_MAX
