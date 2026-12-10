"""Party rooms on the real server: the timeline over the chat socket (spec 2026-10-30 §5)."""
import asyncio
import base64
import json
import time
import urllib.request
import aiohttp
import pytest
import websockets
from helpers import default_cfg, http, scratch_path, serve, recv_type as _recv_type, chat_ws
from watchparty.app import create_app
from watchparty.room.timeline import START_LEAD_MS
from watchparty.chat import hub
from watchparty.room import timeline
from watchparty import wire

A, B = "a" * 32, "b" * 32
ROOM = "room:k3x9q2m7pa"


async def _start(history_path=None, cfg=None):
    app = create_app(cfg or default_cfg(), scratch_path(), "", history_path=history_path)
    runner, base = await serve(app)
    return runner, chat_ws(base), app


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


def test_with_pause_on_drop_off_a_closed_tab_stops_holding_the_start():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _send(a, type="room-meta", dropPause=False)
            assert (await _recv_type(a, "room-meta"))["meta"]["dropPause"] is False
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            await _send(a, type="tl-ready", rev=t["rev"])
            await b.close()                                             # Bob never got ready
            assert (await _recv_type(a, "timeline"))["phase"] == "playing"
        await runner.cleanup()
    asyncio.run(scenario())


async def _playing(a, b):
    """alice and bob both playing A; the frames they saw on the way are read."""
    await _send(a, type="tl-load", item=A)
    t = await _recv_type(a, "timeline")
    await _recv_type(b, "timeline")
    await _send(a, type="tl-ready", rev=t["rev"])
    await _send(b, type="tl-ready", rev=t["rev"])
    t = await _recv_type(a, "timeline")
    await _recv_type(b, "timeline")
    assert t["phase"] == "playing"
    return t


def test_a_viewer_dropping_holds_the_room_and_their_return_lines_everyone_up():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            await b.close()
            t = await _recv_type(a, "timeline")
            assert (t["phase"], t["why"], t["by"], t["byNick"]) == ("waiting", "dropped", "bob", "bob")
            assert app["hub"].rooms[ROOM].party.timeline.waiters == {"drop:bob"}
            await asyncio.sleep(0.15)
            async with websockets.connect(url) as b2:
                j = await _join(b2, "bob")
                t = await _recv_type(a, "timeline")
                assert (t["phase"], t["why"]) == ("starting", "resume")
                assert (await _recv_type(b2, "timeline"))["rev"] == t["rev"]      # (right behind joined)
                assert j["timeline"]["why"] == "dropped"
                await _send(a, type="tl-ready", rev=t["rev"])
                await asyncio.sleep(0.05)
                assert app["hub"].rooms[ROOM].party.timeline.phase == "starting"  # bob's back, and waited for
                await _send(b2, type="tl-ready", rev=t["rev"])
                assert (await _recv_type(a, "timeline"))["phase"] == "playing"
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_viewer_back_with_no_player_stops_holding_the_room():
    # their player gave up during the outage, and the frame saying so never got out: the hello is all there is
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            await b.close()
            assert (await _recv_type(a, "timeline"))["why"] == "dropped"
            async with websockets.connect(url) as b2:
                await _join(b2, "bob", player=False)
                t = await _recv_type(a, "timeline")
                assert t["phase"] in ("starting", "playing") and t["why"] != "dropped"
                assert not app["hub"].rooms[ROOM].party.timeline.waiters
        await runner.cleanup()
    asyncio.run(scenario())


def test_turning_the_setting_off_releases_a_hold():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            await b.close()
            assert (await _recv_type(a, "timeline"))["why"] == "dropped"
            await _send(a, type="room-meta", dropPause=False)
            t = await _recv_type(a, "timeline")
            assert t["phase"] in ("starting", "playing") and t["why"] != "dropped"
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_guest_taken_off_the_list_while_dropped_stops_holding_the_room():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _send(a, type="room-meta", name="Just us", access="list", allowed=["bob"])
            await _recv_type(a, "room-meta")
            await _playing(a, b)
            await b.close()
            assert (await _recv_type(a, "timeline"))["why"] == "dropped"
            await _send(a, type="room-meta", name="Just us", access="list", allowed=[])
            t = await _recv_type(a, "timeline")
            assert t["phase"] in ("starting", "playing") and t["why"] != "dropped"
        await runner.cleanup()
    asyncio.run(scenario())


