"""Chat history on disk (history.json): kept across a restart and a quick rejoin, wiped once
the room has been empty for ROOM_EMPTY_GRACE_S (the watch group ended)."""
import asyncio, json
import websockets
from helpers import default_cfg, scratch_path, serve
from watchparty_server import create_app
import hub


async def _start(history_path):
    app = create_app(default_cfg(), scratch_path(), "", history_path=history_path)
    runner, base = await serve(app)
    return runner, base.replace("http://", "ws://", 1) + "/ws", app


async def _recv_type(ws, t):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] == t:
            return m


async def _join(ws, group, user):
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
    return await _recv_type(ws, "joined")


async def _say(ws, text):
    await ws.send(json.dumps({"type": "msg", "text": text}))
    return await _recv_type(ws, "msg")


def test_history_survives_a_restart():
    path = scratch_path("history.json")
    async def scenario():
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as a:
            await _join(a, "G", "Alice")
            await _say(a, "one")
            two = await _say(a, "two")
            await a.send(json.dumps({"type": "react", "id": two["id"], "emoji": "👍"}))
            await _recv_type(a, "react")
        await runner.cleanup()                       # a deploy: flushed on the way down
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as b:
            joined = await _join(b, "G", "Bob")
            assert [m["text"] for m in joined["history"]] == ["one", "two"]
            assert joined["history"][1]["reactions"] == {"👍": ["Alice"]}
            three = await _say(b, "three")
            assert int(three["id"]) > int(two["id"])     # ids keep counting: no reused id
        await runner.cleanup()
    asyncio.run(scenario())


def test_quick_rejoin_keeps_history():
    async def scenario():
        runner, url, _ = await _start(scratch_path("history.json"))
        async with websockets.connect(url) as a:
            await _join(a, "G", "Alice")
            await _say(a, "still here?")
        async with websockets.connect(url) as a:        # the only viewer reloads
            joined = await _join(a, "G", "Alice")
            assert [m["text"] for m in joined["history"]] == ["still here?"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_empty_room_is_wiped_after_the_grace(monkeypatch):
    monkeypatch.setattr(hub, "ROOM_EMPTY_GRACE_S", 0.1)
    monkeypatch.setattr(hub, "HISTORY_SAVE_DELAY_S", 0.05)
    path = scratch_path("history.json")
    async def scenario():
        runner, url, app = await _start(path)
        async with websockets.connect(url) as a:
            await _join(a, "G", "Alice")
            await _say(a, "bye")
        await asyncio.sleep(0.4)
        assert app["hub"].rooms == {}
        assert json.load(open(path)) == {}
        async with websockets.connect(url) as a:
            assert (await _join(a, "G", "Alice"))["history"] == []
        await runner.cleanup()
    asyncio.run(scenario())


def test_restored_room_nobody_returns_to_is_wiped(monkeypatch):
    monkeypatch.setattr(hub, "ROOM_EMPTY_GRACE_S", 0.1)
    path = scratch_path("history.json")
    with open(path, "w") as f:
        json.dump({"OLD": {"seq": 3, "entries": [{"id": "3", "user": "x", "text": "t", "ts": 1, "reactions": {}}]},
                   "BAD": "junk"}, f)
    async def scenario():
        runner, url, app = await _start(path)
        assert list(app["hub"].rooms) == ["OLD"]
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
            assert (await _join(a, "G", "Alice"))["history"] == []
        await runner.cleanup()
    asyncio.run(scenario())


def test_an_unencodable_entry_does_not_freeze_history_for_every_room():
    # The debounced writer runs in a timer callback: an exception there is invisible, and it used
    # to fire on every save until the bad entry aged out.
    path = scratch_path("history.json")
    store = hub.HistoryStore(path)

    class R:
        _seq = 2
        def __init__(self, entries):
            self.history = entries
    good = {"id": "1", "user": "Alice", "text": "fine", "ts": 1, "reactions": {}}
    bad = {"id": "2", "user": "Bob", "text": "half " + chr(0xD83D), "ts": 2, "reactions": {}}
    store.write({"G1": R([good]), "G2": R([bad])})          # must not raise
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    assert data["G1"]["entries"][0]["text"] == "fine"
    assert data["G2"]["entries"][0]["text"] == "half " + chr(0xD83D)   # its JSON escape, loaded back


S1, E1 = "1" * 32, "e" * 32
RID = "room:abcdefghij"


def test_a_named_room_with_a_broken_chat_comes_back_named_with_its_shows():
    # the party parts are a section of their own: a chat that won't load costs the chat, never the room
    path = scratch_path("history.json")
    shows = [{"series": S1, "next": E1, "by": "alice"}]
    with open(path, "w") as f:
        json.dump({RID: {"seq": 4, "entries": "junk",
                         "party": {"meta": {"name": "Kept", "by": "alice", "created": 1}, "active": 5,
                                   "timeline": {"item": None, "phase": "idle", "shows": shows}}},
                   # the layout before 10-31: the same keys beside the chat
                   "room:klmnpqrstu": {"seq": 1, "entries": [], "meta": {"name": "Old", "by": "bob"},
                                       "timeline": {"item": None, "phase": "idle", "shows": shows}}}, f)
    async def scenario():
        runner, url, app = await _start(path)
        rooms = app["hub"].rooms
        assert rooms[RID].party.meta["name"] == "Kept" and rooms[RID].active_at == 5
        assert rooms[RID].party.timeline.shows == shows and rooms[RID].expire is None
        assert rooms["room:klmnpqrstu"].party.meta["name"] == "Old"
        assert rooms["room:klmnpqrstu"].party.timeline.shows == shows
        await runner.cleanup()
    asyncio.run(scenario())


def test_an_unnamed_room_with_only_shows_survives_a_restart():
    path = scratch_path("history.json")
    async def scenario():
        runner, url, app = await _start(path)
        room = app["hub"].room(RID)
        assert room.party.timeline.shows_edit("add", S1, E1, who="alice")
        app["hub"].flush_history()
        await runner.cleanup()
        runner, url, app = await _start(path)
        assert app["hub"].rooms[RID].party.timeline.shows == [{"series": S1, "next": E1, "by": "alice"}]
        await runner.cleanup()
    asyncio.run(scenario())
