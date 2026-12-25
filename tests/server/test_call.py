"""Voice/video call signaling relay (plan 2026-09-27, Task 3).

The server only introduces peers: a per-room call roster keyed by connection id, and rtc frames relayed to
exactly one target. Media never touches it.
"""

from __future__ import annotations

import asyncio
import json
from typing import TYPE_CHECKING, cast

import pytest
import websockets
from aiohttp import web
from helpers import (
    call_join as _call_join,
)
from helpers import (
    chat_ws,
    default_cfg,
    scratch_path,
    serve,
    try_call_join,
)
from helpers import (
    join as _join,
)
from helpers import (
    recv_type as _recv_type,
)
from helpers import (
    state_where as _state_where,
)

from watchparty import keys
from watchparty.app import create_app
from watchparty.call import calls
from watchparty.messages import CallStateOut, RtcOut

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

    from watchparty.config import Config
    from watchparty.messages import ServerMessage


async def _start(cfg: Config | None = None) -> tuple[web.AppRunner, str, web.Application]:
    cfg = cfg if cfg is not None else default_cfg()
    app = create_app(cfg, scratch_path(), "")
    runner, base = await serve(app)
    return runner, chat_ws(base), app


async def _frames_until_marker(ws: ClientConnection, marker: str) -> list[ServerMessage]:
    """Every frame up to (not including) the chat msg whose text == marker."""
    out: list[ServerMessage] = []
    while True:
        m: ServerMessage = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] == "msg" and m["text"] == marker:
            return out
        out.append(m)


def _rtc(to: str, kind: str = "offer", data: dict[str, str] | None = None) -> str:
    return json.dumps({"type": "rtc", "to": to, "kind": kind, "data": data or {"sdp": "v=0"}})


A, B, C, D = "call-aaaa1111", "call-bbbb2222", "call-cccc3333", "call-dddd4444"
DEFAULT_ICE = [{"urls": ["stun:stun.cloudflare.com:3478"]}]


def test_join_ok_peers_and_state_reaches_non_members() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b, websockets.connect(url) as c:
            ja = await _join(a, "room:group0", "Alice")
            assert ja["call"] == {"members": [], "pure": False, "pureBy": "", "purePaused": False}
            await _join(b, "room:group0", "Bob")
            await _join(c, "room:group0", "Cara")
            assert (await _call_join(a, A))["peers"] == []
            ok = await _call_join(b, B)
            # a plain install: the built-in STUN server, so the pair connects off a tailnet too
            assert ok == {"type": "call-ok", "id": B, "peers": [A], "ice": DEFAULT_ICE}
            st = await _state_where(c, lambda s: len(s["members"]) == 2)
            assert [m["id"] for m in st["members"]] == [A, B]
            assert {m["user"] for m in st["members"]} == {"Alice", "Bob"}
            assert all(m["grace"] is False for m in st["members"])
            async with websockets.connect(url) as d:  # late joiner sees the live call
                jd = await _join(d, "room:group0", "Dan")
                assert [m["id"] for m in jd["call"]["members"]] == [A, B]
        await runner.cleanup()

    asyncio.run(scenario())


def test_bad_ids_are_refused() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            for bad in (
                None,
                "",
                "short",
                "x" * 65,
                "has space!",
                12345678,
                "hasOwnProperty",
                "constructor",
                "toLocaleString",
            ):  # no "-": a JS built-in
                r = await try_call_join(a, cast("str", bad))
                assert r == {"type": "call-error", "reason": "bad-id"}, bad
            assert app[keys.HUB].rooms["room:group0"].call == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_call_join_is_idempotent_and_one_entry_per_socket() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            await _call_join(a, A)
            again = await _call_join(a, A)
            assert again["type"] == "call-ok" and again["peers"] == []
            await _call_join(a, B)  # same socket, new id: replaces
            assert list(app[keys.HUB].rooms["room:group0"].call) == [B]
        await runner.cleanup()

    asyncio.run(scenario())


