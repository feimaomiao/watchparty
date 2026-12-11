"""Call photos (spec 2026-10-10 §3): the roster carries each member's `photos` setting; a photo
request reaches its subject only when EVERYONE in the call has it on, and the subject's still is
relayed (never stored) to the requester alone: in order, size-capped, only for a request the
server forwarded, only from that request's subject."""

import asyncio
import base64
import json
import pytest
import websockets
from test_call import _start, _join, _call_join, _recv_type, _state_where, A, B, C
from watchparty.call import calls


@pytest.fixture(autouse=True)
def _quick_photo_rate(monkeypatch):
    # one request per photographer every 2 s: the tests wait out the limit between requests
    monkeypatch.setattr(calls, "PHOTO_EVERY_S", 0.5)


async def _no_frame(ws, types, timeout=0.3):
    """True when no frame of these types arrives within timeout."""
    try:
        while True:
            m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
            if m["type"] in types:
                return False
    except asyncio.TimeoutError:
        return True


async def _room(url, *people):
    """Connect, say hello and join the call: [(ws, user, call id, photos)] -> sockets."""
    socks = []
    for user, cid, photos in people:
        ws = await websockets.connect(url)
        await _join(ws, "room:group0", user)
        await _call_join(ws, cid, photos=photos)
        socks.append(ws)
    want = len(people)
    await _state_where(socks[-1], lambda s: len(s["members"]) == want)
    return socks


def _req(to, rid="ph-0001"):
    return json.dumps({"type": "call-photo-req", "to": to, "rid": rid})


