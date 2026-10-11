"""Stickers: emotes dropped onto the movie (spec 2026-09-30-watchparty-video-reactions-toasts)."""
import asyncio, json
import pytest
import websockets
from helpers import default_cfg, scratch_path, serve
from watchparty_server import (STICKER_COOLDOWN_S, STICKER_TTL_S, create_app, plan_sticker,
                               prune_stickers, snap_scale, sticker_gate, sticker_note, sticker_ok)


def st(sid, user, cost, t=0.0):
    return {"id": sid, "user": user, "cost": cost, "t": t}


# ---- pure helpers ----

def test_sticker_ok_whitelist():
    camp = "owosittingcomfortablyaroundanowocampfirewiththeirowofriendsallowoingtogethertomakealovelyowogroup"
    names = {"KEKW": {}, "PETPET": {}, camp: {}}
    rs = ["👍", "🔥"]
    assert sticker_ok("KEKW", names, rs)
    assert sticker_ok(camp, names, rs)            # a real 97-character 7TV name in the set
    assert sticker_ok("🔥", names, rs)
    assert sticker_ok("🙂", names, rs)            # emoticon glyph
    assert sticker_ok("❤️", names, rs)
    for bad in ("你好", ":)", "‮evil", "a" * 65, "", None, 5, "kekw", "💩"):
        assert not sticker_ok(bad, names, rs), bad


def test_snap_scale():
    assert snap_scale(1) == 1.0
    assert snap_scale(1.13) == 1.25
    assert snap_scale(0.1) == 0.5
    assert snap_scale(9) == 2.0
    assert snap_scale("1.5") == 1.5
    for bad in (None, "x", float("nan"), float("inf")):
        assert snap_scale(bad) is None


def test_plan_fits_without_evicting():
    assert plan_sticker([st("a", "A", 1), st("b", "B", 2)], "C", 2) == (True, [])


def test_plan_evicts_droppers_own_first():
    board = [st("b1", "B", 2), st("a1", "A", 1), st("a2", "A", 1), st("b2", "B", 1)]
    # used 5, A drops 1 -> needs 1: A's own oldest goes, not B's older sticker
    assert plan_sticker(board, "A", 1) == (True, ["a1"])


def test_plan_evicts_oldest_over_floor_of_others():
    board = [st("b1", "B", 1), st("b2", "B", 1), st("b3", "B", 1), st("c1", "C", 1), st("d1", "D", 1)]
    ok, ev = plan_sticker(board, "E", 1)
    assert ok and ev == ["b1"]                    # B's newest (b3) is protected, b1 is the oldest
    assert plan_sticker(board, "E", 2) == (True, ["b1", "b2"])
    assert plan_sticker(board, "E", 2.25) == (False, [])   # b3, c1, d1 are protected


def test_plan_never_evicts_within_floor_of_others():
    board = [st("b", "B", 1), st("c", "C", 1), st("d", "D", 1), st("e", "E", 1), st("f", "F", 1)]
    assert plan_sticker(board, "G", 1) == (False, [])
    assert plan_sticker(board, "G", 0.25) == (False, [])


def test_plan_big_sticker_is_not_protected():
    board = [st("big", "B", 4)]                  # one 2x sticker exceeds the floor on its own
    assert plan_sticker(board, "C", 4) == (True, ["big"])


def test_plan_refusal_evicts_nothing():
    board = [st("a", "A", 0.25), st("b", "B", 1), st("c", "C", 1), st("d", "D", 1), st("e", "E", 1)]
    # A needs 4: own 0.25 is not enough and B..E are all within their floor
    assert plan_sticker(board, "A", 4) == (False, [])


def test_prune_drops_expired():
    board = [st("old", "A", 1, t=0.0), st("new", "A", 1, t=10.0)]
    prune_stickers(board, STICKER_TTL_S + 1)
    assert [x["id"] for x in board] == ["new"]


def test_gate_three_per_window_then_cooldown():
    r = {"times": [], "until": 0.0}
    for t in (0.0, 1.0, 2.0):
        assert sticker_gate(r, t) == 0
        sticker_note(r, t)
    wait = sticker_gate(r, 3.0)
    assert wait == int(STICKER_COOLDOWN_S * 1000)
    assert sticker_gate(r, 12.0) > 0               # still cooling (until 13.0)
    assert sticker_gate(r, 13.5) == 0


def test_gate_refusal_for_full_is_free():
    r = {"times": [], "until": 0.0}
    for _ in range(10):                            # checked but never noted -> never limited
        assert sticker_gate(r, 0.0) == 0


# ---- over the wire ----