def test_keep_watching_releases_a_drop_and_the_return_doesnt_stop_the_room():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            await b.close()
            assert (await _recv_type(a, "timeline"))["why"] == "dropped"
            await _send(a, type="tl-cmd", op="play")
            t = await _recv_type(a, "timeline")
            assert t["phase"] == "starting" and t["why"] == "play"
            await _send(a, type="tl-ready", rev=t["rev"])
            t = await _recv_type(a, "timeline")
            assert t["phase"] == "playing"
            async with websockets.connect(url) as b2:
                await _join(b2, "bob")
                await asyncio.sleep(0.1)
                tl = app["hub"].rooms[ROOM].party.timeline
                assert tl.phase == "playing" and tl.rev == t["rev"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_another_tab_of_the_same_user_keeps_playing():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b2:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _join(b2, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            for ws in (a, b, b2):
                await _send(ws, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(a, "timeline"))["phase"] == "playing"
            await b.close()
            await asyncio.sleep(0.15)
            assert app["hub"].rooms[ROOM].party.timeline.phase == "playing"
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_page_that_gave_up_doesnt_hold_the_room_when_it_closes():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            await _send(b, type="tl-player", on=False)
            await asyncio.sleep(0.05)
            assert app["hub"].rooms[ROOM].party.timeline.phase == "playing"
            await b.close()
            await asyncio.sleep(0.15)
            assert app["hub"].rooms[ROOM].party.timeline.phase == "playing"
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_non_player_page_closing_holds_nothing():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            c = await websockets.connect(url)
            await _join(c, "cara", player=False)
            await c.close()
            await asyncio.sleep(0.1)
            assert app["hub"].rooms[ROOM].party.timeline.phase == "playing"
        await runner.cleanup()
    asyncio.run(scenario())


def test_two_viewers_dropping_on_the_real_server():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b, c = await websockets.connect(url), await websockets.connect(url)
            await _join(b, "bob")
            await _join(c, "cara")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            for ws in (a, b, c):
                await _send(ws, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(a, "timeline"))["phase"] == "playing"
            await b.close()
            assert (await _recv_type(a, "timeline"))["by"] == "bob"
            await c.close()
            assert (await _recv_type(a, "timeline"))["by"] == "cara"
            assert app["hub"].rooms[ROOM].party.timeline.waiters == {"drop:bob", "drop:cara"}
            async with websockets.connect(url) as c2:
                await _join(c2, "cara")
                t = await _recv_type(a, "timeline")
                assert (t["phase"], t["why"], t["by"]) == ("waiting", "dropped", "bob")
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_last_one_out_holds_as_before_and_someone_let_go_is_no_drop():
    async def scenario():
        runner, url, app = await _start()
        hubb = app["hub"]
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            await _send(a, type="room-meta", name="Fridays", access="list", allowed=["bob"])
            await _recv_type(a, "room-meta")
            async with websockets.connect(url) as b:
                await _join(b, "bob")
                await _playing(a, b)
                await _send(a, type="room-meta", name="Fridays", access="list", allowed=[])     # bob is let go
                await asyncio.sleep(0.2)
                assert hubb.rooms[ROOM].party.timeline.phase == "playing"
        await asyncio.sleep(0.15)                                                 # alice, the last, leaves
        assert hubb.rooms[ROOM].party.timeline.phase == "starting"
        await runner.cleanup()
    asyncio.run(scenario())


def _silent(session, url):
    """A socket that never answers a ping, the way one whose network died doesn't."""
    return session.ws_connect(url, autoping=False, heartbeat=None)


async def _hello(ws, user, player=True):
    await ws.send_json({"type": "hello", "groupId": ROOM, "user": user, "nick": user, "player": player})
    while True:
        m = await asyncio.wait_for(ws.receive(), 2)
        if m.type == aiohttp.WSMsgType.TEXT and json.loads(m.data)["type"] == "joined":
            return


def test_liveness_closes_a_silent_player_socket_and_the_room_holds_once_the_grace_is_over(monkeypatch):
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.05)
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 0.4)
    async def scenario():
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s, websockets.connect(url) as a:
            await _join(a, "alice")
            s = await _silent(http_s, url)
            await _hello(s, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            await _send(a, type="tl-ready", rev=t["rev"])
            await s.send_json({"type": "tl-ready", "rev": t["rev"]})
            assert (await _recv_type(a, "timeline"))["phase"] == "playing"
            t0 = time.monotonic()
            t = await _recv_type(a, "timeline", timeout=3.0)                 # (the first ping is 1 s in)
            assert (t["phase"], t["why"], t["by"]) == ("waiting", "dropped", "bob")
            assert time.monotonic() - t0 < 2.4
            assert len(app["hub"].rooms[ROOM].clients) == 1
            assert app["hub"].rooms[ROOM].party.timeline.dropped_users() == ["bob"]
            # alice answers her pings all along: she was never in danger
            await asyncio.sleep(0.3)
            assert len(app["hub"].rooms[ROOM].clients) == 1
            await s.close()
        await runner.cleanup()
    asyncio.run(scenario())


def test_liveness_leaves_a_silent_non_player_and_a_syncplay_socket_alone(monkeypatch):
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.02)
    monkeypatch.setattr(hub, "WS_RTT_PING_S", 0.02)
    group = "0f8fad5b-d9cb-469f-a165-70867728950e"
    async def scenario():
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s:
            s = await _silent(http_s, url)
            await _hello(s, "cara", player=False)
            sync = await _silent(http_s, url)
            await sync.send_json({"type": "hello", "groupId": group, "user": "dan", "nick": "dan", "player": True})
            await asyncio.sleep(1.4)                                         # many more pings than a player gets
            rooms = app["hub"].rooms
            assert len(rooms[ROOM].clients) == 1 and len(rooms[group].clients) == 1
            await s.close()
            await sync.close()
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_silent_close_says_how_long_the_socket_was_quiet(monkeypatch, caplog):
    # (the line that tells a dead link from a page that stopped reading: 11-09's three closes had only the user)
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.05)
    caplog.set_level("INFO", logger="watchparty")
    async def scenario():
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s:
            never = await _silent(http_s, url)
            await _hello(never, "bob")
            once = await _silent(http_s, url)
            await _hello(once, "cara")
            while True:                                          # cara answers her first ping, then goes quiet
                m = await asyncio.wait_for(once.receive(), 3)
                if m.type == aiohttp.WSMsgType.PING:
                    await once.pong(m.data)
                    break
            await asyncio.sleep(1.0)
            assert not app["hub"].rooms[ROOM].clients
            await never.close()
            await once.close()
        await runner.cleanup()
    asyncio.run(scenario())
    lines = {r.getMessage().split("user=")[1].split()[0]: r.getMessage() for r in caplog.records
             if "closing a silent player socket" in r.getMessage()}
    assert set(lines) == {"bob", "cara"}
    assert "last_pong=never rtt=- " in lines["bob"] and "pings=2 " in lines["bob"]
    assert "last_pong=never" not in lines["cara"] and "rtt=-" not in lines["cara"]
    for line in lines.values():
        assert " age=" in line and " queued=0 " in line and " buffered=" in line


