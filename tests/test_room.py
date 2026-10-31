"""Party rooms on the real server: the timeline over the chat socket (spec 2026-10-30 §5)."""
import asyncio, json, time, urllib.request
import pytest
import websockets
from helpers import default_cfg, http, scratch_path, serve
from watchparty_server import create_app
from timeline import START_LEAD_MS
import hub, wire

A, B = "a" * 32, "b" * 32
ROOM = "room:k3x9q2m7pa"


async def _start(history_path=None, cfg=None):
    app = create_app(cfg or default_cfg(), scratch_path(), "", history_path=history_path)
    runner, base = await serve(app)
    return runner, base.replace("http://", "ws://", 1) + "/ws", app


async def _recv_type(ws, t, timeout=2.0):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


async def _join(ws, user, group=ROOM, player=True):
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user, "nick": user[:3], "player": player}))
    return await _recv_type(ws, "joined")


async def _send(ws, **frame):
    await ws.send(json.dumps(frame))


def test_a_room_joins_with_its_timeline_and_a_syncplay_group_has_none():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            j = await _join(a, "alice")
            assert j["timeline"]["phase"] == "idle" and j["timeline"]["item"] is None
            assert abs(j["now"] - time.time() * 1000) < 5000
            assert (await _join(b, "bob", group="0f8fad5b-d9cb-469f-a165-70867728950e"))["timeline"] is None
            await _send(b, type="tl-load", item=A)                     # not a room: ignored
            await _send(b, type="clock", c=123.5)                       # the clock works anywhere
            got = await _recv_type(b, "clock")
            assert got["c"] == 123.5 and abs(got["s"] - time.time() * 1000) < 5000
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_load_waits_for_both_players_then_everyone_plays_from_the_same_instant():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A, pos=12, queue=[B])
            ta, tb = await _recv_type(a, "timeline"), await _recv_type(b, "timeline")
            assert ta == tb and ta["phase"] == "starting" and ta["pos"] == 12 and ta["by"] == "alice"
            assert ta["byNick"] == "ali" and ta["queue"] == [B]
            await _send(a, type="tl-ready", rev=ta["rev"])
            await _send(b, type="tl-ready", rev=ta["rev"])
            tp = await _recv_type(b, "timeline")
            assert tp == await _recv_type(a, "timeline")
            assert tp["phase"] == "playing" and not tp["paused"]
            assert tp["at"] - tp["now"] == START_LEAD_MS             # the start is scheduled ahead
            await _send(b, type="tl-cmd", op="pause")
            tz = await _recv_type(a, "timeline")
            assert (tz["phase"], tz["by"], tz["why"]) == ("paused", "bob", "pause") and tz["pos"] >= 12
        await runner.cleanup()
    asyncio.run(scenario())


def test_buffering_holds_the_room_until_the_staller_recovers():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            for ws in (a, b):
                await _send(ws, type="tl-ready", rev=t["rev"])
            t = await _recv_type(a, "timeline")
            assert t["phase"] == "playing"
            await _send(b, type="tl-wait", rev=t["rev"], on=True)
            t = await _recv_type(a, "timeline")
            assert (t["phase"], t["by"], t["why"]) == ("waiting", "bob", "buffering")
            with pytest.raises(asyncio.TimeoutError):                  # no cap: nothing happens by itself
                await _recv_type(a, "timeline", timeout=0.6)
            await _send(b, type="tl-wait", rev=t["rev"], on=False)
            t = await _recv_type(a, "timeline")
            assert (t["phase"], t["why"]) == ("starting", "resume")
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_closed_tab_stops_holding_the_start():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            await _send(a, type="tl-ready", rev=t["rev"])
            await b.close()                                             # Bob never got ready
            assert (await _recv_type(a, "timeline"))["phase"] == "playing"
        await runner.cleanup()
    asyncio.run(scenario())


