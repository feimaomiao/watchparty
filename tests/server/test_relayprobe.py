"""The relay probe (relayprobe.py).

While /admin has it on, call-ok hands each caller a ticket, and a socket that shows one gets every binary
frame straight back. Off: nothing is offered and the socket is a 404. Bounded: frame size, frames a second,
sockets per user and in all.
"""

from __future__ import annotations

import asyncio
import json
import struct
from typing import TYPE_CHECKING

import pytest
import websockets
from aiohttp import web
from helpers import call_join, chat_ws, checked_cfg, http, join, scratch_path, serve

from watchparty import keys
from watchparty.app import create_app
from watchparty.call import relayprobe
from watchparty.call.relayprobe import RelayProbe

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

A, B = "call-aaaa1111", "call-bbbb2222"


async def _start(**settings: object) -> tuple[web.Application, web.AppRunner, str]:
    app = create_app(checked_cfg(settings), scratch_path(), "pw")
    runner, base = await serve(app)
    return app, runner, base


def _probe(base: str) -> str:
    return base.replace("http://", "ws://", 1) + relayprobe.PROBE_PATH


def _frame(n: int) -> bytes:
    return struct.pack(">Id", n, 1234.5) + bytes(148)  # what web/src/call/probe-worker.ts sends: 160 bytes


async def _closed_with(ws: ClientConnection) -> int | None:
    try:
        while True:
            await asyncio.wait_for(ws.recv(), timeout=3)
    except websockets.ConnectionClosed:
        return ws.close_code


def test_call_ok_offers_the_probe_only_while_admin_has_it_on() -> None:
    async def scenario() -> None:
        app, runner, base = await _start()  # off by default
        async with websockets.connect(chat_ws(base)) as a, websockets.connect(chat_ws(base)) as b:
            await join(a, "room:group0", "Alice")
            await join(b, "room:group0", "Bob")
            assert "probe" not in await call_join(a, A)
            # switched on in /admin (a Save): the next call-ok carries it, no restart
            loop = asyncio.get_running_loop()
            hdr = {"Authorization": "Basic YWRtaW46cHc=", "Content-Type": "application/json"}
            body = json.dumps({"relayProbe": True}).encode()
            assert (await loop.run_in_executor(None, lambda: http(base + "/admin", body, hdr, "POST")))[0] == 200
            ok = await call_join(b, B)
            assert ok["probe"]["path"] == "/probe/ws" and len(ok["probe"]["ticket"]) >= 20
            assert app[keys.PROBE].user(ok["probe"]["ticket"]) == "Bob"
            again = await call_join(b, B)  # a resume gets a fresh one; the older still works
            assert again["probe"]["ticket"] != ok["probe"]["ticket"]
            assert app[keys.PROBE].user(ok["probe"]["ticket"]) == "Bob"
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_ticket_holders_binary_frames_come_straight_back() -> None:
    async def scenario() -> None:
        app, runner, base = await _start(relayProbe=True)
        async with websockets.connect(_probe(base)) as ws:
            await ws.send(app[keys.PROBE].ticket("Alice"))
            for n in (1, 2, 3):
                await ws.send(_frame(n))
            await ws.send("not a packet")  # (text after the ticket is ignored)
            await ws.send(_frame(4))
            got = [await asyncio.wait_for(ws.recv(), timeout=2) for _ in range(4)]
            assert got == [_frame(n) for n in (1, 2, 3, 4)]  # the same bytes, in order
            assert app[keys.PROBE].open == {"Alice": 1} and len(app[keys.PROBE_SOCKS]) == 1
        await asyncio.sleep(0.05)
        assert app[keys.PROBE].open == {} and not app[keys.PROBE_SOCKS]
        await runner.cleanup()

    asyncio.run(scenario())