def test_join_and_leave_lines_say_how_the_socket_went(caplog):
    # 2026-11-10: "leave" and "join" two seconds apart, and nothing on who closed what or why
    caplog.set_level("INFO", logger="watchparty")
    back = {"how": "close", "code": 1006, "clean": False, "awayMs": 2600, "openMs": 1159000, "quietMs": 312,
            "tries": 1, "online": False, "hidden": True, "junk": "x"}
    async def scenario():
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s:
            a = await http_s.ws_connect(url)
            await _hello(a, "bob")
            await asyncio.sleep(0.1)
            await a.close()                                      # a goodbye: 1000
            b = await http_s.ws_connect(url)
            await b.send_json({"type": "hello", "groupId": ROOM, "user": "bob", "nick": "bob", "player": True, "back": back})
            while json.loads((await asyncio.wait_for(b.receive(), 2)).data)["type"] != "joined":
                pass
            b._writer.transport.abort()                          # the connection just ends: no close frame
            for _ in range(40):
                if not app["hub"].rooms[ROOM].clients:
                    break
                await asyncio.sleep(0.05)
            c = await http_s.ws_connect(url)
            await c.send_json({"type": "hello", "groupId": ROOM, "user": "bob", "back": {"how": "rm -rf", "code": 1006}})
            await asyncio.wait_for(c.receive(), 2)
            await c.close()
        await runner.cleanup()
    asyncio.run(scenario())
    msgs = [r.getMessage() for r in caplog.records]
    joins = [m for m in msgs if m.startswith("join group=")]
    leaves = [m for m in msgs if m.startswith("leave group=")]
    assert joins[0].endswith("user=bob clients=1")
    assert joins[1].endswith("clients=1 back=2.6s how=close open=1159.0s quiet=0.3s code=1006 tries=1 offline hidden")
    assert joins[2].endswith("user=bob clients=1")               # (an account that isn't one of ours: not logged)
    assert " code=1000 after=0s last_pong=" in leaves[0] and " rtt=" in leaves[0]
    assert " code=1006 after=0s " in leaves[1]