def test_rtc_goes_only_to_target_with_server_stamped_from() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b, websockets.connect(url) as c:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _join(c, "room:group0", "Cara")
            await _call_join(a, A)
            await _call_join(b, B)
            await _call_join(c, C)
            await a.send(
                json.dumps({"type": "rtc", "to": B, "kind": "offer", "data": {"sdp": "v=0"}, "from": C})
            )  # forged from
            got = await _recv_type(b, RtcOut)
            assert got == {"type": "rtc", "from": A, "kind": "offer", "data": {"sdp": "v=0"}}
            await a.send(json.dumps({"type": "msg", "text": "mark"}))
            assert not [f for f in await _frames_until_marker(c, "mark") if f["type"] == "rtc"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_rtc_dropped_for_non_members_bad_kind_and_oversize() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b, websockets.connect(url) as c:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _join(c, "room:group0", "Cara")
            await _call_join(a, A)
            await _call_join(b, B)  # Cara is NOT in the call
            await c.send(_rtc(B))  # non-member sender
            await a.send(_rtc(C))  # non-member target
            await a.send(_rtc(A))  # to self
            await a.send(_rtc(B, kind="evil"))  # kind outside the whitelist
            await a.send(_rtc(B, data={"sdp": "x" * calls.RTC_MAX_BYTES}))  # oversize
            await a.send(json.dumps({"type": "msg", "text": "mark"}))
            assert not [f for f in await _frames_until_marker(b, "mark") if f["type"] == "rtc"]
            assert not [f for f in await _frames_until_marker(c, "mark") if f["type"] == "rtc"]
            await a.send(_rtc(B, kind="ice", data={"candidate": "c"}))  # socket survived
            got = await _recv_type(b, RtcOut)
            assert got["from"] == A and got["kind"] == "ice"
        await runner.cleanup()

    asyncio.run(scenario())


def test_no_participant_limit_and_two_tabs_are_two_members() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with (
            websockets.connect(url) as a1,
            websockets.connect(url) as a2,
            websockets.connect(url) as b,
            websockets.connect(url) as c,
        ):
            for ws, u in ((a1, "Alice"), (a2, "Alice"), (b, "Bob"), (c, "Cara")):
                await _join(ws, "room:group0", u)
            for ws, cid in ((a1, A), (a2, D), (b, B), (c, C)):
                assert (await _call_join(ws, cid))["type"] == "call-ok"
            assert list(app[keys.HUB].rooms["room:group0"].call) == [A, D, B, C]  # each tab its own peer
        await runner.cleanup()

    asyncio.run(scenario())


def test_call_media_updates_roster() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a, A)
            await a.send(json.dumps({"type": "call-media", "cam": 1, "mic": False}))
            st = await _state_where(b, lambda s: bool(s["members"]) and s["members"][0]["cam"] is True)
            assert st["members"][0] == {
                "id": A,
                "user": "Alice",
                "nick": "",
                "cam": True,
                "mic": False,
                "grace": False,
                "photos": False,
            }
        await runner.cleanup()

    asyncio.run(scenario())


def test_leave_removes_without_grace() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a, A)
            await _state_where(b, lambda s: len(s["members"]) == 1)
            await a.send(json.dumps({"type": "call-leave"}))
            await _state_where(b, lambda s: s["members"] == [])
        await runner.cleanup()

    asyncio.run(scenario())


