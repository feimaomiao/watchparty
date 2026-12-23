"""The room's subtitle offset: one per item, sent to everyone, replayed to a page that joins later."""

from __future__ import annotations

import asyncio
import json

import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, scratch_path, serve, until_mark
from helpers import join as _join
from helpers import recv_type as _recv_type

from watchparty import keys
from watchparty.app import create_app
from watchparty.chat import hub
from watchparty.messages import SuboffsetOut
from watchparty.wire import sub_offset

ITEM, ITEM2 = "85bf5a793047af6ad04258be4ff9ffb2", "38e9bc40b37a1fc0fd03cb49220692e3"


def test_sub_offset_keeps_seconds_in_range_to_the_hundredth() -> None:
    assert sub_offset(2.345) == 2.35 and sub_offset(-0.004) == 0.0 and str(sub_offset(-0.004)) == "0.0"
    assert sub_offset(900) == 300 and sub_offset(-1e9) == -300 and sub_offset(7) == 7.0
    for junk in (None, "2", True, float("nan"), float("inf"), [], 10**400):
        assert sub_offset(junk) is None, junk


async def _start() -> tuple[web.AppRunner, str]:
    app = create_app(default_cfg(), scratch_path(), "")
    app[keys.HUB].profiles.set_nick("Alice", "Ali")
    runner, base = await serve(app)
    return runner, chat_ws(base)


def test_an_offset_goes_to_everyone_and_to_a_page_that_joins_later() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            assert (await _join(a, "room:group0", "Alice"))["suboffsets"] == {}
            await _join(b, "room:group0", "Bob")
            await a.send(json.dumps({"type": "suboffset", "item": ITEM, "s": 2.345, "user": "Mallory"}))
            got = await _recv_type(b, SuboffsetOut)
            assert got == {"type": "suboffset", "item": ITEM, "s": 2.35, "user": "Alice", "nick": "Ali"}
            assert (await _recv_type(a, SuboffsetOut))["s"] == 2.35  # the sender too: the server's order wins
            await b.send(json.dumps({"type": "suboffset", "item": ITEM, "s": -1.5}))
            assert (await _recv_type(a, SuboffsetOut))["s"] == -1.5
            async with websockets.connect(url) as c:
                assert (await _join(c, "room:group0", "Carol"))["suboffsets"] == {ITEM: -1.5}
            async with websockets.connect(url) as d:  # another room knows nothing of it
                assert (await _join(d, "room:grouph", "Dan"))["suboffsets"] == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_bad_offset_frame_goes_nowhere() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            for bad in (
                {"item": "not-an-id", "s": 1},
                {"item": ITEM.upper(), "s": 1},
                {"item": ITEM, "s": "1"},
                {"item": ITEM, "s": None},
                {"item": 7, "s": 1},
            ):
                await a.send(json.dumps(dict(bad, type="suboffset")))
            assert not [f for f in await until_mark(b, a) if f["type"] == "suboffset"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_room_remembers_offsets_for_its_latest_items_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(hub, "SUB_OFFSETS_MAX", 2)

    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            ids = [("%032x" % i) for i in (1, 2, 3)]
            for n, i in enumerate(ids):
                await a.send(json.dumps({"type": "suboffset", "item": i, "s": n}))
                await _recv_type(a, SuboffsetOut)
            await a.send(json.dumps({"type": "suboffset", "item": ids[1], "s": 9}))  # set again: newest now
            await _recv_type(a, SuboffsetOut)
            async with websockets.connect(url) as b:
                assert (await _join(b, "room:group0", "Bob"))["suboffsets"] == {ids[2]: 2.0, ids[1]: 9.0}
        await runner.cleanup()

    asyncio.run(scenario())