async def _start(cfg=None, names=()):
    app = create_app(cfg if cfg is not None else default_cfg(), scratch_path(), "")
    app["emotes"].merged = {n: {"url": "x"} for n in names}
    runner, base = await serve(app)
    return runner, base.replace("http://", "ws://", 1) + "/ws", app


async def _join(ws, group, user, nick=None):
    hello = {"type": "hello", "groupId": group, "user": user}
    if nick:
        hello["nick"] = nick
    await ws.send(json.dumps(hello))
    return await _recv_type(ws, "joined")


async def _recv_type(ws, t, timeout=2):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


def test_sticker_broadcast_with_stamped_identity():
    async def scenario():
        runner, url, _ = await _start(names=["KEKW"])
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice", nick="Ali")
            await _join(b, "G", "Bob")
            await a.send(json.dumps({"type": "sticker", "e": "KEKW", "x": 1.7, "y": 0.25,
                                     "s": 1.1, "user": "Mallory", "nick": "Mal"}))
            got = await _recv_type(b, "sticker")
            assert got["user"] == "Alice" and got["nick"] == "Ali"
            assert got["e"] == "KEKW" and got["x"] == 1.0 and got["y"] == 0.25 and got["s"] == 1.0
            assert got["evicted"] == [] and 14000 < got["ttl_ms"] <= 15000
            mine = await _recv_type(a, "sticker")        # the sender gets it too
            assert mine["id"] == got["id"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_bad_emote_refused_to_sender_only():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice")
            await _join(b, "G", "Bob")
            await a.send(json.dumps({"type": "sticker", "e": "free text", "x": .5, "y": .5, "s": 1}))
            no = await _recv_type(a, "sticker-no")
            assert no["reason"] == "bad"
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(b, "sticker", timeout=0.4)
        await runner.cleanup()
    asyncio.run(scenario())


def test_cooldown_shared_across_one_users_sockets():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a1, websockets.connect(url) as a2:
            await _join(a1, "G", "Alice")
            await _join(a2, "G", "Alice")
            for ws in (a1, a2, a1):
                await ws.send(json.dumps({"type": "sticker", "e": "🔥", "x": .5, "y": .5, "s": .5}))
                await _recv_type(ws, "sticker")
            await a2.send(json.dumps({"type": "sticker", "e": "🔥", "x": .5, "y": .5, "s": .5}))
            no = await _recv_type(a2, "sticker-no")
            assert no["reason"] == "cooldown" and no["retry_ms"] > 9000
        await runner.cleanup()
    asyncio.run(scenario())


def test_full_board_evicts_and_reports():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice")
            await _join(b, "G", "Bob")
            await a.send(json.dumps({"type": "sticker", "e": "🔥", "x": .5, "y": .5, "s": 2}))  # 4
            first = await _recv_type(b, "sticker")
            await _recv_type(a, "sticker")                   # Alice's own echo
            await b.send(json.dumps({"type": "sticker", "e": "👍", "x": .5, "y": .5, "s": 1.5}))  # 2.25
            got = await _recv_type(a, "sticker")
            assert got["user"] == "Bob" and got["evicted"] == [first["id"]]
        await runner.cleanup()
    asyncio.run(scenario())


def test_unsticker_owner_only_and_board_on_join_not_history():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice")
            await _join(b, "G", "Bob")
            await a.send(json.dumps({"type": "sticker", "e": "😂", "x": .3, "y": .6, "s": 1}))
            sid = (await _recv_type(b, "sticker"))["id"]
            async with websockets.connect(url) as c:
                joined = await _join(c, "G", "Carol")
                assert [x["id"] for x in joined["stickers"]] == [sid]
                assert joined["history"] == []
            await b.send(json.dumps({"type": "unsticker", "id": sid}))   # not Bob's
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(a, "unsticker", timeout=0.4)
            await a.send(json.dumps({"type": "unsticker", "id": sid}))
            assert (await _recv_type(b, "unsticker"))["id"] == sid
            assert app["hub"].rooms["G"].stickers == []
        await runner.cleanup()
    asyncio.run(scenario())


def test_emoticon_glyphs_match_the_overlay():
    """EMOTICON_GLYPHS is a hand copy of EMOTICONS in chat-overlay.js -- a drifted glyph (e.g.
    a heart without U+FE0F) would have its sticker refused as "bad"."""
    import os, re
    from watchparty_server import EMOTICON_GLYPHS
    src = open(os.path.join(os.path.dirname(__file__), "..", "web", "chat-overlay.js"), encoding="utf-8").read()
    table = src[src.index("var EMOTICONS = ["):src.index("];", src.index("var EMOTICONS = ["))]
    js = {m.group(2) for m in re.finditer(r"\[(\"[^\"]*\"|'[^']*'),\s*'([^']+)'", table)}
    assert js and js == set(EMOTICON_GLYPHS)