def test_back_note_takes_only_what_it_knows():
    assert wire.back_note(None) == "" and wire.back_note("close") == "" and wire.back_note({"how": "x"}) == ""
    assert wire.back_note({"how": "dead", "awayMs": "1", "openMs": -5, "quietMs": float("nan"), "code": True,
                           "tries": 10 ** 9, "clean": 1, "online": 0, "hidden": "yes"}) == " back=? how=dead open=? quiet=?"
    assert wire.back_note({"how": "connect", "awayMs": 31000, "tries": 4, "clean": True}) == \
        " back=31.0s how=connect open=? quiet=? tries=4 clean"


def test_liveness_doesnt_take_a_new_player_for_a_silent_one(monkeypatch):
    # (the pings a socket missed while it wasn't a player: seconds apart, and none since it became one)
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.05)
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice", player=False)
            await asyncio.sleep(1.2)
            await _send(a, type="tl-player", on=True)
            await asyncio.sleep(0.4)
            assert len(app["hub"].rooms[ROOM].clients) == 1
        await runner.cleanup()
    asyncio.run(scenario())


def test_room_settings_reach_every_page_and_survive_a_restart():
    async def scenario():
        path = scratch_path()
        runner, url, app = await _start(history_path=path)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(b, type="room-meta", dropPause=False, duck={"on": True, "db": 99})     # anyone can
            m = await _recv_type(a, "room-meta")
            assert m["meta"]["dropPause"] is False and m["meta"]["duck"] == {"on": True, "db": 30}
            assert m["user"] == "bob"
            app["hub"].save_history()
        await runner.cleanup()
        runner, url, app = await _start(history_path=path)
        async with websockets.connect(url) as a:
            j = await _join(a, "alice")
            assert j["meta"]["dropPause"] is False and j["meta"]["duck"] == {"on": True, "db": 30}
        await runner.cleanup()
    asyncio.run(scenario())


def test_creating_a_room_takes_its_settings():
    async def scenario():
        runner, url, app = await _start()
        rid, _ = app["hub"].parties.create("alice", "Fridays", [], drop_pause=False, duck={"on": False, "db": 7})
        assert app["hub"].rooms["room:" + rid].party.meta["duck"] == {"on": False, "db": 7}
        assert app["hub"].rooms["room:" + rid].party.meta["dropPause"] is False
        rid, _ = app["hub"].parties.create("alice", "Saturdays", [])
        assert set(app["hub"].rooms["room:" + rid].party.meta) == {"name", "by", "created"}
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
            got = (await _recv_type(a, "shows"))["shows"]
            at1 = got[0].pop("nextAt")                                       # when its next was set (room.js healNext)
            assert got == [{"series": S1, "next": E1, "by": "bob"}] and at1 > 0
            await _recv_type(b, "shows")                                     # the sender hears it too
            await _send(a, type="shows", op="next", series=S1, next=E2)
            got = (await _recv_type(b, "shows"))["shows"][0]
            assert got["next"] == E2 and got["nextAt"] >= at1
            at2 = got["nextAt"]
            await _send(a, type="shows", op="remove", series="9" * 32)       # a no-op: nobody hears of it
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(b, "shows", timeout=0.4)
            with pytest.raises(asyncio.TimeoutError):                        # and it isn't playback
                await _recv_type(b, "timeline", timeout=0.1)
        await runner.cleanup()
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as c:
            j = await _join(c, "carol")
            assert j["shows"] == [{"series": S1, "next": E2, "by": "bob", "nextAt": at2}] and "shows" not in j["timeline"]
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


async def _playing_with_a_queue(a, b):
    """Both playing item A with B queued; the timeline frame (phase playing)."""
    await _send(a, type="tl-load", item=A, queue=[B])
    t = await _recv_type(a, "timeline")
    await _recv_type(b, "timeline")
    await _send(a, type="tl-ready", rev=t["rev"])
    await _send(b, type="tl-ready", rev=t["rev"])
    t = await _recv_type(a, "timeline")
    await _recv_type(b, "timeline")
    assert t["phase"] == "playing"
    return t


