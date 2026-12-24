"""Stickers: emotes dropped onto the movie (spec 2026-09-30-watchparty-video-reactions-toasts)."""

from __future__ import annotations

import asyncio
import json
import re
from typing import TYPE_CHECKING

import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, own_scripts, scratch_path, serve, until_mark
from helpers import join as _join
from helpers import recv_type as _recv_type

from watchparty import keys
from watchparty.app import create_app
from watchparty.chat.stickers import (
    EMOTICON_GLYPHS,
    STICKER_COOLDOWN_S,
    STICKER_TTL_S,
    plan_sticker,
    prune_stickers,
    snap_scale,
    sticker_gate,
    sticker_note,
    sticker_ok,
)
from watchparty.messages import StickerNoOut, StickerOut, UnstickerOut

if TYPE_CHECKING:
    from collections.abc import Iterable

    from watchparty.chat.stickers import Sticker, StickerRate
    from watchparty.config import Config


def st(sid: str, user: str, cost: float, t: float = 0.0) -> Sticker:
    return {
        "id": sid,
        "e": "KEKW",
        "gif": None,
        "x": 0.5,
        "y": 0.5,
        "s": 1.0,
        "cost": cost,
        "user": user,
        "nick": user,
        "color": "#fff",
        "t": t,
    }


# ---- pure helpers ----


def test_sticker_ok_whitelist() -> None:
    camp = "owosittingcomfortablyaroundanowocampfirewiththeirowofriendsallowoingtogethertomakealovelyowogroup"
    names = {"KEKW": {}, "PETPET": {}, camp: {}}
    rs = ["👍", "🔥"]
    assert sticker_ok("KEKW", names, rs)
    assert sticker_ok(camp, names, rs)  # a real 97-character 7TV name in the set
    assert sticker_ok("🔥", names, rs)
    assert sticker_ok("🙂", names, rs)  # emoticon glyph
    assert sticker_ok("❤️", names, rs)
    for bad in ("你好", ":)", "‮evil", "a" * 65, "", None, 5, "kekw", "💩"):
        assert not sticker_ok(bad, names, rs), bad


def test_snap_scale() -> None:
    assert snap_scale(1) == 1.0
    assert snap_scale(1.13) == 1.25
    assert snap_scale(0.1) == 0.5
    assert snap_scale(9) == 2.0
    assert snap_scale("1.5") == 1.5
    for bad in (None, "x", float("nan"), float("inf")):
        assert snap_scale(bad) is None


def test_plan_fits_without_evicting() -> None:
    assert plan_sticker([st("a", "A", 1), st("b", "B", 2)], "C", 2) == (True, [])


def test_plan_evicts_droppers_own_first() -> None:
    board = [st("b1", "B", 2), st("a1", "A", 1), st("a2", "A", 1), st("b2", "B", 1)]
    # used 5, A drops 1 -> needs 1: A's own oldest goes, not B's older sticker
    assert plan_sticker(board, "A", 1) == (True, ["a1"])


def test_plan_evicts_oldest_over_floor_of_others() -> None:
    board = [st("b1", "B", 1), st("b2", "B", 1), st("b3", "B", 1), st("c1", "C", 1), st("d1", "D", 1)]
    ok, ev = plan_sticker(board, "E", 1)
    assert ok and ev == ["b1"]  # B's newest (b3) is protected, b1 is the oldest
    assert plan_sticker(board, "E", 2) == (True, ["b1", "b2"])
    assert plan_sticker(board, "E", 2.25) == (False, [])  # b3, c1, d1 are protected


def test_plan_never_evicts_within_floor_of_others() -> None:
    board = [st("b", "B", 1), st("c", "C", 1), st("d", "D", 1), st("e", "E", 1), st("f", "F", 1)]
    assert plan_sticker(board, "G", 1) == (False, [])
    assert plan_sticker(board, "G", 0.25) == (False, [])


def test_plan_big_sticker_is_not_protected() -> None:
    board = [st("big", "B", 4)]  # one 2x sticker exceeds the floor on its own
    assert plan_sticker(board, "C", 4) == (True, ["big"])


def test_plan_refusal_evicts_nothing() -> None:
    board = [st("a", "A", 0.25), st("b", "B", 1), st("c", "C", 1), st("d", "D", 1), st("e", "E", 1)]
    # A needs 4: own 0.25 is not enough and B..E are all within their floor
    assert plan_sticker(board, "A", 4) == (False, [])


def test_prune_drops_expired() -> None:
    board = [st("old", "A", 1, t=0.0), st("new", "A", 1, t=10.0)]
    prune_stickers(board, STICKER_TTL_S + 1)
    assert [x["id"] for x in board] == ["new"]


def test_gate_three_per_window_then_cooldown() -> None:
    r: StickerRate = {"times": [], "until": 0.0}
    for t in (0.0, 1.0, 2.0):
        assert sticker_gate(r, t) == 0
        sticker_note(r, t)
    wait = sticker_gate(r, 3.0)
    assert wait == int(STICKER_COOLDOWN_S * 1000)
    assert sticker_gate(r, 12.0) > 0  # still cooling (until 13.0)
    assert sticker_gate(r, 13.5) == 0


