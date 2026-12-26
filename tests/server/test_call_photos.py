from __future__ import annotations

import asyncio
import base64
import json
from typing import TYPE_CHECKING

import pytest
import websockets
from helpers import until_mark
from test_call import A, B, C, _call_join, _join, _recv_type, _start, _state_where

from watchparty import keys
from watchparty.call import calls
from watchparty.messages import PhotoEndOut, PhotoNoOut, PhotoPartOut, PhotoReqOut

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection


@pytest.fixture(autouse=True)
def _quick_photo_rate(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(calls, "PHOTO_EVERY_S", 0.1)


async def _no_frame(
    ws: ClientConnection,
    types: tuple[str, ...],
    sender: ClientConnection,
) -> bool:
    return not [f for f in await until_mark(ws, sender) if f["type"] in types]


async def _room(url: str, *people: tuple[str, str, bool]) -> list[ClientConnection]:
    socks = []
    for user, cid, photos in people:
        ws = await websockets.connect(url)
        await _join(ws, "room:group0", user)
        await _call_join(ws, cid, photos=photos)
        socks.append(ws)
    want = len(people)
    await _state_where(socks[-1], lambda s: len(s["members"]) == want)
    return socks


def _req(to: str, rid: str = "ph-0001") -> str:
    return json.dumps({"type": "call-photo-req", "to": to, "rid": rid})


def test_roster_carries_photos_and_call_media_changes_it() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, False))
        st = await _state_where(a, lambda s: len(s["members"]) == 2)
        assert {m["user"]: m["photos"] for m in st["members"]} == {"Alice": True, "Bob": False}
        await b.send(json.dumps({"type": "call-media", "cam": True, "mic": True, "photos": True}))
        st = await _state_where(a, lambda s: all(m["photos"] for m in s["members"]))
        await b.send(json.dumps({"type": "call-media", "cam": False, "mic": True, "photos": False}))
        st = await _state_where(a, lambda s: not s["members"][1]["cam"])
        assert st["members"][1]["photos"] is False
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_request_needs_everyone_in_the_call() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b, c = await _room(url, ("Alice", A, True), ("Bob", B, True), ("Cara", C, False))
        await a.send(_req(B))
        no = await _recv_type(a, PhotoNoOut)
        assert no == {"type": "call-photo-no", "from": B, "rid": "ph-0001", "reason": "not-everyone"}
        assert await _no_frame(b, ("call-photo-req",), a)
        await c.send(json.dumps({"type": "call-media", "cam": False, "mic": True, "photos": True}))
        await _state_where(a, lambda s: all(m["photos"] for m in s["members"]))
        await a.send(_req(B, "ph-0002"))
        fwd = await _recv_type(b, PhotoReqOut)
        assert fwd == {"type": "call-photo-req", "from": A, "rid": "ph-0002", "user": "Alice", "nick": ""}
        assert await _no_frame(c, ("call-photo-req",), a)
        for ws in (a, b, c):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_photo_parts_relayed_in_order_to_the_requester_only() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b, c = await _room(url, ("Alice", A, True), ("Bob", B, True), ("Cara", C, True))
        await a.send(_req(B, "ph-r1"))
        await _recv_type(b, PhotoReqOut)
        jpeg = base64.b64encode(b"\xff\xd8" + bytes(range(256)) * 40 + b"\xff\xd9").decode()
        parts = [jpeg[i : i + 4096] for i in range(0, len(jpeg), 4096)]
        for i, d in enumerate(parts):
            await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-r1", "seq": i, "data": d}))
        await b.send(json.dumps({"type": "call-photo-end", "rid": "ph-r1", "w": 1920, "h": 1080}))
        got: list[str] = []
        while len(got) < len(parts):
            m = await _recv_type(a, PhotoPartOut)
            assert m["from"] == B and m["seq"] == len(got)
            got.append(m["data"])
        end = await _recv_type(a, PhotoEndOut)
        assert end == {"type": "call-photo-end", "from": B, "rid": "ph-r1", "w": 1920, "h": 1080}
        assert "".join(got) == jpeg
        assert await _no_frame(c, ("call-photo-part", "call-photo-end"), b)
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-r1", "seq": len(parts), "data": "AAAA"}))
        assert await _no_frame(a, ("call-photo-part",), b)
        for ws in (a, b, c):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_only_the_subject_answers_and_out_of_order_or_junk_aborts() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b, c = await _room(url, ("Alice", A, True), ("Bob", B, True), ("Cara", C, True))
        await a.send(_req(B, "ph-x1"))
        await _recv_type(b, PhotoReqOut)
        await c.send(json.dumps({"type": "call-photo-part", "rid": "ph-x1", "seq": 0, "data": "AAAA"}))
        await c.send(json.dumps({"type": "call-photo-part", "rid": "ph-zz", "seq": 0, "data": "AAAA"}))
        assert await _no_frame(a, ("call-photo-part", "call-photo-no"), c)
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-x1", "seq": 1, "data": "AAAA"}))
        no = await _recv_type(a, PhotoNoOut)
        assert (no["from"], no["reason"]) == (B, "garbled")
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(B, "ph-x2"))
        await _recv_type(b, PhotoReqOut)
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-x2", "seq": 0, "data": "<script>"}))
        assert (await _recv_type(a, PhotoNoOut))["reason"] == "garbled"
        for ws in (a, b, c):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_decline_is_relayed_and_requests_are_rate_limited(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, True))
        await a.send(_req(B, "ph-d1"))
        await _recv_type(b, PhotoReqOut)
        await b.send(json.dumps({"type": "call-photo-no", "rid": "ph-d1", "reason": "camera-off\n"}))
        assert await _recv_type(a, PhotoNoOut) == {
            "type": "call-photo-no",
            "from": B,
            "rid": "ph-d1",
            "reason": "camera-off",
        }
        await a.send(_req(B, "ph-d2"))
        assert (await _recv_type(a, PhotoNoOut))["reason"] == "slow-down"
        assert await _no_frame(b, ("call-photo-req",), a)
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(A, "ph-d3"))
        assert (await _recv_type(a, PhotoNoOut))["reason"] == "gone"
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_size_cap_and_expiry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(calls, "PHOTO_TOTAL_MAX", 8000)

    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, True))
        await a.send(_req(B, "ph-s1"))
        await _recv_type(b, PhotoReqOut)
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-s1", "seq": 0, "data": "A" * 6000}))
        await _recv_type(a, PhotoPartOut)
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-s1", "seq": 1, "data": "A" * 6000}))
        assert (await _recv_type(a, PhotoNoOut))["reason"] == "garbled"
        monkeypatch.setattr(calls, "PHOTO_TTL_S", 0.1)
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(B, "ph-s2"))
        await _recv_type(b, PhotoReqOut)
        await asyncio.sleep(0.2)
        await b.send(json.dumps({"type": "call-photo-end", "rid": "ph-s2", "w": 10, "h": 10}))
        assert await _no_frame(a, ("call-photo-end",), b)
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_pure_call_switches_everyone_and_resets_when_the_call_empties() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, False), ("Bob", B, False))
        watcher = await websockets.connect(url)
        await _join(watcher, "room:group0", "Dan")
        await a.send(json.dumps({"type": "call-pure", "on": True, "paused": True}))
        for ws in (b, watcher):
            st = await _state_where(ws, lambda s: s["pure"])
            assert (st["pure"], st["pureBy"], st["purePaused"]) == (True, "Alice", True)
        await watcher.send(json.dumps({"type": "call-pure", "on": False}))
        assert await _no_frame(b, ("call-state",), watcher)
        late = await websockets.connect(url)
        assert (await _join(late, "room:group0", "Eve"))["call"]["pure"] is True
        await b.send(json.dumps({"type": "call-pure", "on": False, "paused": True}))
        st = await _state_where(a, lambda s: not s["pure"] and bool(s["pureBy"]))
        assert (st["pureBy"], st["purePaused"]) == ("Bob", False)
        await b.send(json.dumps({"type": "call-pure", "on": True}))
        await _state_where(a, lambda s: s["pure"])
        for ws in (a, b):
            await ws.send(json.dumps({"type": "call-leave"}))
        st = await _state_where(watcher, lambda s: not s["members"])
        assert (st["pure"], st["pureBy"]) == (False, "")
        for ws in (a, b, watcher, late):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_pure_call_of_one_ends_with_the_page_they_reloaded() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        a = await websockets.connect(url)
        await _join(a, "room:group0", "Alice")
        await _call_join(a, A)
        await a.send(json.dumps({"type": "call-pure", "on": True}))
        await _state_where(a, lambda s: s["pure"])
        await a.close(code=1001)
        room = app[keys.HUB].rooms["room:group0"]
        while not room.call[A]["grace"]:
            await asyncio.sleep(0.01)
        async with websockets.connect(url) as again:
            await _join(again, "room:group0", "Alice")
            await _call_join(again, B)
            st = await _state_where(again, lambda s: [m["id"] for m in s["members"]] == [B])
            assert st["pure"] is False
            assert app[keys.HUB].calllog.live["room:group0"]["peak"] == 1
        await runner.cleanup()

    asyncio.run(scenario())