def test_up_next_reaches_both_sockets_and_keeps_the_rev():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            t = await _playing_with_a_queue(a, b)
            await _send(a, type="tl-next", op="arm", item=A, rev=t["rev"], pos=95)
            ta, tb = await _recv_type(a, "timeline"), await _recv_type(b, "timeline")
            assert ta["nextAt"] == tb["nextAt"] == 95 and ta["stay"] == tb["stay"] == ""
            assert ta["rev"] == t["rev"]
            await _send(b, type="tl-next", op="stay", item=A, rev=t["rev"])
            ta, tb = await _recv_type(a, "timeline"), await _recv_type(b, "timeline")
            assert ta["nextAt"] is None and tb["nextAt"] is None
            assert ta["stay"] == tb["stay"] == "bob" and ta["rev"] == t["rev"]
            await _send(a, type="tl-ended", rev=t["rev"])               # the rev is still good: the room stops
            ta = await _recv_type(a, "timeline")
            await _recv_type(b, "timeline")
            assert (ta["phase"], ta["why"], ta["queue"], ta["stay"]) == ("paused", "ended", [B], "")
            await _send(b, type="tl-next", op="go", item=A, rev=ta["rev"])  # Play next
            ta = await _recv_type(a, "timeline")
            assert (ta["item"], ta["why"], ta["queue"]) == (B, "next", [])
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_failed_player_cant_steer_up_next():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            t = await _playing_with_a_queue(a, b)
            await _send(b, type="tl-player", on=False)
            await _send(b, type="tl-next", op="go", item=A, rev=t["rev"])
            await _send(b, type="tl-next", op="stay", item=A, rev=t["rev"])
            await _send(b, type="clock", c=2)                           # answered after those two were handled
            await _recv_type(b, "clock")
            tl = app["hub"].rooms[ROOM].party.timeline
            assert (tl.item, tl.stay) == (A, "")
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_dropped_go_tells_the_sender_the_rooms_real_state_and_nobody_else():
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            t = await _playing_with_a_queue(a, b)
            await _send(b, type="tl-cmd", op="seek", pos=30, rev=t["rev"])
            t2 = await _recv_type(a, "timeline")
            await _recv_type(b, "timeline")
            await _send(a, type="tl-next", op="go", item=A, rev=t["rev"])   # made before that seek
            echo = await _recv_type(a, "timeline")
            assert (echo["item"], echo["rev"], echo["pos"]) == (A, t2["rev"], 30)
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(b, "timeline", timeout=0.3)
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
            st = await loop.run_in_executor(None, lambda f=f: urllib.request.urlopen(base + "/" + f).status)
            assert st == 200, f
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_start_says_who_it_waits_for_and_a_viewers_second_tab_holds_nobody(caplog):
    caplog.set_level("INFO", logger="watchparty")
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b1, websockets.connect(url) as b2:
            await _join(a, "alice")
            await _join(b1, "bob")
            j = await _join(b2, "bob")                    # bob's second tab (in the background, say)
            assert j["timeline"]["waitingFor"] == []      # nothing loaded: nobody waited for
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            assert t["phase"] == "starting" and [w["user"] for w in t["waitingFor"]] == ["alice", "bob"]
            assert t["waitingFor"][0]["name"] == "ali"
            await _send(a, type="tl-ready", rev=t["rev"])
            w = await _recv_type(b1, "tl-waiting")       # no new timeline: just who's left
            assert w["rev"] == t["rev"] and w["waitingFor"] == [{"user": "bob", "name": "bob"}]
            await _send(b1, type="tl-ready", rev=t["rev"])    # b2 never gets ready
            t = await _recv_type(a, "timeline")
            assert t["phase"] == "playing" and t["waitingFor"] == []
            await _send(b2, type="tl-wait", rev=t["rev"], on=True)    # the duplicate "stalls"
            with pytest.raises(asyncio.TimeoutError):
                await _recv_type(a, "timeline", timeout=0.4)
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_start_that_waited_long_is_logged_with_who_held_it(caplog, monkeypatch):
    caplog.set_level("INFO", logger="watchparty")
    monkeypatch.setattr(hub, "GATE_LOG_S", 0)
    async def scenario():
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, "timeline")
            await _send(a, type="tl-ready", rev=t["rev"])
            await _recv_type(a, "tl-waiting")
            await _send(a, type="tl-cmd", op="pause")     # gave up waiting for bob
            await _recv_type(a, "timeline")
        await runner.cleanup()
    asyncio.run(scenario())
    lines = [r.getMessage() for r in caplog.records if "room start waited" in r.getMessage()]
    assert len(lines) == 1 and "for=bob then=paused/pause" in lines[0], lines


# ---- a drop with no goodbye: the room plays on for a grace, and the return is reconciled (2026-11-10) ----
async def _rehello(ws, user, play):
    await ws.send(json.dumps({"type": "hello", "groupId": ROOM, "user": user, "nick": user, "player": True, "play": play}))
    return await _recv_type(ws, "joined")


def _room_pos(t, now):
    return t["pos"] + max(0, now - t["at"]) / 1000


