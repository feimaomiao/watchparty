"""Voice/video call signaling relay (plan 2026-09-27, Task 3). The server only introduces peers:
a per-room call roster keyed by connection id, and rtc frames relayed to exactly one target.
Media never touches it."""
import asyncio, json
import websockets
import watchparty_server as wps
from helpers import default_cfg, scratch_path, serve
from watchparty_server import create_app
import calls, hub


async def _start(cfg=None):
    cfg = cfg if cfg is not None else default_cfg()
    app = create_app(cfg, scratch_path(), "")
    runner, base = await serve(app)
    return runner, base.replace("http://", "ws://", 1) + "/ws", app


async def _recv_type(ws, t, timeout=2):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


async def _join(ws, group, user):
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
    return await _recv_type(ws, "joined")


async def _frames_until_marker(ws, marker):
    """Every frame up to (not including) the chat msg whose text == marker."""
    out = []
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] == "msg" and m["text"] == marker:
            return out
        out.append(m)


async def _call_join(ws, cid, **extra):
    await ws.send(json.dumps(dict({"type": "call-join", "id": cid}, **extra)))
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] in ("call-ok", "call-full", "call-error"):
            return m


async def _state_where(ws, pred):
    st = await _recv_type(ws, "call-state")
    while not pred(st):
        st = await _recv_type(ws, "call-state")
    return st


def _rtc(to, kind="offer", data=None):
    return json.dumps({"type": "rtc", "to": to, "kind": kind, "data": data or {"sdp": "v=0"}})


A, B, C, D = "call-aaaa1111", "call-bbbb2222", "call-cccc3333", "call-dddd4444"


def test_joined_carries_empty_call():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a:
            ja = await _join(a, "G", "Alice")
            assert ja["call"] == {"members": [], "limit": None, "mode": "mesh", "sfu": False,
                                  "pure": False, "pureBy": "", "purePaused": False}
        await runner.cleanup()
    asyncio.run(scenario())


def test_join_ok_peers_and_state_reaches_non_members():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b, \
                websockets.connect(url) as c:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob"); await _join(c, "G", "Cara")
            assert (await _call_join(a, A))["peers"] == []
            ok = await _call_join(b, B)
            assert ok == {"type": "call-ok", "id": B, "peers": [A], "mode": "mesh"}
            st = await _state_where(c, lambda s: len(s["members"]) == 2)
            assert [m["id"] for m in st["members"]] == [A, B]
            assert {m["user"] for m in st["members"]} == {"Alice", "Bob"}
            assert all(m["grace"] is False for m in st["members"])
            async with websockets.connect(url) as d:     # late joiner sees the live call
                jd = await _join(d, "G", "Dan")
                assert [m["id"] for m in jd["call"]["members"]] == [A, B]
        await runner.cleanup()
    asyncio.run(scenario())


def test_bad_ids_are_refused():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G", "Alice")
            for bad in (None, "", "short", "x" * 65, "has space!", 12345678,
                        "hasOwnProperty", "constructor", "toLocaleString"):   # no "-": a JS built-in
                r = await _call_join(a, bad)
                assert r == {"type": "call-error", "reason": "bad-id"}, bad
            assert app["hub"].rooms["G"].call == {}
        await runner.cleanup()
    asyncio.run(scenario())


def test_call_join_is_idempotent_and_one_entry_per_socket():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G", "Alice")
            await _call_join(a, A)
            again = await _call_join(a, A)
            assert again["type"] == "call-ok" and again["peers"] == []
            await _call_join(a, B)                        # same socket, new id: replaces
            assert list(app["hub"].rooms["G"].call) == [B]
        await runner.cleanup()
    asyncio.run(scenario())


