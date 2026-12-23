"""Chat history on disk (history.json).

Kept across a restart and a quick rejoin, wiped once an unnamed room has been empty for /admin's roomGraceMin.
"""

from __future__ import annotations

import asyncio
import json
from typing import TYPE_CHECKING, cast

import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, scratch_path, serve
from helpers import join as _join
from helpers import recv_type as _recv_type

from watchparty import keys
from watchparty.app import create_app
from watchparty.chat import hub
from watchparty.messages import MsgOut, ReactOut

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

    from watchparty.wire import HistoryEntry

QUICK = 0.1 / 60  # roomGraceMin: an empty room goes after 0.1 s


async def _start(history_path: str, grace_min: float | None = None) -> tuple[web.AppRunner, str, web.Application]:
    cfg = default_cfg()
    if grace_min is not None:
        cfg["roomGraceMin"] = cast(int, grace_min)
    app = create_app(cfg, scratch_path(), "", history_path=history_path)
    runner, base = await serve(app)
    return runner, chat_ws(base), app


async def _say(ws: ClientConnection, text: str) -> MsgOut:
    await ws.send(json.dumps({"type": "msg", "text": text}))
    return await _recv_type(ws, MsgOut)


def test_history_survives_a_restart() -> None:
    path = scratch_path("history.json")

    async def scenario() -> None:
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            await _say(a, "one")
            two = await _say(a, "two")
            await a.send(json.dumps({"type": "react", "id": two["id"], "emoji": "👍"}))
            await _recv_type(a, ReactOut)
        await runner.cleanup()  # a deploy: flushed on the way down
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as b:
            joined = await _join(b, "room:group0", "Bob")
            assert [m["text"] for m in joined["history"]] == ["one", "two"]
            assert joined["history"][1]["reactions"] == {"👍": ["Alice"]}
            three = await _say(b, "three")
            assert int(three["id"]) > int(two["id"])  # ids keep counting: no reused id
        await runner.cleanup()

    asyncio.run(scenario())


def test_quick_rejoin_keeps_history() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start(scratch_path("history.json"))
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            await _say(a, "still here?")
        async with websockets.connect(url) as a:  # the only viewer reloads
            joined = await _join(a, "room:group0", "Alice")
            assert [m["text"] for m in joined["history"]] == ["still here?"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_empty_room_is_wiped_after_the_grace(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(hub, "HISTORY_SAVE_DELAY_S", 0.05)
    path = scratch_path("history.json")

    async def scenario() -> None:
        runner, url, app = await _start(path, QUICK)
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            await _say(a, "bye")
        await asyncio.sleep(0.4)
        assert app[keys.HUB].rooms == {}
        assert json.load(open(path, encoding="utf-8")) == {}
        async with websockets.connect(url) as a:
            assert (await _join(a, "room:group0", "Alice"))["history"] == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_restored_room_nobody_returns_to_is_wiped_and_anything_else_is_dropped() -> None:
    path = scratch_path("history.json")
    entries = [{"id": "3", "user": "x", "text": "t", "ts": 1, "reactions": {}}]
    with open(path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "room:oldroom1": {"seq": 3, "entries": entries},
                "BAD": "junk",
                "not-a-room": {"seq": 3, "entries": entries},
            },
            f,
        )

    async def scenario() -> None:
        runner, url, app = await _start(path, QUICK)
        assert list(app[keys.HUB].rooms) == ["room:oldroom1"]
        await asyncio.sleep(0.3)
        assert app[keys.HUB].rooms == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_unreadable_history_file_starts_empty() -> None:
    path = scratch_path("history.json")
    open(path, "w", encoding="utf-8").write("{not json")

    async def scenario() -> None:
        runner, url, app = await _start(path)
        async with websockets.connect(url) as a:
            assert (await _join(a, "room:group0", "Alice"))["history"] == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_an_unencodable_entry_does_not_freeze_history_for_every_room() -> None:
    # The debounced writer runs in a timer callback: an exception there is invisible, and it used
    # to fire on every save until the bad entry aged out.
    path = scratch_path("history.json")
    store = hub.HistoryStore(path)

    class R(hub.Room):
        def __init__(self, entries: list[HistoryEntry]) -> None:
            super().__init__(len(entries))
            self._seq, self.active_at = 2, 0
            self.history.extend(entries)

    good = cast("HistoryEntry", {"id": "1", "user": "Alice", "text": "fine", "ts": 1, "reactions": {}})
    bad = cast("HistoryEntry", {"id": "2", "user": "Bob", "text": "half " + chr(0xD83D), "ts": 2, "reactions": {}})
    store.write({"G1": R([good]), "G2": R([bad])})  # must not raise
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    assert data["G1"]["entries"][0]["text"] == "fine"
    assert data["G2"]["entries"][0]["text"] == "half " + chr(0xD83D)  # its JSON escape, loaded back


S1, E1 = "1" * 32, "e" * 32
RID = "room:abcdefghij"


def test_a_named_room_with_a_broken_chat_comes_back_named_with_its_shows() -> None:
    # the party parts are a section of their own: a chat that won't load costs the chat, never the room
    path = scratch_path("history.json")
    shows = [{"series": S1, "next": E1, "by": "alice"}]
    with open(path, "w", encoding="utf-8") as f:
        json.dump(
            {
                RID: {
                    "seq": 4,
                    "entries": "junk",
                    "party": {
                        "meta": {"name": "Kept", "by": "alice", "created": 1},
                        "active": 5,
                        "shows": shows,
                    },
                },
            },
            f,
        )

    async def scenario() -> None:
        runner, url, app = await _start(path)
        rooms = app[keys.HUB].rooms
        assert rooms[RID].party.meta["name"] == "Kept" and rooms[RID].active_at == 5
        assert rooms[RID].party.shows == shows and rooms[RID].expire is None
        await runner.cleanup()

    asyncio.run(scenario())