def test_a_socket_dying_without_a_goodbye_plays_on_and_a_return_on_the_clock_changes_nothing(monkeypatch):
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 0.8)
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            t = await _playing(a, b)
            b.transport.abort()                                     # no close frame: the link died
            with pytest.raises(TimeoutError):
                await _recv_type(a, "timeline", timeout=0.3)        # alice plays on
            tl = app["hub"].rooms[ROOM].party.timeline
            assert tl.phase == "playing" and tl.rev == t["rev"] and tl.in_grace("bob")
            async with websockets.connect(url) as b2:
                now = wire.now_ms()
                await _rehello(b2, "bob", {"item": A, "pos": _room_pos(t, now), "at": now, "playing": True})
                with pytest.raises(TimeoutError):
                    await _recv_type(a, "timeline", timeout=1.0)    # past the grace too: nothing ever stopped
                assert tl.phase == "playing" and tl.rev == t["rev"] and not tl.drops
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_return_inside_the_grace_behind_lines_everyone_up_there(monkeypatch):
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 5)
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            t = await _playing(a, b)
            await asyncio.sleep(0.3)
            b.transport.abort()
            await asyncio.sleep(0.5)
            async with websockets.connect(url) as b2:
                now = wire.now_ms()
                behind = max(0.0, round(_room_pos(t, now) - 0.2 - timeline.RECON_SLACK_S, 3))
                await _rehello(b2, "bob", {"item": A, "pos": behind, "at": now, "playing": False})
                got = await _recv_type(a, "timeline")
                assert (got["phase"], got["why"], got["by"]) == ("starting", "recon", "bob")
                assert got["pos"] >= 0 and got["pos"] <= _room_pos(t, now)
        await runner.cleanup()
    asyncio.run(scenario())


def test_no_return_inside_the_grace_holds_the_room(monkeypatch):
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 0.3)
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            t0 = time.monotonic()
            b.transport.abort()
            got = await _recv_type(a, "timeline", timeout=2.0)
            assert (got["phase"], got["why"], got["by"]) == ("waiting", "dropped", "bob")
            assert time.monotonic() - t0 >= 0.25
        await runner.cleanup()
    asyncio.run(scenario())


def test_clean_play_takes_only_a_well_formed_report():
    good = {"item": A, "pos": 12.34567, "at": 1_700_000_000_000, "playing": True, "x": 1}
    assert wire.clean_play(good) == {"item": A, "pos": 12.346, "at": 1_700_000_000_000, "playing": True}
    assert wire.clean_play(dict(good, playing="yes"))["playing"] is False
    for bad in (None, "x", dict(good, item="A" * 32), dict(good, item=None), dict(good, pos=-1), dict(good, pos=True),
                dict(good, pos=float("nan")), dict(good, at="1"), dict(good, at=-5), dict(good, pos=1e7)):
        assert wire.clean_play(bad) is None, bad


def test_the_log_says_what_the_room_played_and_where_it_left_each_item(caplog):
    """2026-11-10: the room switched shows at 96% of an episode and nothing on the server said so."""
    async def scenario():
        runner, url, _ = await _start()
        with caplog.at_level("INFO", logger="watchparty"):
            async with websockets.connect(url) as a, websockets.connect(url) as b:
                await _join(a, "alice")
                await _join(b, "bob")
                await _send(a, type="tl-load", item=A, pos=2690)
                t = await _recv_type(a, "timeline")
                await _send(a, type="tl-ready", rev=t["rev"])
                await _send(b, type="tl-ready", rev=t["rev"])
                t = await _recv_type(a, "timeline")                   # playing: no line of its own
                await _send(b, type="tl-cmd", op="pause")
                t = await _recv_type(a, "timeline")
                await _send(b, type="tl-cmd", op="seek", pos=2697, rev=t["rev"])
                await _recv_type(a, "timeline")
                await _send(a, type="tl-load", item=B, pos=0)
                await _recv_type(a, "timeline")
                await _send(a, type="shows", op="add", series=A, next=A)
                await _recv_type(a, "shows")
                await _send(b, type="shows", op="next", series=A, next=B)
                await _recv_type(a, "shows")
        lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith(("timeline ", "shows "))]
        assert lines[0] == "timeline group=%s by=alice op=tl-load item=aaaaaaaa pos=2690 phase=starting why=load from=-@0" % ROOM
        assert lines[1].startswith("timeline group=%s by=bob op=tl-cmd/pause item=aaaaaaaa pos=" % ROOM)
        assert lines[1].endswith("phase=paused why=pause")
        assert lines[2].startswith("timeline group=%s by=bob op=tl-cmd/seek item=aaaaaaaa pos=2697 phase=paused why=seek from=@2690" % ROOM)
        assert lines[3].startswith("timeline group=%s by=alice op=tl-load item=bbbbbbbb pos=0 phase=starting why=load from=aaaaaaaa@2697" % ROOM)
        assert lines[4:] == ["shows group=%s by=alice op=add +aaaaaaaa" % ROOM,
                             "shows group=%s by=bob op=next aaaaaaaa next=aaaaaaaa>bbbbbbbb" % ROOM]
        assert len(lines) == 6
        await runner.cleanup()
    asyncio.run(scenario())