def test_only_players_count_and_only_players_steer():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as chat:
            await _join(a, "alice")
            await _join(chat, "carol", player=False)                   # chat only: no player
            await _send(chat, type="tl-load", item=A)
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(a, "timeline", timeout=0.4)
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(chat, "timeline")                     # she still sees it
            assert t["phase"] == "starting"
            await _send(a, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(chat, "timeline"))["phase"] == "playing"   # and isn't waited for
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_player_that_gives_up_stops_holding_the_start_and_can_come_back():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            await _send(a, type="tl-ready", rev=t["rev"])
            await _send(b, type="tl-player", on=False)                 # Bob's player failed
            assert (await _recv_type(a, "timeline"))["phase"] == "playing"
            await _send(b, type="tl-cmd", op="pause")                  # no longer steers either
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(a, "timeline", timeout=0.4)
            await _send(b, type="tl-player", on=True)                  # Retry
            await _send(b, type="tl-cmd", op="pause")
            assert (await _recv_type(a, "timeline"))["phase"] == "paused"
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_rooms_shows_go_to_everyone_and_survive_a_restart():
    path = scratch_path("history.json")
    S1, E1, E2 = "1" * 32, "e" * 32, "f" * 32
    async def scenario():
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(b, type="shows", op="add", series=S1, next=E1)       # before anything plays
            assert (await _recv_type(a, "shows"))["shows"] == [{"series": S1, "next": E1, "by": "bob"}]
            await _recv_type(b, "shows")                                     # the sender hears it too
            await _send(a, type="shows", op="next", series=S1, next=E2)
            assert (await _recv_type(b, "shows"))["shows"][0]["next"] == E2
            await _send(a, type="shows", op="remove", series="9" * 32)       # a no-op: nobody hears of it
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(b, "shows", timeout=0.4)
            with pytest.raises(asyncio.TimeoutError):                        # and it isn't playback
                await _recv_type(b, "timeline", timeout=0.1)
        await runner.cleanup()
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as c:
            j = await _join(c, "carol")
            assert j["shows"] == [{"series": S1, "next": E2, "by": "bob"}] and "shows" not in j["timeline"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_page_whose_player_failed_still_edits_the_shows():
    """R2: the shows edit was dropped from a socket that isn't a counted player."""
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(b, type="tl-player", on=False)
            await _send(b, type="shows", op="add", series="1" * 32, next="e" * 32)
            assert (await _recv_type(a, "shows"))["shows"][0]["series"] == "1" * 32
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_room_saved_while_playing_comes_back_lined_up_where_it_was(monkeypatch):
    """R3: it came back playing from its old `at`, jumped ahead by the downtime."""
    path = scratch_path("history.json")
    clock = {"now": 1_700_000_000_000}
    monkeypatch.setattr(wire, "now_ms", lambda: clock["now"])
    async def scenario():
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            await _send(a, type="tl-load", item=A, pos=100)
            t = await _recv_type(a, "timeline")
            await _send(a, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(a, "timeline"))["phase"] == "playing"
            clock["now"] += START_LEAD_MS + 30_000                      # 30 s in
        await runner.cleanup()
        clock["now"] += 600_000                                         # down for 10 minutes
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as b:
            t = (await _join(b, "bob"))["timeline"]
            assert t["phase"] == "starting" and abs(t["pos"] - 130) < 0.01
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_stale_seek_gets_the_rooms_real_state_back():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A, play=False)
            t = await _recv_type(b, "timeline")
            await _recv_type(a, "timeline")
            await _send(a, type="tl-cmd", op="seek", pos=100, rev=t["rev"])
            await _recv_type(a, "timeline")
            assert (await _recv_type(b, "timeline"))["pos"] == 100
            await _send(b, type="tl-cmd", op="seek", pos=200, rev=t["rev"])   # made before Alice's
            back = await _recv_type(b, "timeline")
            assert back["pos"] == 100
            with pytest.raises(asyncio.TimeoutError):                  # and nobody else hears of it
                await _recv_type(a, "timeline", timeout=0.4)
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_timeline_survives_a_restart():
    path = scratch_path("history.json")
    async def scenario():
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            await _send(a, type="tl-load", item=A, pos=30, play=False, audio=2)
            t = await _recv_type(a, "timeline")
            await _send(a, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(a, "timeline"))["phase"] == "paused"
        await runner.cleanup()                                          # a deploy
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as b:
            t = (await _join(b, "bob"))["timeline"]
            assert (t["item"], t["pos"], t["phase"], t["audio"]) == (A, 30, "paused", 2)
        await runner.cleanup()
    asyncio.run(scenario())


def test_an_empty_room_waits_room_grace_min_and_a_syncplay_group_the_usual_grace():
    async def scenario():
        cfg = dict(default_cfg() or {}, roomGraceMin=90)
        runner, url, app = await _start(cfg=cfg)
        h = app["hub"]
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob", group="0f8fad5b-d9cb-469f-a165-70867728950e")
        await asyncio.sleep(0.2)
        loop = asyncio.get_running_loop()
        room, group = h.rooms[ROOM], h.rooms["0f8fad5b-d9cb-469f-a165-70867728950e"]
        assert abs(room.expire.when() - loop.time() - 90 * 60) < 5
        assert abs(group.expire.when() - loop.time() - hub.ROOM_EMPTY_GRACE_S) < 5
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_room_page_is_served_at_room_and_room_id_with_its_files():
    async def scenario():
        runner, url, _ = await _start()
        base = url[:-3].replace("ws://", "http://", 1)
        loop = asyncio.get_running_loop()
        get = lambda path: loop.run_in_executor(None, lambda: http(base + path))
        for path in ("/room", "/room/k3x9q2m7pa"):
            st, hdrs, body = await get(path)
            assert st == 200 and "<title>Watch Party</title>" in body and "'room.js', 'room-sync.js'" in body, path
            assert hdrs["Cache-Control"] == "no-cache"
        for bad in ("/room/AB", "/room/x", "/room/..%2Fadmin", "/room/k3x9q2m7pa/extra"):
            assert (await get(bad))[0] == 404, bad
        for f in ("room.js", "room-sync.js", "room-shows.js", "room-home.js", "room-player.js", "room.css",
                  "hls.min.js", "subtitles-octopus.js", "subtitles-octopus-worker.js",
                  "subtitles-octopus-worker.wasm", "libass-default.woff2", "libpgs.js", "libpgs.worker.js",
                  "hls-NOTICE.txt", "libass-wasm-NOTICE.txt", "libpgs-NOTICE.txt",
                  "material-icons.woff2", "material-icons-NOTICE.txt"):
            st = await loop.run_in_executor(None, lambda: urllib.request.urlopen(base + "/" + f).status)
            assert st == 200, f
        await runner.cleanup()
    asyncio.run(scenario())
