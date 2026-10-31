"""The room's subtitle offset: one per item, sent to everyone, replayed to a page that joins later."""
import asyncio, json
import pytest
import websockets
import watchparty_server as wps
from helpers import default_cfg, scratch_path, serve
from watchparty_server import create_app
from wire import sub_offset
import hub

ITEM, ITEM2 = "85bf5a793047af6ad04258be4ff9ffb2", "38e9bc40b37a1fc0fd03cb49220692e3"


def test_sub_offset_keeps_seconds_in_range_to_the_hundredth():
    assert sub_offset(2.345) == 2.35 and sub_offset(-0.004) == 0.0 and str(sub_offset(-0.004)) == "0.0"
    assert sub_offset(900) == 300 and sub_offset(-1e9) == -300 and sub_offset(7) == 7.0
    for junk in (None, "2", True, float("nan"), float("inf"), [], 10 ** 400):
        assert sub_offset(junk) is None, junk


async def _start():
    runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
    return runner, base.replace("http://", "ws://", 1) + "/ws"


async def _join(ws, group, user, nick=None):
    await ws.send(json.dumps(dict({"type": "hello", "groupId": group, "user": user}, **({"nick": nick} if nick else {}))))
    return await _recv_type(ws, "joined")


async def _recv_type(ws, t, timeout=2):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


def test_an_offset_goes_to_everyone_and_to_a_page_that_joins_later():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            assert (await _join(a, "G", "Alice", nick="Ali"))["suboffsets"] == {}
            await _join(b, "G", "Bob")
            await a.send(json.dumps({"type": "suboffset", "item": ITEM, "s": 2.345, "user": "Mallory"}))
            got = await _recv_type(b, "suboffset")
            assert got == {"type": "suboffset", "item": ITEM, "s": 2.35, "user": "Alice", "nick": "Ali"}
            assert (await _recv_type(a, "suboffset"))["s"] == 2.35     # the sender too: the server's order wins
            await b.send(json.dumps({"type": "suboffset", "item": ITEM, "s": -1.5}))
            assert (await _recv_type(a, "suboffset"))["s"] == -1.5
            async with websockets.connect(url) as c:
                assert (await _join(c, "G", "Carol"))["suboffsets"] == {ITEM: -1.5}
            async with websockets.connect(url) as d:                   # another room knows nothing of it
                assert (await _join(d, "H", "Dan"))["suboffsets"] == {}
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_bad_offset_frame_goes_nowhere():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice")
            await _join(b, "G", "Bob")
            for bad in ({"item": "not-an-id", "s": 1}, {"item": ITEM.upper(), "s": 1}, {"item": ITEM, "s": "1"},
                        {"item": ITEM, "s": None}, {"item": 7, "s": 1}):
                await a.send(json.dumps(dict(bad, type="suboffset")))
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(b, "suboffset", timeout=0.4)
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_room_remembers_offsets_for_its_latest_items_only(monkeypatch):
    monkeypatch.setattr(hub, "SUB_OFFSETS_MAX", 2)
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G", "Alice")
            ids = [("%032x" % i) for i in (1, 2, 3)]
            for n, i in enumerate(ids):
                await a.send(json.dumps({"type": "suboffset", "item": i, "s": n}))
                await _recv_type(a, "suboffset")
            await a.send(json.dumps({"type": "suboffset", "item": ids[1], "s": 9}))   # set again: newest now
            await _recv_type(a, "suboffset")
            async with websockets.connect(url) as b:
                assert (await _join(b, "G", "Bob"))["suboffsets"] == {ids[2]: 2.0, ids[1]: 9.0}
        await runner.cleanup()
    asyncio.run(scenario())