def test_disconnect_graces_holds_slot_then_rejoin_takes_it_over() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as b, websockets.connect(url) as c:
            a = await websockets.connect(url)
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _join(c, "room:group0", "Cara")
            await _call_join(a, A)
            await _call_join(b, B)
            await a.close()  # chat-socket blip
            st = await _state_where(b, lambda s: any(m["grace"] for m in s["members"]))
            assert (st["members"][0]["id"], st["members"][0]["grace"]) == (A, True)
            assert [m["id"] for m in st["members"]] == [A, B]  # grace keeps A's entry (and its place)
            async with websockets.connect(url) as a2:
                await _join(a2, "room:group0", "Alice")
                ok = await _call_join(a2, A)
                assert ok == {"type": "call-ok", "id": A, "peers": [B], "ice": DEFAULT_ICE}
                st = await _state_where(b, lambda s: not any(m["grace"] for m in s["members"]))
                assert [m["id"] for m in st["members"]] == [A, B]  # same place, no duplicate
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_page_that_is_gone_leaves_soon(monkeypatch: pytest.MonkeyPatch) -> None:
    # Firefox closes a page's socket (1001) before the page can say goodbye: a reload, another address.
    monkeypatch.setattr(calls, "AWAY_GRACE_S", 0.2)

    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as b:
            a = await websockets.connect(url)
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a, A)
            await _call_join(b, B)
            await a.close(code=1001)
            await _state_where(b, lambda s: any(m["grace"] for m in s["members"]))
            st = await _recv_type(b, CallStateOut)
            assert [m["id"] for m in st["members"]] == [B]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_reloaded_page_takes_the_place_of_the_one_before() -> None:
    PHONE, AGAIN = C, D

    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as b, websockets.connect(url) as phone:
            a = await websockets.connect(url)
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _join(phone, "room:group0", "Alice")
            await _call_join(a, A)
            await _call_join(b, B)
            await _call_join(phone, PHONE)
            await a.close(code=1001)
            await _state_where(b, lambda s: any(m["grace"] for m in s["members"]))
            async with websockets.connect(url) as again:
                await _join(again, "room:group0", "Alice")
                await _call_join(again, AGAIN)
                assert list(app[keys.HUB].rooms["room:group0"].call) == [B, PHONE, AGAIN]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_proxy_that_restarts_costs_nobody_the_call() -> None:
    # Caddy closes every socket with 1001 when its settings change; the pages come back with the ids they had.
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as b:
            a = await websockets.connect(url)
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a, A)
            await _call_join(b, B)
            await a.close(code=1001)
            st = await _state_where(b, lambda s: any(m["grace"] for m in s["members"]))
            assert [m["id"] for m in st["members"]] == [A, B]
            async with websockets.connect(url) as again:
                await _join(again, "room:group0", "Alice")
                assert (await _call_join(again, A))["type"] == "call-ok"
                assert list(app[keys.HUB].rooms["room:group0"].call) == [A, B]
        await runner.cleanup()

    asyncio.run(scenario())


def test_takeover_while_old_socket_still_open() -> None:
    # Wi-Fi drop: the client reconnects before the server notices the old socket is dead.
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as b:
            a_old = await websockets.connect(url)
            await _join(a_old, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a_old, A)
            await _call_join(b, B)
            async with websockets.connect(url) as a_new:
                await _join(a_new, "room:group0", "Alice")
                ok = await _call_join(a_new, A)  # a takeover: same entry, not a second one
                assert ok["type"] == "call-ok" and ok["peers"] == [B]
                call = app[keys.HUB].rooms["room:group0"].call
                assert list(call) == [A, B]
                await a_old.close()  # the stale socket finally dies
                await asyncio.sleep(0.2)
                assert list(call) == [A, B] and call[A]["grace"] is False
                await b.send(_rtc(A, kind="ice"))  # relay reaches the NEW socket
                assert (await _recv_type(a_new, RtcOut))["from"] == B
        await runner.cleanup()

    asyncio.run(scenario())


def test_same_id_from_another_user_is_refused() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as m:
            await _join(a, "room:group0", "Alice")
            await _join(m, "room:group0", "Mallory")
            await _call_join(a, A)
            assert (await try_call_join(m, A)) == {"type": "call-error", "reason": "id-taken"}
            await a.close()  # also refused while in grace
            await asyncio.sleep(0.1)
            assert (await try_call_join(m, A)) == {"type": "call-error", "reason": "id-taken"}
            assert app[keys.HUB].rooms["room:group0"].call[A]["user"] == "Alice"
        await runner.cleanup()

    asyncio.run(scenario())


def test_grace_expires_and_is_announced(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(calls, "CALL_GRACE_S", 0.2)

    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as b:
            a = await websockets.connect(url)
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a, A)
            await _call_join(b, B)
            await a.close()
            await _state_where(b, lambda s: any(m["grace"] for m in s["members"]))
            st = await _recv_type(b, CallStateOut)  # the expiry announcement
            assert [m["user"] for m in st["members"]] == ["Bob"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_room_cleanup_with_pending_grace(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(calls, "CALL_GRACE_S", 0.2)

    async def scenario() -> None:
        runner, url, app = await _start(default_cfg() | {"roomGraceMin": cast("int", 0.1 / 60)})
        a = await websockets.connect(url)
        await _join(a, "room:group0", "Alice")
        await _call_join(a, A)
        await a.close()
        await asyncio.sleep(0.5)  # expiry fires on a popped room
        assert app[keys.HUB].rooms == {}
        async with websockets.connect(url) as b:  # server is still healthy
            assert (await _join(b, "room:group0", "Bob"))["call"]["members"] == []
        await runner.cleanup()

    asyncio.run(scenario())