def test_roster_carries_photos_and_call_media_changes_it():
    async def scenario():
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, False))
        st = await _state_where(a, lambda s: len(s["members"]) == 2)
        assert {m["user"]: m["photos"] for m in st["members"]} == {"Alice": True, "Bob": False}
        await b.send(json.dumps({"type": "call-media", "cam": True, "mic": True, "photos": True}))
        st = await _state_where(a, lambda s: all(m["photos"] for m in s["members"]))
        # an old client's call-media (no photos field) leaves the setting alone
        await b.send(json.dumps({"type": "call-media", "cam": False, "mic": True}))
        st = await _state_where(a, lambda s: not s["members"][1]["cam"])
        assert st["members"][1]["photos"] is True
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_request_needs_everyone_in_the_call():
    async def scenario():
        runner, url, _ = await _start()
        # Cara (photos off) is in the call too: Alice may not photograph Bob even though both allow it
        a, b, c = await _room(url, ("Alice", A, True), ("Bob", B, True), ("Cara", C, False))
        await a.send(_req(B))
        no = await _recv_type(a, "call-photo-no")
        assert no == {"type": "call-photo-no", "from": B, "rid": "ph-0001", "reason": "not-everyone"}
        assert await _no_frame(b, ("call-photo-req",))
        # Cara turns it on: now the request goes through, to Bob only, with Alice's server-stamped name
        await c.send(json.dumps({"type": "call-media", "cam": False, "mic": True, "photos": True}))
        await _state_where(a, lambda s: all(m["photos"] for m in s["members"]))
        await a.send(_req(B, "ph-0002"))
        fwd = await _recv_type(b, "call-photo-req")
        assert fwd == {"type": "call-photo-req", "from": A, "rid": "ph-0002", "user": "Alice", "nick": ""}
        assert await _no_frame(c, ("call-photo-req",))
        for ws in (a, b, c):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_photo_parts_relayed_in_order_to_the_requester_only():
    async def scenario():
        runner, url, _ = await _start()
        a, b, c = await _room(url, ("Alice", A, True), ("Bob", B, True), ("Cara", C, True))
        await a.send(_req(B, "ph-r1"))
        await _recv_type(b, "call-photo-req")
        jpeg = base64.b64encode(b"\xff\xd8" + bytes(range(256)) * 40 + b"\xff\xd9").decode()
        parts = [jpeg[i : i + 4096] for i in range(0, len(jpeg), 4096)]
        for i, d in enumerate(parts):
            await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-r1", "seq": i, "data": d}))
        await b.send(json.dumps({"type": "call-photo-end", "rid": "ph-r1", "w": 1920, "h": 1080}))
        got = []
        while True:
            m = await _recv_type(a, ("call-photo-part" if len(got) < len(parts) else "call-photo-end"))
            if m["type"] == "call-photo-end":
                assert m == {"type": "call-photo-end", "from": B, "rid": "ph-r1", "w": 1920, "h": 1080}
                break
            assert m["from"] == B and m["seq"] == len(got)
            got.append(m["data"])
        assert "".join(got) == jpeg
        assert await _no_frame(c, ("call-photo-part", "call-photo-end"))
        # the request is closed: a late part is dropped
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-r1", "seq": len(parts), "data": "AAAA"}))
        assert await _no_frame(a, ("call-photo-part",))
        for ws in (a, b, c):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_only_the_subject_answers_and_out_of_order_or_junk_aborts():
    async def scenario():
        runner, url, _ = await _start()
        a, b, c = await _room(url, ("Alice", A, True), ("Bob", B, True), ("Cara", C, True))
        await a.send(_req(B, "ph-x1"))
        await _recv_type(b, "call-photo-req")
        # Cara can't answer a request made of Bob, and nobody can push a photo nobody asked for
        await c.send(json.dumps({"type": "call-photo-part", "rid": "ph-x1", "seq": 0, "data": "AAAA"}))
        await c.send(json.dumps({"type": "call-photo-part", "rid": "ph-zz", "seq": 0, "data": "AAAA"}))
        assert await _no_frame(a, ("call-photo-part", "call-photo-no"))
        # a part out of sequence closes the request, and the photographer is told
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-x1", "seq": 1, "data": "AAAA"}))
        no = await _recv_type(a, "call-photo-no")
        assert (no["from"], no["reason"]) == (B, "garbled")
        # not base64 (the relay is not a general-purpose pipe)
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(B, "ph-x2"))
        await _recv_type(b, "call-photo-req")
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-x2", "seq": 0, "data": "<script>"}))
        assert (await _recv_type(a, "call-photo-no"))["reason"] == "garbled"
        for ws in (a, b, c):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_decline_is_relayed_and_requests_are_rate_limited(monkeypatch):
    async def scenario():
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, True))
        await a.send(_req(B, "ph-d1"))
        await _recv_type(b, "call-photo-req")
        await b.send(json.dumps({"type": "call-photo-no", "rid": "ph-d1", "reason": "camera-off\n"}))
        assert await _recv_type(a, "call-photo-no") == {
            "type": "call-photo-no",
            "from": B,
            "rid": "ph-d1",
            "reason": "camera-off",
        }
        # a second request straight away is refused without bothering Bob
        await a.send(_req(B, "ph-d2"))
        assert (await _recv_type(a, "call-photo-no"))["reason"] == "slow-down"
        assert await _no_frame(b, ("call-photo-req",))
        # not yourself, not someone outside the call
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(A, "ph-d3"))
        assert (await _recv_type(a, "call-photo-no"))["reason"] == "gone"
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_size_cap_and_expiry(monkeypatch):
    monkeypatch.setattr(calls, "PHOTO_TOTAL_MAX", 8000)

    async def scenario():
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, True))
        await a.send(_req(B, "ph-s1"))
        await _recv_type(b, "call-photo-req")
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-s1", "seq": 0, "data": "A" * 6000}))
        await _recv_type(a, "call-photo-part")
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-s1", "seq": 1, "data": "A" * 6000}))
        assert (await _recv_type(a, "call-photo-no"))["reason"] == "garbled"
        # an open request with no progress expires: a late answer goes nowhere
        monkeypatch.setattr(calls, "PHOTO_TTL_S", 0.2)
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(B, "ph-s2"))
        await _recv_type(b, "call-photo-req")
        await asyncio.sleep(0.4)
        await b.send(json.dumps({"type": "call-photo-end", "rid": "ph-s2", "w": 10, "h": 10}))
        assert await _no_frame(a, ("call-photo-end",))
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())