def test_gate_refusal_for_full_is_free() -> None:
    r: StickerRate = {"times": [], "until": 0.0}
    for _ in range(10):  # checked but never noted -> never limited
        assert sticker_gate(r, 0.0) == 0


# ---- over the wire ----


async def _start(cfg: Config | None = None, names: Iterable[str] = ()) -> tuple[web.AppRunner, str, web.Application]:
    app = create_app(cfg if cfg is not None else default_cfg(), scratch_path(), "")
    app[keys.EMOTES].merged = {n: {"url": "x", "srcset": "x 1x", "zw": False} for n in names}
    runner, base = await serve(app)
    return runner, chat_ws(base), app


def test_sticker_broadcast_with_stamped_identity() -> None:
    async def scenario() -> None:
        runner, url, app = await _start(names=["KEKW"])
        app[keys.HUB].profiles.set_nick("Alice", "Ali")
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await a.send(
                json.dumps(
                    {"type": "sticker", "e": "KEKW", "x": 1.7, "y": 0.25, "s": 1.1, "user": "Mallory", "nick": "Mal"}
                )
            )
            got = await _recv_type(b, StickerOut)
            assert got["user"] == "Alice" and got["nick"] == "Ali"
            assert got["e"] == "KEKW" and got["x"] == 1.0 and got["y"] == 0.25 and got["s"] == 1.0
            assert got["evicted"] == [] and 14000 < got["ttl_ms"] <= 15000
            mine = await _recv_type(a, StickerOut)  # the sender gets it too
            assert mine["id"] == got["id"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_bad_emote_refused_to_sender_only() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await a.send(json.dumps({"type": "sticker", "e": "free text", "x": 0.5, "y": 0.5, "s": 1}))
            no = await _recv_type(a, StickerNoOut)
            assert no["reason"] == "bad"
            assert not [f for f in await until_mark(b, a) if f["type"] == "sticker"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_cooldown_shared_across_one_users_sockets() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a1, websockets.connect(url) as a2:
            await _join(a1, "room:group0", "Alice")
            await _join(a2, "room:group0", "Alice")
            for ws in (a1, a2, a1):
                await ws.send(json.dumps({"type": "sticker", "e": "🔥", "x": 0.5, "y": 0.5, "s": 0.5}))
                await _recv_type(ws, StickerOut)
            await a2.send(json.dumps({"type": "sticker", "e": "🔥", "x": 0.5, "y": 0.5, "s": 0.5}))
            no = await _recv_type(a2, StickerNoOut)
            assert no["reason"] == "cooldown" and no["retry_ms"] > 9000
        await runner.cleanup()

    asyncio.run(scenario())


def test_full_board_evicts_and_reports() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await a.send(json.dumps({"type": "sticker", "e": "🔥", "x": 0.5, "y": 0.5, "s": 2}))  # 4
            first = await _recv_type(b, StickerOut)
            await _recv_type(a, StickerOut)  # Alice's own echo
            await b.send(json.dumps({"type": "sticker", "e": "👍", "x": 0.5, "y": 0.5, "s": 1.5}))  # 2.25
            got = await _recv_type(a, StickerOut)
            assert got["user"] == "Bob" and got["evicted"] == [first["id"]]
        await runner.cleanup()

    asyncio.run(scenario())


def test_unsticker_owner_only_and_board_on_join_not_history() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await a.send(json.dumps({"type": "sticker", "e": "😂", "x": 0.3, "y": 0.6, "s": 1}))
            sid = (await _recv_type(b, StickerOut))["id"]
            async with websockets.connect(url) as c:
                joined = await _join(c, "room:group0", "Carol")
                assert [x["id"] for x in joined["stickers"]] == [sid]
                assert joined["history"] == []
            await b.send(json.dumps({"type": "unsticker", "id": sid}))  # not Bob's
            assert not [f for f in await until_mark(a, b) if f["type"] == "unsticker"]
            await a.send(json.dumps({"type": "unsticker", "id": sid}))
            assert (await _recv_type(b, UnstickerOut))["id"] == sid
            assert app[keys.HUB].rooms["room:group0"].stickers == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_emoticon_glyphs_match_the_overlay() -> None:
    """EMOTICON_GLYPHS is a hand copy of the chat's EMOTICONS.

    A drifted glyph (e.g. a heart without U+FE0F) would have its sticker refused as "bad".
    """
    page = "".join(p.read_text(encoding="utf-8") for p in own_scripts())
    # (up to the line that closes it, which may go on: `] as const;`)
    tables = re.findall(r"\bEMOTICONS(?:: [^=\n]+)? = \[\n(.*?)^ *\]", page, re.S | re.M)
    assert len(tables) == 1
    js = {m.group(2) for m in re.finditer(r"\[(\"[^\"]*\"|'[^']*'),\s*'([^']+)'", tables[0])}
    assert js == set(EMOTICON_GLYPHS)