def test_shows_note_and_timeline_note_say_only_what_changed():
    x, y = {"series": A, "next": A}, {"movie": B}
    assert hub.shows_note([x], [x, y]) == "+bbbbbbbb"
    assert hub.shows_note([x, y], [y]) == "-aaaaaaaa"
    assert hub.shows_note([x, y], [y, x]) == "order=bbbbbbbb,aaaaaaaa"
    assert hub.shows_note([x], [x]) == "-"
    tl = timeline.Timeline()
    assert hub.timeline_note((None, "idle", 0, "", 0), tl, 0, "tl-ready") == ""            # nothing moved
    tl.item, tl.phase, tl.why, tl.rev, tl.pos = A, "playing", "load", 3, 5.0
    assert hub.timeline_note((A, "starting", 5.0, "load", 2), tl, 0, "tl-ready") == ""     # the start itself
    tl.why = "buffering"
    assert hub.timeline_note((A, "waiting", 5.0, "buffering", 2), tl, 0, "tl-wait") == ""  # back after a stall
    tl.phase = "waiting"
    assert hub.timeline_note((A, "playing", 5.0, "load", 2), tl, 0, "tl-wait") == \
        "op=tl-wait item=aaaaaaaa pos=5 phase=waiting why=buffering"                    # who stalled it: a line