def test_without_a_ticket_nothing_comes_back(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(relayprobe, "PROBE_HELLO_S", 0.2)

    async def scenario() -> None:
        app, runner, base = await _start(relayProbe=True)
        for first in ("made-up-ticket", _frame(1), None):  # a wrong one, packets at once, silence
            async with websockets.connect(_probe(base)) as ws:
                if first is not None:
                    await ws.send(first)
                    await ws.send(_frame(2))
                assert await _closed_with(ws) == 4401
        assert app[keys.PROBE].open == {} and not app[keys.PROBE_SOCKS]
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_socket_is_a_404_while_the_probe_is_off() -> None:
    async def scenario() -> None:
        app, runner, base = await _start()
        ticket = app[keys.PROBE].ticket("Alice")  # (one from before it was switched off)
        with pytest.raises(websockets.InvalidStatus) as e:
            async with websockets.connect(_probe(base)) as ws:
                await ws.send(ticket)
        assert e.value.response.status_code == 404
        await runner.cleanup()

    asyncio.run(scenario())


def test_frames_past_the_rate_are_dropped_not_queued(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(relayprobe, "PROBE_RATE", 10)

    async def scenario() -> None:
        app, runner, base = await _start(relayProbe=True)
        async with websockets.connect(_probe(base)) as ws:
            await ws.send(app[keys.PROBE].ticket("Alice"))
            for n in range(1, 41):  # 40 at once: 4 seconds' worth
                await ws.send(_frame(n))
            await asyncio.sleep(0.5)
            await ws.send(_frame(99))  # (half a second later there is room again)
            got = []
            while not got or got[-1] != 99:
                frame = await asyncio.wait_for(ws.recv(), timeout=2)
                assert isinstance(frame, bytes)
                got.append(struct.unpack(">I", frame[:4])[0])
            assert got[:10] == list(range(1, 11))  # the first second's worth
            assert len(got) < 20  # the rest of the burst was dropped
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_user_holds_a_few_sockets_and_the_server_a_few_more(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(relayprobe, "PROBE_SOCKETS_PER_USER", 1)
    monkeypatch.setattr(relayprobe, "PROBE_SOCKETS_MAX", 2)

    async def scenario() -> None:
        app, runner, base = await _start(relayProbe=True)
        probe = app[keys.PROBE]
        async with websockets.connect(_probe(base)) as a1:
            await a1.send(probe.ticket("Alice"))
            await a1.send(_frame(1))
            assert await asyncio.wait_for(a1.recv(), timeout=2) == _frame(1)
            async with websockets.connect(_probe(base)) as a2:  # the same user's second
                await a2.send(probe.ticket("Alice"))
                assert await _closed_with(a2) == 4401
            async with websockets.connect(_probe(base)) as b1:
                await b1.send(probe.ticket("Bob"))
                await b1.send(_frame(2))
                assert await asyncio.wait_for(b1.recv(), timeout=2) == _frame(2)
                with pytest.raises(websockets.InvalidStatus) as e:  # the server's third
                    async with websockets.connect(_probe(base)):
                        pass
                assert e.value.response.status_code == 503
        await asyncio.sleep(0.05)
        async with websockets.connect(_probe(base)) as a3:  # Alice's first one closed: room again
            await a3.send(probe.ticket("Alice"))
            await a3.send(_frame(3))
            assert await asyncio.wait_for(a3.recv(), timeout=2) == _frame(3)
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_frame_bigger_than_a_packet_ends_the_socket() -> None:
    async def scenario() -> None:
        app, runner, base = await _start(relayProbe=True)
        async with websockets.connect(_probe(base)) as ws:
            await ws.send(app[keys.PROBE].ticket("Alice"))
            await ws.send(bytes(relayprobe.PROBE_FRAME_MAX + 1))
            assert await _closed_with(ws) == 1009  # (message too big)
        await asyncio.sleep(0.05)
        assert app[keys.PROBE].open == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_shutdown_closes_open_probe_sockets() -> None:
    async def scenario() -> None:
        app, runner, base = await _start(relayProbe=True)
        ws = await websockets.connect(_probe(base))
        await ws.send(app[keys.PROBE].ticket("Alice"))
        await ws.send(_frame(1))
        await asyncio.wait_for(ws.recv(), timeout=2)
        await asyncio.wait_for(runner.cleanup(), timeout=5)  # (would wait on the open socket)
        assert await _closed_with(ws) is not None

    asyncio.run(scenario())


def test_tickets_expire_and_each_user_keeps_a_few() -> None:
    p = RelayProbe()
    first = p.ticket("Alice", now=0)
    assert p.user(first, now=1) == "Alice"
    assert p.user(first, now=relayprobe.PROBE_TICKET_TTL_S + 1) is None
    assert p.user("nope", now=1) is None and p.user(None, now=1) is None and p.user(7, now=1) is None
    mine = [p.ticket("Alice", now=10 + i) for i in range(relayprobe.PROBE_TICKETS_PER_USER + 2)]
    bobs = p.ticket("Bob", now=20)
    assert p.user(first, now=30) is None and p.user(mine[0], now=30) is None  # her oldest made room
    assert p.user(mine[-1], now=30) == "Alice" and p.user(bobs, now=30) == "Bob"
    p.ticket("Cara", now=20 + relayprobe.PROBE_TICKET_TTL_S)  # (expired ones are swept as new ones are made)
    assert len(p._tickets) == 1
