"""Chat history on disk (history.json): kept across a restart and a quick rejoin, wiped once
an unnamed room has been empty for /admin's roomGraceMin."""

import asyncio
import json
import websockets
from helpers import default_cfg, scratch_path, serve, join as _join, recv_type as _recv_type, chat_ws
from watchparty.app import create_app
from watchparty.chat import hub
from watchparty.room.party import PartyRoom

QUICK = 0.1 / 60  # roomGraceMin: an empty room goes after 0.1 s


async def _start(history_path, grace_min=None):
    cfg = default_cfg() if grace_min is None else dict(default_cfg(), roomGraceMin=grace_min)
    app = create_app(cfg, scratch_path(), "", history_path=history_path)
    runner, base = await serve(app)
    return runner, chat_ws(base), app


async def _say(ws, text):
    await ws.send(json.dumps({"type": "msg", "text": text}))
    return await _recv_type(ws, "msg")


def test_history_survives_a_restart():
    path = scratch_path("history.json")

    async def scenario():
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            await _say(a, "one")
            two = await _say(a, "two")
            await a.send(json.dumps({"type": "react", "id": two["id"], "emoji": "👍"}))
            await _recv_type(a, "react")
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


def test_quick_rejoin_keeps_history():
    async def scenario():
        runner, url, _ = await _start(scratch_path("history.json"))
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            await _say(a, "still here?")
        async with websockets.connect(url) as a:  # the only viewer reloads
            joined = await _join(a, "room:group0", "Alice")
            assert [m["text"] for m in joined["history"]] == ["still here?"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_empty_room_is_wiped_after_the_grace(monkeypatch):
    monkeypatch.setattr(hub, "HISTORY_SAVE_DELAY_S", 0.05)
    path = scratch_path("history.json")

    async def scenario():
        runner, url, app = await _start(path, QUICK)
        async with websockets.connect(url) as a:
            await _join(a, "room:group0", "Alice")
            await _say(a, "bye")
        await asyncio.sleep(0.4)
        assert app["hub"].rooms == {}
        assert json.load(open(path)) == {}
        async with websockets.connect(url) as a:
            assert (await _join(a, "room:group0", "Alice"))["history"] == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_restored_room_nobody_returns_to_is_wiped_and_a_syncplay_groups_chat_is_dropped():
    path = scratch_path("history.json")
    entries = [{"id": "3", "user": "x", "text": "t", "ts": 1, "reactions": {}}]
    with open(path, "w") as f:
        json.dump(
            {
                "room:oldroom1": {"seq": 3, "entries": entries},
                "BAD": "junk",
                # a Jellyfin SyncPlay group's chat, saved before the jellyfin-web overlay went (2026-12-11)
                "0f8fad5b-d9cb-469f-a165-70867728950e": {"seq": 3, "entries": entries},
            },
            f,
        )

    async def scenario():
        runner, url, app = await _start(path, QUICK)
        assert list(app["hub"].rooms) == ["room:oldroom1"]
        await asyncio.sleep(0.3)
        assert app["hub"].rooms == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_unreadable_history_file_starts_empty():
    path = scratch_path("history.json")
    open(path, "w").write("{not json")

    async def scenario():
        runner, url, app = await _start(path)
        async with websockets.connect(url) as a:
            assert (await _join(a, "room:group0", "Alice"))["history"] == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_an_unencodable_entry_does_not_freeze_history_for_every_room():
    # The debounced writer runs in a timer callback: an exception there is invisible, and it used
    # to fire on every save until the bad entry aged out.
    path = scratch_path("history.json")
    store = hub.HistoryStore(path)

    class R:
        _seq = 2
        active_at = 0

        def __init__(self, entries):
            self.history = entries
            self.party = PartyRoom()

    good = {"id": "1", "user": "Alice", "text": "fine", "ts": 1, "reactions": {}}
    bad = {"id": "2", "user": "Bob", "text": "half " + chr(0xD83D), "ts": 2, "reactions": {}}
    store.write({"G1": R([good]), "G2": R([bad])})  # must not raise
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    assert data["G1"]["entries"][0]["text"] == "fine"
    assert data["G2"]["entries"][0]["text"] == "half " + chr(0xD83D)  # its JSON escape, loaded back


S1, E1 = "1" * 32, "e" * 32
RID = "room:abcdefghij"


def test_a_named_room_with_a_broken_chat_comes_back_named_with_its_shows():
    # the party parts are a section of their own: a chat that won't load costs the chat, never the room
    path = scratch_path("history.json")
    shows = [{"series": S1, "next": E1, "by": "alice"}]
    with open(path, "w") as f:
        json.dump(
            {
                RID: {
                    "seq": 4,
                    "entries": "junk",
                    "party": {
                        "meta": {"name": "Kept", "by": "alice", "created": 1},
                        "active": 5,
                        "timeline": {"item": None, "phase": "idle", "shows": shows},
                    },
                },
                # the layout before 10-31: the same keys beside the chat
                "room:klmnpqrstu": {
                    "seq": 1,
                    "entries": [],
                    "meta": {"name": "Old", "by": "bob"},
                    "timeline": {"item": None, "phase": "idle", "shows": shows},
                },
            },
            f,
        )

    async def scenario():
        runner, url, app = await _start(path)
        rooms = app["hub"].rooms
        assert rooms[RID].party.meta["name"] == "Kept" and rooms[RID].active_at == 5
        assert rooms[RID].party.shows == shows and rooms[RID].expire is None
        assert rooms["room:klmnpqrstu"].party.meta["name"] == "Old"
        assert rooms["room:klmnpqrstu"].party.shows == shows
        await runner.cleanup()

    asyncio.run(scenario())


def test_an_unnamed_room_with_only_shows_survives_a_restart():
    path = scratch_path("history.json")

    async def scenario():
        runner, url, app = await _start(path)
        room = app["hub"].room(RID)
        assert room.party.shows_edit("add", S1, E1, who="alice")
        app["hub"].flush_history()
        await runner.cleanup()
        runner, url, app = await _start(path)
        assert app["hub"].rooms[RID].party.shows == [{"series": S1, "next": E1, "by": "alice"}]
        await runner.cleanup()

    asyncio.run(scenario())