def test_naming_a_passing_room_past_the_cap_is_refused(monkeypatch):
    # a hello to any unused room id makes a room, and a name keeps it for good: without this, one
    # account could keep rooms past ROOMS_MAX and fill the server for everyone
    from watchparty.room import rooms
    monkeypatch.setattr(rooms, "ROOMS_MAX", 2)
    async def scenario():
        runner, url, app = await _start()
        parties = app["hub"].parties
        async with websockets.connect(url) as a:
            for i in range(2):
                parties.create("alice", "kept %d" % i, [])
            await _join(a, "mallory", group="room:passing0001")
            await _send(a, type="room-meta", name="mine now", dropPause=False)
            assert (await _recv_type(a, "error"))["reason"] == "rooms-full"
            meta = (await _recv_type(a, "room-meta"))["meta"]      # the rest of the edit still saves
            assert meta.get("name", "") == "" and meta["dropPause"] is False
            room = app["hub"].rooms["room:passing0001"]
            assert not room.party.kept
            # a room that is kept already can still be renamed at the cap
            kept = next(r for g, r in app["hub"].rooms.items() if r.party is not None and r.party.kept)
            assert await parties.edit(kept, "alice", {"name": "renamed"})
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_room_page_and_admin_cannot_be_framed_by_another_site():
    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "pw")
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            admin = {"Authorization": "Basic " + base64.b64encode(b"admin:pw").decode()}
            for path, headers in (("/room/k3x9q2m7pa", {}), ("/", {}), ("/room.html", {}), ("/admin", admin)):
                async with s.get(base + path, headers=headers) as r:
                    assert r.status == 200, path
                    assert r.headers["X-Content-Type-Options"] == "nosniff", path
                    assert r.headers["Content-Security-Policy"] == "frame-ancestors 'self'", path
                    assert r.headers["X-Frame-Options"] == "SAMEORIGIN", path
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_guest_cant_take_a_room_or_unkeep_it():
    async def scenario():
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")                              # her link: a room nobody created
            await _join(b, "bob")
            room = app["hub"].rooms[ROOM]
            assert room.party.meta["by"] == "alice"
            # bob's edit doesn't make him its creator, so he can't lock alice out
            await _send(b, type="room-meta", name="Bob's now", access="list", allowed=["bob"])
            meta = (await _recv_type(a, "room-meta"))["meta"]
            assert meta["by"] == "alice" and meta.get("access") is None and meta["name"] == "Bob's now"
            # he renames it, but can't take the name away (that would let it be wiped: creator-only delete)
            await _send(b, type="room-meta", name="", dropPause=False)
            meta = (await _recv_type(a, "room-meta"))["meta"]
            assert meta["name"] == "Bob's now" and meta["dropPause"] is False and room.party.kept
            await _send(a, type="room-meta", name="")
            assert "name" not in (await _recv_type(a, "room-meta"))["meta"]   # alice can
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_room_with_its_own_emote_sets_gets_its_own_map():
    from helpers import emote_entry
    from watchparty.chat.emotepoll import refresh_emotes
    sets = {"global": [emote_entry("KEKW", "k1")], "abc123": [emote_entry("RoomOnly", "r1")]}

    async def fetch(set_id):
        return sets[set_id]

    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "", emote_fetcher=fetch)
        runner, base = await serve(app)
        url, loop = chat_ws(base), asyncio.get_running_loop()

        async def emotes_json(q=""):
            st, _, body = await loop.run_in_executor(None, http, base + "/emotes.json" + q)
            assert st == 200
            return json.loads(body)
        await refresh_emotes(app)                                      # the server's (default) sets
        default = await emotes_json()
        assert list(default["emotes"]) == ["KEKW"]
        async with websockets.connect(url) as a, websockets.connect(url) as s:
            assert (await _join(a, "alice"))["emoteRev"] == default["rev"]
            sp = await _join(s, "sam", group="0f8fad5b-d9cb-469f-a165-70867728950e")
            await _send(a, type="room-meta", emoteSets=["abc123", "global", "../evil"])
            assert (await _recv_type(a, "room-meta"))["meta"]["emoteSets"] == ["abc123", "global"]
            rev = (await _recv_type(a, "emotes"))["rev"]               # told at once, not at the next poll
            mine = await emotes_json("?room=k3x9q2m7pa")
            assert mine["rev"] == rev != default["rev"] and list(mine["emotes"]) == ["RoomOnly", "KEKW"]
            assert await emotes_json("?room=otherroom1") == default     # a room without any: the server's
            assert await emotes_json("?room=../x") == default
            # a sticker of the room's own emote is good here
            await a.send('{"type":"sticker","e":"RoomOnly","s":1,"x":0.5,"y":0.5}')
            assert (await _recv_type(a, "sticker"))["e"] == "RoomOnly"
            # a rejoin is told the room's rev; a SyncPlay chat keeps the server's
            b = await websockets.connect(url)
            assert (await _join(b, "bob"))["emoteRev"] == rev
            await b.close()
            assert sp["emoteRev"] == default["rev"]
            # a poll that changes the default tells the SyncPlay chat, not the room on its own sets
            sets["global"] = [emote_entry("KEKW", "k2")]
            await refresh_emotes(app)
            assert (await _recv_type(s, "emotes"))["rev"] == app["emotes"].rev
            got = await _recv_type(a, "emotes")                        # the room's map has KEKW too: changed
            assert got["rev"] == (await emotes_json("?room=k3x9q2m7pa"))["rev"]
            # clearing them: back on the server's
            await _send(a, type="room-meta", emoteSets=[])
            await _recv_type(a, "room-meta")
            assert (await _recv_type(a, "emotes"))["rev"] == app["emotes"].rev
            assert await emotes_json("?room=k3x9q2m7pa") == await emotes_json()
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_rooms_emote_sets_survive_a_restart():
    from helpers import emote_entry
    from watchparty.chat.emotepoll import refresh_emotes

    async def fetch(set_id):
        return {"global": [emote_entry("KEKW", "k1")], "abc123": [emote_entry("RoomOnly", "r1")]}[set_id]

    async def scenario():
        path = scratch_path()
        app = create_app(default_cfg(), scratch_path(), "", history_path=path, emote_fetcher=fetch)
        runner, base = await serve(app)
        async with websockets.connect(chat_ws(base)) as a:
            await _join(a, "alice")
            await _send(a, type="room-meta", name="Fridays", emoteSets=["abc123"])
            await _recv_type(a, "emotes")
        await runner.cleanup()
        app = create_app(default_cfg(), scratch_path(), "", history_path=path, emote_fetcher=fetch)
        runner, base = await serve(app)
        await refresh_emotes(app)                                      # the startup poll
        async with websockets.connect(chat_ws(base)) as a:
            j = await _join(a, "alice")
            assert j["meta"]["emoteSets"] == ["abc123"]
            st, _, body = await asyncio.get_running_loop().run_in_executor(None, http, base + "/emotes.json?room=k3x9q2m7pa")
            assert st == 200 and list(json.loads(body)["emotes"]) == ["RoomOnly"]
            assert j["emoteRev"] == json.loads(body)["rev"]
        await runner.cleanup()
    asyncio.run(scenario())