# ---- pure call is the whole call's mode (user, 10-10: one switches, everyone switches) ----
def test_pure_call_switches_everyone_and_resets_when_the_call_empties():
    async def scenario():
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, False), ("Bob", B, False))
        watcher = await websockets.connect(url)  # in the room, not in the call
        await _join(watcher, "room:group0", "Dan")
        await a.send(json.dumps({"type": "call-pure", "on": True, "paused": True}))
        for ws in (b, watcher):  # everyone hears it, call or not
            st = await _state_where(ws, lambda s: s["pure"])
            assert (st["pure"], st["pureBy"], st["purePaused"]) == (True, "Alice", True)
        # someone outside the call can't switch it
        await watcher.send(json.dumps({"type": "call-pure", "on": False}))
        assert await _no_frame(b, ("call-state",))
        # a newcomer gets it in joined
        late = await websockets.connect(url)
        assert (await _join(late, "room:group0", "Eve"))["call"]["pure"] is True
        # anyone in the call turns it off for everyone (paused is only ever said for "on")
        await b.send(json.dumps({"type": "call-pure", "on": False, "paused": True}))
        st = await _state_where(a, lambda s: not s["pure"] and s["pureBy"])  # (older states may be queued)
        assert (st["pureBy"], st["purePaused"]) == ("Bob", False)
        # on again, then everyone leaves: the next call starts without it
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


def test_pure_call_survives_a_server_restart_via_the_first_resume():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            # a fresh join never turns it on, whatever it claims
            await _call_join(a, A, pure=True)
            st = await _state_where(b, lambda s: len(s["members"]) == 1)
            assert st["pure"] is False
            # a resume into an empty call (what every client sends after a restart) restores it,
            # silently: `resume` from today's pages, `mode` from a tab open since before 2026-12-10
            for marker in ({"resume": True}, {"mode": "mesh"}):
                await a.send(json.dumps({"type": "call-leave"}))
                st = await _state_where(b, lambda s: not s["members"])
                assert st["pure"] is False
                await _call_join(a, A, pure=True, **marker)
                st = await _state_where(b, lambda s: len(s["members"]) == 1)
                assert (st["pure"], st["pureBy"]) == (True, "")
        await runner.cleanup()

    asyncio.run(scenario())


def test_p2p_flag_is_forwarded_and_a_p2p_end_closes_the_request():
    async def scenario():
        runner, url, _ = await _start()
        a, b = await _room(url, ("Alice", A, True), ("Bob", B, True))
        await a.send(json.dumps({"type": "call-photo-req", "to": B, "rid": "ph-p1", "p2p": True}))
        m = await _recv_type(b, "call-photo-req")
        assert m["p2p"] is True and m["from"] == A
        await b.send(json.dumps({"type": "call-photo-end", "rid": "ph-p1", "w": 1920, "h": 1080, "p2p": True}))
        m = await _recv_type(a, "call-photo-end")
        assert m == {"type": "call-photo-end", "from": B, "rid": "ph-p1", "w": 1920, "h": 1080, "p2p": True}
        # closed: the same id can't carry parts any more
        await b.send(json.dumps({"type": "call-photo-part", "rid": "ph-p1", "seq": 0, "data": "AAAA"}))
        assert await _no_frame(a, ("call-photo-part",))
        # without the flag (an older requester): none forwarded
        await asyncio.sleep(calls.PHOTO_EVERY_S + 0.1)
        await a.send(_req(B, "ph-p2"))
        m = await _recv_type(b, "call-photo-req")
        assert "p2p" not in m
        for ws in (a, b):
            await ws.close()
        await runner.cleanup()

    asyncio.run(scenario())