def test_pure_call_survives_a_server_restart_via_the_first_resume() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a, A, pure=True)
            st = await _state_where(b, lambda s: len(s["members"]) == 1)
            assert st["pure"] is False
            await a.send(json.dumps({"type": "call-leave"}))
            st = await _state_where(b, lambda s: not s["members"])
            assert st["pure"] is False
            await _call_join(a, A, pure=True, resume=True)
            st = await _state_where(b, lambda s: len(s["members"]) == 1)
            assert (st["pure"], st["pureBy"]) == (True, "")
        await runner.cleanup()

    asyncio.run(scenario())


def test_p2p_flag_is_forwarded_and_a_p2p_end_closes_the_request() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, True))
        await a.send(json.dumps({"type": "call-photo-req", "to": B, "rid": "ph-p1", "p2p": True}))
        m = await _recv_type(b, PhotoReqOut)
        assert m["p2p"] is True and m["from"] == A
        await b.send(json.dumps({"type": "call-photo-end", "rid": "ph-p1", "w": 1920, "h": 1080, "p2p": True}))
        m = await _recv_type(a, PhotoEndOut)
        assert m == {"type": "call-photo-end", "from": B, "rid": "ph-p1", "w": 1920, "h": 1080, "p2p": True}
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-p1", "seq": 0, "data": "AAAA"}))
        assert await _no_frame(a, ("call-photo-part",), b)
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(B, "ph-p2"))
        m = await _recv_type(b, PhotoReqOut)
        assert "p2p" not in m
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())