def test_rtc_goes_only_to_target_with_server_stamped_from():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b, \
                websockets.connect(url) as c:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob"); await _join(c, "G", "Cara")
            await _call_join(a, A); await _call_join(b, B); await _call_join(c, C)
            await a.send(json.dumps({"type": "rtc", "to": B, "kind": "offer",
                                     "data": {"sdp": "v=0"}, "from": C}))   # forged from
            got = await _recv_type(b, "rtc")
            assert got == {"type": "rtc", "from": A, "kind": "offer", "data": {"sdp": "v=0"}}
            await a.send(json.dumps({"type": "msg", "text": "mark"}))
            assert not [f for f in await _frames_until_marker(c, "mark") if f["type"] == "rtc"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_rtc_dropped_for_non_members_bad_kind_and_oversize():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b, \
                websockets.connect(url) as c:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob"); await _join(c, "G", "Cara")
            await _call_join(a, A); await _call_join(b, B)          # Cara is NOT in the call
            await c.send(_rtc(B))                                   # non-member sender
            await a.send(_rtc(C))                                   # non-member target
            await a.send(_rtc(A))                                   # to self
            await a.send(_rtc(B, kind="evil"))                      # kind outside the whitelist
            await a.send(_rtc(B, data={"sdp": "x" * calls.RTC_MAX_BYTES}))   # oversize
            await a.send(json.dumps({"type": "msg", "text": "mark"}))
            assert not [f for f in await _frames_until_marker(b, "mark") if f["type"] == "rtc"]
            assert not [f for f in await _frames_until_marker(c, "mark") if f["type"] == "rtc"]
            await a.send(_rtc(B, kind="ice", data={"candidate": "c"}))  # socket survived
            got = await _recv_type(b, "rtc")
            assert got["from"] == A and got["kind"] == "ice"
        await runner.cleanup()
    asyncio.run(scenario())


def test_limit_refuses_join_and_lowering_it_kicks_nobody():
    async def scenario():
        cfg = default_cfg(); cfg["callMaxMembers"] = 2
        runner, url, app = await _start(cfg)
        async with websockets.connect(url) as a, websockets.connect(url) as b, \
                websockets.connect(url) as c, websockets.connect(url) as d:
            for ws, u in ((a, "A"), (b, "B"), (c, "C"), (d, "D")):
                await _join(ws, "G", u)
            await _call_join(a, A); await _call_join(b, B)
            assert (await _call_join(c, C)) == {"type": "call-full", "limit": 2}
            app["config"]["callMaxMembers"] = 3               # live config dict, as admin POST does
            assert (await _call_join(c, C))["type"] == "call-ok"
            app["config"]["callMaxMembers"] = 2               # lowered below the current size
            await a.send(json.dumps({"type": "call-media", "cam": True, "mic": True}))
            st = await _state_where(d, lambda s: len(s["members"]) == 3 and s["members"][0]["cam"])
            assert st["limit"] == 2                           # nobody kicked
            assert (await _call_join(d, D)) == {"type": "call-full", "limit": 2}
        await runner.cleanup()
    asyncio.run(scenario())


def test_same_user_two_tabs_counts_twice():
    async def scenario():
        cfg = default_cfg(); cfg["callMaxMembers"] = 2
        runner, url, _ = await _start(cfg)
        async with websockets.connect(url) as a1, websockets.connect(url) as a2, \
                websockets.connect(url) as b:
            for ws, u in ((a1, "Alice"), (a2, "Alice"), (b, "Bob")):
                await _join(ws, "G", u)
            await _call_join(a1, A)
            assert (await _call_join(a2, C))["type"] == "call-ok"   # its own id = its own peer
            assert (await _call_join(b, B))["type"] == "call-full"
        await runner.cleanup()
    asyncio.run(scenario())


def test_call_media_updates_roster():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            await _call_join(a, A)
            await a.send(json.dumps({"type": "call-media", "cam": 1, "mic": False}))
            st = await _state_where(b, lambda s: s["members"] and s["members"][0]["cam"] is True)
            assert st["members"][0] == {"id": A, "user": "Alice", "nick": "", "cam": True,
                                        "mic": False, "grace": False, "photos": False}
        await runner.cleanup()
    asyncio.run(scenario())


def test_leave_removes_without_grace():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            await _call_join(a, A)
            await _state_where(b, lambda s: len(s["members"]) == 1)
            await a.send(json.dumps({"type": "call-leave"}))
            await _state_where(b, lambda s: s["members"] == [])
        await runner.cleanup()
    asyncio.run(scenario())


def test_disconnect_graces_holds_slot_then_rejoin_takes_it_over():
    async def scenario():
        cfg = default_cfg(); cfg["callMaxMembers"] = 2
        runner, url, _ = await _start(cfg)
        async with websockets.connect(url) as b, websockets.connect(url) as c:
            a = await websockets.connect(url)
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob"); await _join(c, "G", "Cara")
            await _call_join(a, A); await _call_join(b, B)
            await a.close()                                   # chat-socket blip
            st = await _state_where(b, lambda s: any(m["grace"] for m in s["members"]))
            assert (st["members"][0]["id"], st["members"][0]["grace"]) == (A, True)
            assert (await _call_join(c, C))["type"] == "call-full"   # grace still holds the slot
            async with websockets.connect(url) as a2:
                await _join(a2, "G", "Alice")
                ok = await _call_join(a2, A)
                assert ok == {"type": "call-ok", "id": A, "peers": [B], "mode": "mesh"}
                st = await _state_where(b, lambda s: not any(m["grace"] for m in s["members"]))
                assert [m["id"] for m in st["members"]] == [A, B]   # same place, no duplicate
        await runner.cleanup()
    asyncio.run(scenario())


def test_takeover_while_old_socket_still_open():
    # Wi-Fi drop: the client reconnects before the server notices the old socket is dead.
    async def scenario():
        cfg = default_cfg(); cfg["callMaxMembers"] = 2
        runner, url, app = await _start(cfg)
        async with websockets.connect(url) as b:
            a_old = await websockets.connect(url)
            await _join(a_old, "G", "Alice"); await _join(b, "G", "Bob")
            await _call_join(a_old, A); await _call_join(b, B)
            async with websockets.connect(url) as a_new:
                await _join(a_new, "G", "Alice")
                ok = await _call_join(a_new, A)            # limit reached, but it's a takeover
                assert ok["type"] == "call-ok" and ok["peers"] == [B]
                call = app["hub"].rooms["G"].call
                assert list(call) == [A, B]
                await a_old.close()                        # the stale socket finally dies
                await asyncio.sleep(0.2)
                assert list(call) == [A, B] and call[A]["grace"] is False
                await b.send(_rtc(A, kind="ice"))          # relay reaches the NEW socket
                assert (await _recv_type(a_new, "rtc"))["from"] == B
        await runner.cleanup()
    asyncio.run(scenario())


def test_same_id_from_another_user_is_refused():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as m:
            await _join(a, "G", "Alice"); await _join(m, "G", "Mallory")
            await _call_join(a, A)
            assert (await _call_join(m, A)) == {"type": "call-error", "reason": "id-taken"}
            await a.close()                                # also refused while in grace
            await asyncio.sleep(0.1)
            assert (await _call_join(m, A)) == {"type": "call-error", "reason": "id-taken"}
            assert app["hub"].rooms["G"].call[A]["user"] == "Alice"
        await runner.cleanup()
    asyncio.run(scenario())


def test_server_restart_rejoin_with_same_ids_no_duplicates():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            await _call_join(a, A); await _call_join(b, B)
        await runner.cleanup()                             # watchparty restart: all state gone
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            assert (await _call_join(a, A))["peers"] == []
            assert (await _call_join(b, B))["peers"] == [A]
            st = await _state_where(a, lambda s: len(s["members"]) == 2)
            assert [m["id"] for m in st["members"]] == [A, B]
            assert list(app["hub"].rooms["G"].call) == [A, B]
        await runner.cleanup()
    asyncio.run(scenario())


def test_grace_expires_and_is_announced(monkeypatch):
    monkeypatch.setattr(calls, "CALL_GRACE_S", 0.2)
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as b:
            a = await websockets.connect(url)
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            await _call_join(a, A); await _call_join(b, B)
            await a.close()
            await _state_where(b, lambda s: any(m["grace"] for m in s["members"]))
            st = await _recv_type(b, "call-state")          # the expiry announcement
            assert [m["user"] for m in st["members"]] == ["Bob"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_room_cleanup_with_pending_grace(monkeypatch):
    monkeypatch.setattr(calls, "CALL_GRACE_S", 0.2)
    monkeypatch.setattr(hub, "ROOM_EMPTY_GRACE_S", 0.1)
    async def scenario():
        runner, url, app = await _start()
        a = await websockets.connect(url)
        await _join(a, "G", "Alice")
        await _call_join(a, A)
        await a.close()
        await asyncio.sleep(0.5)                             # expiry fires on a popped room
        assert app["hub"].rooms == {}
        async with websockets.connect(url) as b:             # server is still healthy
            assert (await _join(b, "G", "Bob"))["call"]["members"] == []
        await runner.cleanup()
    asyncio.run(scenario())


def test_call_js_is_served_like_the_other_overlay_assets():
    # call.js is loaded by the overlay from the watchparty origin; the server serves web/ from an
    # allowlist, and every browser harness loads it from file:// — only this test notices a 404.
    import aiohttp

    async def scenario():
        runner, url, _ = await _start()
        base = url[:-len("/ws")].replace("ws://", "http://", 1)
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/call.js")
            assert r.status == 200
            assert "no-cache" in r.headers.get("Cache-Control", "")
            assert r.headers.get("Access-Control-Allow-Origin") == "*"
            assert "__wpCallStarted" in await r.text()
        await runner.cleanup()
    asyncio.run(scenario())
