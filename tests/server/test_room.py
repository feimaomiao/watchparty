"""Party rooms on the real server: the timeline over the chat socket (spec 2026-10-30 §5)."""

from __future__ import annotations

import asyncio
import base64
import json
import time
from typing import TYPE_CHECKING, TypedDict, cast

import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, checked_cfg, default_cfg, http, scratch_path, serve, until_mark
from helpers import recv_type as _recv_type

from watchparty import keys, wire
from watchparty.app import create_app
from watchparty.chat import hub
from watchparty.messages import (
    ClockOut,
    CopyPrefOut,
    CopyStatesOut,
    EmotesOut,
    ErrorOut,
    JoinedOut,
    RoomMetaOut,
    ShowsOut,
    StickerOut,
    TimelineOut,
    TlWaitingOut,
)
from watchparty.room import timeline
from watchparty.room.timeline import START_LEAD_MS

if TYPE_CHECKING:
    from collections.abc import Awaitable

    from websockets.asyncio.client import ClientConnection

    from watchparty.chat.emotes import EmoteMap
    from watchparty.config import Config
    from watchparty.jsonfile import Json
    from watchparty.messages import RoomMetaIn
    from watchparty.room.party import ShowWire
    from watchparty.room.timeline import TimelineWire
    from watchparty.wire import Play


class EmotesJson(TypedDict):
    """GET /emotes.json."""

    rev: int
    emotes: EmoteMap


A, B = "a" * 32, "b" * 32
ROOM = "room:k3x9q2m7pa"


async def _start(
    history_path: str | None = None, cfg: Config | None = None
) -> tuple[web.AppRunner, str, web.Application]:
    app = create_app(cfg or default_cfg(), scratch_path(), "", history_path=history_path)
    for user in ("alice", "bob", "carol", "mallory", "sam"):
        app[keys.HUB].profiles.set_nick(user, user[:3])  # (a name is the server's, never the hello's)
    runner, base = await serve(app)
    return runner, chat_ws(base), app


async def _join(ws: ClientConnection, user: str, group: str = ROOM, player: bool = True) -> JoinedOut:
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user, "player": player}))
    return await _recv_type(ws, JoinedOut)


async def _send(ws: ClientConnection, **frame: object) -> None:
    await ws.send(json.dumps(frame))


def test_a_room_joins_with_its_timeline_and_the_servers_clock() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            j = await _join(a, "alice")
            assert j["timeline"]["phase"] == "idle" and j["timeline"]["item"] is None
            assert abs(j["now"] - time.time() * 1000) < 5000
            await _send(a, type="clock", c=123.5)
            got = await _recv_type(a, ClockOut)
            assert got["c"] == 123.5 and abs(got["s"] - time.time() * 1000) < 5000
        # (anything but a room id is refused: test_server.test_a_group_id_that_is_not_a_room_id_is_refused_whole)
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_load_waits_for_both_players_then_everyone_plays_from_the_same_instant() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A, pos=12, queue=[B])
            ta, tb = await _recv_type(a, TimelineOut), await _recv_type(b, TimelineOut)
            assert ta == tb and ta["phase"] == "starting" and ta["pos"] == 12 and ta["by"] == "alice"
            assert ta["byNick"] == "ali" and ta["queue"] == [B]
            await _send(a, type="tl-ready", rev=ta["rev"])
            await _send(b, type="tl-ready", rev=ta["rev"])
            tp = await _recv_type(b, TimelineOut)
            assert tp == await _recv_type(a, TimelineOut)
            assert tp["phase"] == "playing"
            # the start is scheduled ahead; the frame's `now` is read as it is sent (after the history
            # save), so on a slow machine a few ms of the lead have already gone by
            assert START_LEAD_MS - 100 < tp["at"] - tp["now"] <= START_LEAD_MS
            await _send(b, type="tl-cmd", op="pause")
            tz = await _recv_type(a, TimelineOut)
            assert (tz["phase"], tz["by"], tz["why"]) == ("paused", "bob", "pause") and tz["pos"] >= 12
        await runner.cleanup()

    asyncio.run(scenario())


def test_with_pause_on_drop_off_a_closed_tab_stops_holding_the_start() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _send(a, type="room-meta", dropPause=False)
            assert (await _recv_type(a, RoomMetaOut))["meta"]["dropPause"] is False
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, TimelineOut)
            await _send(a, type="tl-ready", rev=t["rev"])
            await b.close()  # Bob never got ready
            assert (await _recv_type(a, TimelineOut))["phase"] == "playing"
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_subtitle_style_reaches_everyone_and_whoever_joins_later() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="room-meta", subStyle={"size": 150, "font": "nope"})
            for ws in (a, b):
                m = await _recv_type(ws, RoomMetaOut)
                assert m["meta"]["subStyle"] == {"size": 150} and m["user"] == "alice"
            async with websockets.connect(url) as c:
                assert (await _join(c, "carol"))["meta"]["subStyle"] == {"size": 150}
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_rooms_colors_reach_everyone_and_whoever_joins_later() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(b, type="room-meta", theme={"accent": "#93B5FF", "bg": "nope"})  # anyone can
            for ws in (a, b):
                m = await _recv_type(ws, RoomMetaOut)
                assert m["meta"]["theme"] == {"accent": "#93b5ff"} and m["user"] == "bob"
            async with websockets.connect(url) as c:
                assert (await _join(c, "carol"))["meta"]["theme"] == {"accent": "#93b5ff"}
            await _send(a, type="room-meta", theme=None)
            assert "theme" not in (await _recv_type(b, RoomMetaOut))["meta"]
        await runner.cleanup()

    asyncio.run(scenario())


async def _playing(a: ClientConnection, b: ClientConnection) -> TimelineOut:
    """Alice and Bob both playing A; the frames they saw on the way are read."""
    await _send(a, type="tl-load", item=A)
    t = await _recv_type(a, TimelineOut)
    await _recv_type(b, TimelineOut)
    await _send(a, type="tl-ready", rev=t["rev"])
    await _send(b, type="tl-ready", rev=t["rev"])
    t = await _recv_type(a, TimelineOut)
    await _recv_type(b, TimelineOut)
    assert t["phase"] == "playing"
    return t


def test_a_viewer_dropping_holds_the_room_and_their_return_lines_everyone_up() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            await b.close()
            t = await _recv_type(a, TimelineOut)
            assert (t["phase"], t["why"], t["by"], t["byNick"]) == ("waiting", "dropped", "bob", "bob")
            assert app[keys.HUB].rooms[ROOM].party.timeline.waiters == {"drop:bob"}
            await asyncio.sleep(0.15)
            async with websockets.connect(url) as b2:
                j = await _join(b2, "bob")
                t = await _recv_type(a, TimelineOut)
                assert (t["phase"], t["why"]) == ("starting", "resume")
                assert (await _recv_type(b2, TimelineOut))["rev"] == t["rev"]  # (right behind joined)
                assert j["timeline"]["why"] == "dropped"
                await _send(a, type="tl-ready", rev=t["rev"])
                await asyncio.sleep(0.05)
                assert app[keys.HUB].rooms[ROOM].party.timeline.phase == "starting"  # bob's back, and waited for
                await _send(b2, type="tl-ready", rev=t["rev"])
                assert (await _recv_type(a, TimelineOut))["phase"] == "playing"
        await runner.cleanup()

    asyncio.run(scenario())


@pytest.mark.parametrize("release", ["back-with-no-player", "setting-off", "taken-off-the-list"])
def test_a_drops_hold_ends_when_the_room_stops_waiting_for_them(release: str) -> None:
    # back-with-no-player: their player gave up during the outage, and the frame saying so never got
    # out: the hello is all there is
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _send(a, type="room-meta", name="Just us", access="list", allowed=["bob"])
            await _recv_type(a, RoomMetaOut)
            await _playing(a, b)
            await b.close()
            assert (await _recv_type(a, TimelineOut))["why"] == "dropped"
            b2 = await websockets.connect(url)
            if release == "back-with-no-player":
                await _join(b2, "bob", player=False)
            elif release == "setting-off":
                await _send(a, type="room-meta", dropPause=False)
            else:
                await _send(a, type="room-meta", name="Just us", access="list", allowed=[])
            t = await _recv_type(a, TimelineOut)
            assert t["phase"] in ("starting", "playing") and t["why"] != "dropped"
            assert not app[keys.HUB].rooms[ROOM].party.timeline.waiters
            await b2.close()
        await runner.cleanup()

    asyncio.run(scenario())


@pytest.mark.parametrize("closing", ["another-tab", "gave-up", "not-a-player"])
def test_a_page_closing_holds_nothing_when_no_viewer_is_lost(closing: str) -> None:
    # another-tab: bob has a second tab still playing; gave-up: its player failed first; not-a-player: chat only
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            c = await websockets.connect(url)
            await _join(c, "bob" if closing == "another-tab" else "cara", player=closing != "not-a-player")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, TimelineOut)
            for ws in (a, b) if closing == "not-a-player" else (a, b, c):
                await _send(ws, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(a, TimelineOut))["phase"] == "playing"
            if closing == "gave-up":
                await _send(c, type="tl-player", on=False)
            await c.close()
            await asyncio.sleep(0.15)
            assert app[keys.HUB].rooms[ROOM].party.timeline.phase == "playing"
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_last_one_out_holds_as_before_and_someone_let_go_is_no_drop() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        hubb = app[keys.HUB]
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            await _send(a, type="room-meta", name="Fridays", access="list", allowed=["bob"])
            await _recv_type(a, RoomMetaOut)
            async with websockets.connect(url) as b:
                await _join(b, "bob")
                await _playing(a, b)
                await _send(a, type="room-meta", name="Fridays", access="list", allowed=[])  # bob is let go
                await asyncio.sleep(0.2)
                assert hubb.rooms[ROOM].party.timeline.phase == "playing"
        await asyncio.sleep(0.15)  # alice, the last, leaves
        assert hubb.rooms[ROOM].party.timeline.phase == "starting"
        await runner.cleanup()

    asyncio.run(scenario())


def _silent(session: aiohttp.ClientSession, url: str) -> Awaitable[aiohttp.ClientWebSocketResponse]:
    """A socket that never answers a ping, the way one whose network died doesn't."""
    return session.ws_connect(url, autoping=False, heartbeat=None)


async def _hello(ws: aiohttp.ClientWebSocketResponse, user: str, player: bool = True) -> None:
    await ws.send_json({"type": "hello", "groupId": ROOM, "user": user, "player": player})
    while True:
        m = await asyncio.wait_for(ws.receive(), 2)
        if m.type == aiohttp.WSMsgType.TEXT and json.loads(m.data)["type"] == "joined":
            return


def test_liveness_closes_a_silent_player_socket_and_the_room_holds_once_the_grace_is_over(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(hub, "WS_FIRST_PING_S", 0.05)
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.05)
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 0.4)

    async def scenario() -> None:
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s, websockets.connect(url) as a:
            await _join(a, "alice")
            s = await _silent(http_s, url)
            await _hello(s, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, TimelineOut)
            await _send(a, type="tl-ready", rev=t["rev"])
            await s.send_json({"type": "tl-ready", "rev": t["rev"]})
            assert (await _recv_type(a, TimelineOut))["phase"] == "playing"
            t0 = time.monotonic()
            t = await _recv_type(a, TimelineOut, timeout=3.0)
            assert (t["phase"], t["why"], t["by"]) == ("waiting", "dropped", "bob")
            assert time.monotonic() - t0 < 1.4
            assert len(app[keys.HUB].rooms[ROOM].clients) == 1
            assert app[keys.HUB].rooms[ROOM].party.timeline.dropped_users() == ["bob"]
            # alice answers her pings all along: she was never in danger
            await asyncio.sleep(0.3)
            assert len(app[keys.HUB].rooms[ROOM].clients) == 1
            await s.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_liveness_leaves_a_silent_non_player_alone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(hub, "WS_FIRST_PING_S", 0.02)
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.02)
    monkeypatch.setattr(hub, "WS_RTT_PING_S", 0.02)

    async def scenario() -> None:
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s:
            s = await _silent(http_s, url)
            await _hello(s, "cara", player=False)
            await asyncio.sleep(0.4)  # many more pings than a player gets
            assert len(app[keys.HUB].rooms[ROOM].clients) == 1
            await s.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_silent_close_says_how_long_the_socket_was_quiet(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # (the line that tells a dead link from a page that stopped reading: 11-09's three closes had only the user)
    monkeypatch.setattr(hub, "WS_FIRST_PING_S", 0.05)
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.05)
    caplog.set_level("INFO", logger="watchparty")

    async def scenario() -> None:
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s:
            never = await _silent(http_s, url)
            await _hello(never, "bob")
            once = await _silent(http_s, url)
            await _hello(once, "cara")
            while True:  # cara answers her first ping, then goes quiet
                m = await asyncio.wait_for(once.receive(), 3)
                if m.type == aiohttp.WSMsgType.PING:
                    await once.pong(m.data)
                    break
            await asyncio.sleep(0.5)
            assert not app[keys.HUB].rooms[ROOM].clients
            await never.close()
            await once.close()
        await runner.cleanup()

    asyncio.run(scenario())
    lines = {
        r.getMessage().split("user=")[1].split()[0]: r.getMessage()
        for r in caplog.records
        if "closing a silent player socket" in r.getMessage()
    }
    assert set(lines) == {"bob", "cara"}
    assert "last_pong=never rtt=- " in lines["bob"] and "pings=2 " in lines["bob"]
    assert "last_pong=never" not in lines["cara"] and "rtt=-" not in lines["cara"]
    for line in lines.values():
        assert " age=" in line and " queued=0 " in line and " buffered=" in line


def test_join_and_leave_lines_say_how_the_socket_went(caplog: pytest.LogCaptureFixture) -> None:
    # 2026-11-10: "leave" and "join" two seconds apart, and nothing on who closed what or why
    caplog.set_level("INFO", logger="watchparty")
    back = {
        "how": "close",
        "code": 1006,
        "clean": False,
        "awayMs": 2600,
        "openMs": 1159000,
        "quietMs": 312,
        "tries": 1,
        "online": False,
        "hidden": True,
        "junk": "x",
    }

    async def scenario() -> None:
        runner, url, app = await _start()
        async with aiohttp.ClientSession() as http_s:
            a = await http_s.ws_connect(url)
            await _hello(a, "bob")
            await asyncio.sleep(0.1)
            await a.close()  # a goodbye: 1000
            b = await http_s.ws_connect(url)
            await b.send_json({"type": "hello", "groupId": ROOM, "user": "bob", "player": True, "back": back})
            while json.loads((await asyncio.wait_for(b.receive(), 2)).data)["type"] != "joined":
                pass
            b._writer.transport.abort()  # the connection just ends: no close frame
            for _ in range(40):
                if not app[keys.HUB].rooms[ROOM].clients:
                    break
                await asyncio.sleep(0.05)
            c = await http_s.ws_connect(url)
            await c.send_json(
                {"type": "hello", "groupId": ROOM, "user": "bob", "back": {"how": "rm -rf", "code": 1006}}
            )
            await asyncio.wait_for(c.receive(), 2)
            await c.close()
        await runner.cleanup()

    asyncio.run(scenario())
    msgs = [r.getMessage() for r in caplog.records]
    joins = [m for m in msgs if m.startswith("join group=")]
    leaves = [m for m in msgs if m.startswith("leave group=")]
    assert joins[0].endswith("user=bob clients=1")
    assert joins[1].endswith("clients=1 back=2.6s how=close open=1159.0s quiet=0.3s code=1006 tries=1 offline hidden")
    assert joins[2].endswith("user=bob clients=1")  # (an account that isn't one of ours: not logged)
    assert " code=1000 after=0s last_pong=" in leaves[0] and " rtt=" in leaves[0]
    assert " code=1006 after=0s " in leaves[1]


def test_back_note_takes_only_what_it_knows() -> None:
    assert wire.back_note(None) == "" and wire.back_note("close") == "" and wire.back_note({"how": "x"}) == ""
    assert (
        wire.back_note(
            {
                "how": "dead",
                "awayMs": "1",
                "openMs": -5,
                "quietMs": float("nan"),
                "code": True,
                "tries": 10**9,
                "clean": 1,
                "online": 0,
                "hidden": "yes",
            }
        )
        == " back=? how=dead open=? quiet=?"
    )
    assert (
        wire.back_note({"how": "connect", "awayMs": 31000, "tries": 4, "clean": True})
        == " back=31.0s how=connect open=? quiet=? tries=4 clean"
    )


def test_liveness_doesnt_take_a_new_player_for_a_silent_one(monkeypatch: pytest.MonkeyPatch) -> None:
    # (the pings a socket missed while it wasn't a player: seconds apart, and none since it became one)
    monkeypatch.setattr(hub, "WS_FIRST_PING_S", 0.05)
    monkeypatch.setattr(hub, "PLAYER_PING_S", 0.05)

    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice", player=False)
            await asyncio.sleep(0.3)
            await _send(a, type="tl-player", on=True)
            await asyncio.sleep(0.4)
            assert len(app[keys.HUB].rooms[ROOM].clients) == 1
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_room_and_everything_it_holds_survive_a_restart() -> None:
    """A deploy restarts the server: each room comes back.

    With its name and creator, who can join, its settings, its own emote sets, its shows, each member's streaming-only
    choice and its paused timeline; an unnamed room that only has shows comes back too.
    """
    from helpers import emote_entry

    from watchparty.chat.emotepoll import refresh_emotes

    path = scratch_path("history.json")
    S1, S2, E1, E2 = "1" * 32, "2" * 32, "e" * 32, "f" * 32
    OTHER = "room:klmnpqrstu"

    async def fetch(set_id: str) -> list[Json]:
        return {"global": [emote_entry("KEKW", "k1")], "abc123": [emote_entry("RoomOnly", "r1")]}[set_id]

    async def start() -> tuple[web.AppRunner, str, web.Application]:
        app = create_app(default_cfg(), scratch_path(), "", history_path=path, emote_fetcher=fetch)
        runner, base = await serve(app)
        return runner, base, app

    async def scenario() -> None:
        runner, base, app = await start()
        loop = asyncio.get_running_loop()
        body = {"name": "Kept", "shows": [{"series": S1, "next": E1}], "access": "list", "allowed": ["bob"]}
        st, _, got = await loop.run_in_executor(
            None,
            lambda: http(
                base + "/rooms",
                json.dumps(body).encode(),
                {"X-Watchparty-User": "alice", "Content-Type": "application/json"},
            ),
        )
        assert st == 200
        group = "room:" + json.loads(got)["id"]
        async with websockets.connect(chat_ws(base)) as a, websockets.connect(chat_ws(base)) as b:
            await _join(a, "alice", group)
            await _join(b, "bob", group)
            await _send(
                b,
                type="room-meta",
                dropPause=False,
                duck={"on": True, "db": 99},
                gifFilter="high",
                theme={"bg": "#102030"},
            )  # anyone can
            m = await _recv_type(a, RoomMetaOut)
            assert m["meta"]["dropPause"] is False and m["meta"]["duck"] == {"on": True, "db": 30}
            assert m["user"] == "bob" and m["meta"]["gifFilter"] == "high"
            await _send(a, type="room-meta", emoteSets=["abc123"])
            await _recv_type(a, EmotesOut)
            await _send(b, type="shows", op="next", series=S1, next=E2)
            at = (await _recv_type(a, ShowsOut))["shows"][0]["nextAt"]
            await _send(a, type="copy-pref", streamOnly=True)
            await _recv_type(a, CopyPrefOut)
            await _send(a, type="tl-load", item=A, pos=30, play=False, audio=2)
            t = await _recv_type(a, TimelineOut)
            await _send(a, type="tl-ready", rev=t["rev"])
            await _send(b, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(a, TimelineOut))["phase"] == "paused"
        assert app[keys.HUB].room(OTHER).party.shows_edit("add", S2, E1, who="alice")
        await runner.cleanup()  # a deploy: flushed on the way down

        runner, base, app = await start()
        await refresh_emotes(app)  # the startup poll
        room = app[keys.HUB].rooms[group]
        m = room.party.meta
        assert (m["name"], m["by"], m["access"], m["allowed"]) == ("Kept", "alice", "list", ["bob"])
        assert room.expire is None and room.party.stream_only == {"alice"}
        assert app[keys.HUB].rooms[OTHER].party.shows == [{"series": S2, "next": E1, "by": "alice"}]
        async with websockets.connect(chat_ws(base)) as b:
            j = await _join(b, "bob", group)
            assert j["meta"]["dropPause"] is False and j["meta"]["duck"] == {"on": True, "db": 30}
            assert j["meta"]["emoteSets"] == ["abc123"] and j["meta"]["gifFilter"] == "high"
            assert j["meta"]["theme"] == {"bg": "#102030"}
            assert j["shows"] == [{"series": S1, "next": E2, "by": "alice", "nextAt": at}]
            t = j["timeline"]
            assert (t["item"], t["pos"], t["phase"], t["audio"]) == (A, 30, "paused", 2) and "shows" not in t
            st, _, got = await asyncio.get_running_loop().run_in_executor(
                None, http, base + "/emotes.json?room=" + group[5:]
            )
            assert st == 200 and list(json.loads(got)["emotes"]) == ["RoomOnly"]
            assert j["emoteRev"] == json.loads(got)["rev"]
        async with websockets.connect(chat_ws(base)) as a:
            await _join(a, "alice", group)
            await _send(a, type="room-meta", name="")  # unnamed: a passing room again
            m = (await _recv_type(a, RoomMetaOut))["meta"]
            assert "name" not in m and m["by"] == "alice"  # (its creator stays: review R1)
        await asyncio.sleep(0.2)
        assert room.expire is not None  # now it goes once empty long enough
        await runner.cleanup()

    asyncio.run(scenario())


def test_creating_a_room_takes_its_settings() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        rid, _ = app[keys.HUB].parties.create("alice", "Fridays", [], drop_pause=False, duck={"on": False, "db": 7})
        assert app[keys.HUB].rooms["room:" + rid].party.meta["duck"] == {"on": False, "db": 7}
        assert app[keys.HUB].rooms["room:" + rid].party.meta["dropPause"] is False
        rid, _ = app[keys.HUB].parties.create("alice", "Saturdays", [])
        assert set(app[keys.HUB].rooms["room:" + rid].party.meta) == {"name", "by", "created"}
        await runner.cleanup()

    asyncio.run(scenario())


def test_only_players_count_and_only_players_steer() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as chat:
            await _join(a, "alice")
            await _join(chat, "carol", player=False)  # chat only: no player
            await _send(chat, type="tl-load", item=A)
            assert not [f for f in await until_mark(a, chat) if f["type"] == "timeline"]
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(chat, TimelineOut)  # she still sees it
            assert t["phase"] == "starting"
            await _send(a, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(chat, TimelineOut))["phase"] == "playing"  # and isn't waited for
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_player_that_gives_up_stops_holding_the_start_and_can_come_back() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, TimelineOut)
            await _send(a, type="tl-ready", rev=t["rev"])
            await _send(b, type="tl-player", on=False)  # Bob's player failed
            assert (await _recv_type(a, TimelineOut))["phase"] == "playing"
            await _send(b, type="tl-cmd", op="pause")  # no longer steers either
            assert not [f for f in await until_mark(a, b) if f["type"] == "timeline"]
            await _send(b, type="tl-player", on=True)  # Retry
            await _send(b, type="tl-cmd", op="pause")
            assert (await _recv_type(a, TimelineOut))["phase"] == "paused"
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_rooms_shows_go_to_everyone() -> None:
    S1, E1, E2 = "1" * 32, "e" * 32, "f" * 32

    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(b, type="shows", op="add", series=S1, next=E1)  # before anything plays
            got = (await _recv_type(a, ShowsOut))["shows"]
            at1 = got[0].pop("nextAt")  # when its next was set (room.js healNext)
            assert got == [{"series": S1, "next": E1, "by": "bob"}] and at1 > 0
            await _recv_type(b, ShowsOut)  # the sender hears it too
            await _send(a, type="shows", op="next", series=S1, next=E2)
            got = (await _recv_type(b, ShowsOut))["shows"][0]
            assert got["next"] == E2 and got["nextAt"] >= at1
            await _send(a, type="shows", op="next", series="9" * 32, next=E1)  # a no-op: nobody hears of it
            heard = await until_mark(b, a)
            assert not [f for f in heard if f["type"] in ("shows", "timeline")]  # (and it isn't playback)
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_page_whose_player_failed_still_edits_the_shows() -> None:
    """R2: the shows edit was dropped from a socket that isn't a counted player."""

    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(b, type="tl-player", on=False)
            await _send(b, type="shows", op="add", series="1" * 32, next="e" * 32)
            assert (await _recv_type(a, ShowsOut))["shows"][0]["series"] == "1" * 32
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_room_saved_while_playing_comes_back_lined_up_where_it_was(monkeypatch: pytest.MonkeyPatch) -> None:
    """R3: it came back playing from its old `at`, jumped ahead by the downtime."""
    path = scratch_path("history.json")
    clock = {"now": 1_700_000_000_000}
    monkeypatch.setattr(wire, "now_ms", lambda: clock["now"])

    async def scenario() -> None:
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            await _send(a, type="tl-load", item=A, pos=100)
            t = await _recv_type(a, TimelineOut)
            await _send(a, type="tl-ready", rev=t["rev"])
            assert (await _recv_type(a, TimelineOut))["phase"] == "playing"
            clock["now"] += START_LEAD_MS + 30_000  # 30 s in
        await runner.cleanup()
        clock["now"] += 600_000  # down for 10 minutes
        runner, url, _ = await _start(path)
        async with websockets.connect(url) as b:
            t = (await _join(b, "bob"))["timeline"]
            assert t["phase"] == "starting" and abs(t["pos"] - 130) < 0.01
        await runner.cleanup()

    asyncio.run(scenario())


async def _playing_with_a_queue(a: ClientConnection, b: ClientConnection) -> TimelineOut:
    """Both playing item A with B queued; the timeline frame (phase playing)."""
    await _send(a, type="tl-load", item=A, queue=[B])
    t = await _recv_type(a, TimelineOut)
    await _recv_type(b, TimelineOut)
    await _send(a, type="tl-ready", rev=t["rev"])
    await _send(b, type="tl-ready", rev=t["rev"])
    t = await _recv_type(a, TimelineOut)
    await _recv_type(b, TimelineOut)
    assert t["phase"] == "playing"
    return t


def test_up_next_reaches_both_sockets_and_keeps_the_rev() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            t = await _playing_with_a_queue(a, b)
            await _send(a, type="tl-next", op="arm", item=A, rev=t["rev"], pos=95)
            ta, tb = await _recv_type(a, TimelineOut), await _recv_type(b, TimelineOut)
            assert ta["nextAt"] == tb["nextAt"] == 95 and ta["stay"] == tb["stay"] == ""
            assert ta["rev"] == t["rev"]
            await _send(b, type="tl-next", op="stay", item=A, rev=t["rev"])
            ta, tb = await _recv_type(a, TimelineOut), await _recv_type(b, TimelineOut)
            assert ta["nextAt"] is None and tb["nextAt"] is None
            assert ta["stay"] == tb["stay"] == "bob" and ta["rev"] == t["rev"]
            await _send(a, type="tl-ended", rev=t["rev"])  # the rev is still good: the room stops
            ta = await _recv_type(a, TimelineOut)
            await _recv_type(b, TimelineOut)
            assert (ta["phase"], ta["why"], ta["queue"], ta["stay"]) == ("paused", "ended", [B], "")
            await _send(b, type="tl-next", op="go", item=A, rev=ta["rev"])  # Play next
            ta = await _recv_type(a, TimelineOut)
            assert (ta["item"], ta["why"], ta["queue"]) == (B, "next", [])
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_failed_player_cant_steer_up_next() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            t = await _playing_with_a_queue(a, b)
            await _send(b, type="tl-player", on=False)
            await _send(b, type="tl-next", op="go", item=A, rev=t["rev"])
            await _send(b, type="tl-next", op="stay", item=A, rev=t["rev"])
            await _send(b, type="clock", c=2)  # answered after those two were handled
            await _recv_type(b, ClockOut)
            tl = app[keys.HUB].rooms[ROOM].party.timeline
            assert (tl.item, tl.stay) == (A, "")
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_stale_seek_or_go_gets_the_sender_the_rooms_real_state_and_nobody_else() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            t = await _playing_with_a_queue(a, b)
            await _send(b, type="tl-cmd", op="seek", pos=30, rev=t["rev"])
            t2 = await _recv_type(a, TimelineOut)
            await _recv_type(b, TimelineOut)
            await _send(a, type="tl-cmd", op="seek", pos=200, rev=t["rev"])  # made before Bob's
            back = await _recv_type(a, TimelineOut)
            assert (back["rev"], back["pos"]) == (t2["rev"], 30)
            await _send(a, type="tl-next", op="go", item=A, rev=t["rev"])  # so was this Play next
            echo = await _recv_type(a, TimelineOut)
            assert (echo["item"], echo["rev"], echo["pos"]) == (A, t2["rev"], 30)
            assert not [f for f in await until_mark(b, a) if f["type"] == "timeline"]  # nobody else hears of them
        await runner.cleanup()

    asyncio.run(scenario())


def test_an_empty_room_waits_room_grace_min() -> None:
    async def scenario() -> None:
        cfg = checked_cfg({"roomGraceMin": 90})
        runner, url, app = await _start(cfg=cfg)
        h = app[keys.HUB]
        async with websockets.connect(url) as a:
            await _join(a, "alice")
        await asyncio.sleep(0.2)
        loop = asyncio.get_running_loop()
        expire = h.rooms[ROOM].expire
        assert expire is not None and abs(expire.when() - loop.time() - 90 * 60) < 5
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_room_page_is_served_at_room_and_room_id() -> None:
    async def scenario() -> None:
        runner, url, _ = await _start()
        base = url[:-3].replace("ws://", "http://", 1)
        loop = asyncio.get_running_loop()
        get = lambda path: loop.run_in_executor(None, lambda: http(base + path))
        for path in ("/room", "/room/k3x9q2m7pa"):
            st, hdrs, body = await get(path)
            assert st == 200 and "<title>Watch Party</title>" in body and "'room.js', 'room-sync.js'" in body, path
            assert hdrs["Cache-Control"] == "private, no-cache"
        for bad in ("/room/AB", "/room/x", "/room/..%2Fadmin", "/room/k3x9q2m7pa/extra"):
            assert (await get(bad))[0] == 404, bad
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_start_says_who_it_waits_for_and_a_viewers_second_tab_holds_nobody(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("INFO", logger="watchparty")

    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b1, websockets.connect(url) as b2:
            await _join(a, "alice")
            await _join(b1, "bob")
            j = await _join(b2, "bob")  # bob's second tab (in the background, say)
            assert j["timeline"]["waitingFor"] == []  # nothing loaded: nobody waited for
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, TimelineOut)
            assert t["phase"] == "starting" and [w["user"] for w in t["waitingFor"]] == ["alice", "bob"]
            assert t["waitingFor"][0]["name"] == "ali"
            await _send(a, type="tl-ready", rev=t["rev"])
            w = await _recv_type(b1, TlWaitingOut)  # no new timeline: just who's left
            assert w["rev"] == t["rev"] and w["waitingFor"] == [{"user": "bob", "name": "bob"}]
            await _send(b1, type="tl-ready", rev=t["rev"])  # b2 never gets ready
            t = await _recv_type(a, TimelineOut)
            assert t["phase"] == "playing" and t["waitingFor"] == []
            await _send(b2, type="tl-wait", rev=t["rev"], on=True)  # the duplicate "stalls"
            assert not [f for f in await until_mark(a, b2) if f["type"] == "timeline"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_start_that_waited_long_is_logged_with_who_held_it(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    caplog.set_level("INFO", logger="watchparty")
    monkeypatch.setattr(hub, "GATE_LOG_S", 0)

    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")
            await _join(b, "bob")
            await _send(a, type="tl-load", item=A)
            t = await _recv_type(a, TimelineOut)
            await _send(a, type="tl-ready", rev=t["rev"])
            await _recv_type(a, TlWaitingOut)
            await _send(a, type="tl-cmd", op="pause")  # gave up waiting for bob
            await _recv_type(a, TimelineOut)
        await runner.cleanup()

    asyncio.run(scenario())
    lines = [r.getMessage() for r in caplog.records if "room start waited" in r.getMessage()]
    assert len(lines) == 1 and "for=bob then=paused/pause" in lines[0], lines


# ---- a drop with no goodbye: the room plays on for a grace, and the return is reconciled (2026-11-10) ----
async def _rehello(ws: ClientConnection, user: str, play: Play) -> JoinedOut:
    await ws.send(json.dumps({"type": "hello", "groupId": ROOM, "user": user, "player": True, "play": play}))
    return await _recv_type(ws, JoinedOut)


def _room_pos(t: TimelineWire, now: int) -> float:
    return t["pos"] + max(0, now - t["at"]) / 1000


def test_a_socket_dying_without_a_goodbye_plays_on_and_a_return_on_the_clock_changes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 0.3)

    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            t = await _playing(a, b)
            tl = app[keys.HUB].rooms[ROOM].party.timeline
            b.transport.abort()  # no close frame: the link died
            for _ in range(200):  # (until the server notices)
                if tl.in_grace("bob"):
                    break
                await asyncio.sleep(0.01)
            assert tl.phase == "playing" and tl.rev == t["rev"] and tl.in_grace("bob")
            assert not [f for f in await until_mark(a) if f["type"] == "timeline"]  # alice plays on
            async with websockets.connect(url) as b2:
                now = wire.now_ms()
                await _rehello(b2, "bob", {"item": A, "pos": _room_pos(t, now), "at": now, "playing": True})
                await asyncio.sleep(0.4)  # past the grace too: nothing ever stopped
                assert not [f for f in await until_mark(a) if f["type"] == "timeline"]
                assert tl.phase == "playing" and tl.rev == t["rev"] and not tl.drops
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_return_inside_the_grace_behind_lines_everyone_up_there(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 5)

    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            t = await _playing(a, b)
            await asyncio.sleep(0.3)
            tl = app[keys.HUB].rooms[ROOM].party.timeline
            b.transport.abort()
            for _ in range(200):  # (until the server notices)
                if tl.in_grace("bob"):
                    break
                await asyncio.sleep(0.01)
            async with websockets.connect(url) as b2:
                now = wire.now_ms()
                behind = max(0.0, round(_room_pos(t, now) - 0.2 - timeline.RECON_SLACK_S, 3))
                await _rehello(b2, "bob", {"item": A, "pos": behind, "at": now, "playing": False})
                got = await _recv_type(a, TimelineOut)
                assert (got["phase"], got["why"], got["by"]) == ("starting", "recon", "bob")
                assert got["pos"] >= 0 and got["pos"] <= _room_pos(t, now)
        await runner.cleanup()

    asyncio.run(scenario())


def test_no_return_inside_the_grace_holds_the_room(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 0.3)

    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            await _playing(a, b)
            t0 = time.monotonic()
            b.transport.abort()
            got = await _recv_type(a, TimelineOut, timeout=2.0)
            assert (got["phase"], got["why"], got["by"]) == ("waiting", "dropped", "bob")
            assert time.monotonic() - t0 >= 0.25
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_others_hear_at_once_of_a_dropped_link_and_of_the_return(monkeypatch: pytest.MonkeyPatch) -> None:
    """The room plays on for the grace: until now nothing on the other screens said why they went quiet."""
    monkeypatch.setattr(timeline, "DROP_GRACE_S", 0.6)

    def bob(f: CopyStatesOut) -> list[tuple[str, str | None, str]]:
        return [(u["state"], u["item"], u["name"]) for u in f["users"] if u["user"] == "bob"]

    async def scenario() -> None:
        runner, url, _ = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "alice")
            b = await websockets.connect(url)
            await _join(b, "bob")
            t = await _playing(a, b)
            b.transport.abort()
            assert bob(await _recv_type(a, CopyStatesOut)) == [("away", None, "bob")]
            async with websockets.connect(url) as b2:
                now = wire.now_ms()
                await _rehello(b2, "bob", {"item": A, "pos": _room_pos(t, now), "at": now, "playing": True})
                assert bob(await _recv_type(a, CopyStatesOut)) == []  # (back: their page says the rest)
                b2.transport.abort()
                assert bob(await _recv_type(a, CopyStatesOut)) == [("away", None, "bob")]
                assert (await _recv_type(a, TimelineOut, timeout=2.0))["why"] == "dropped"
                assert bob(await _recv_type(a, CopyStatesOut)) == []  # the timeline says it from here
        await runner.cleanup()

    asyncio.run(scenario())


def test_clean_play_takes_only_a_well_formed_report() -> None:
    good = {"item": A, "pos": 12.34567, "at": 1_700_000_000_000, "playing": True, "x": 1}
    assert wire.clean_play(good) == {"item": A, "pos": 12.346, "at": 1_700_000_000_000, "playing": True}
    odd = wire.clean_play(dict(good, playing="yes"))
    assert odd is not None and odd["playing"] is False
    for bad in (
        None,
        "x",
        dict(good, item="A" * 32),
        dict(good, item=None),
        dict(good, pos=-1),
        dict(good, pos=True),
        dict(good, pos=float("nan")),
        dict(good, at="1"),
        dict(good, at=-5),
        dict(good, pos=1e7),
    ):
        assert wire.clean_play(bad) is None, bad


def test_the_log_says_what_the_room_played_and_where_it_left_each_item(caplog: pytest.LogCaptureFixture) -> None:
    """2026-11-10: the room switched shows at 96% of an episode and nothing on the server said so."""

    async def scenario() -> None:
        runner, url, _ = await _start()
        with caplog.at_level("INFO", logger="watchparty"):
            async with websockets.connect(url) as a, websockets.connect(url) as b:
                await _join(a, "alice")
                await _join(b, "bob")
                await _send(a, type="tl-load", item=A, pos=2690)
                t = await _recv_type(a, TimelineOut)
                await _send(a, type="tl-ready", rev=t["rev"])
                await _send(b, type="tl-ready", rev=t["rev"])
                t = await _recv_type(a, TimelineOut)  # playing: no line of its own
                await _send(b, type="tl-cmd", op="pause", via="key")
                t = await _recv_type(a, TimelineOut)
                await _send(b, type="tl-cmd", op="seek", via="made up", pos=2697, rev=t["rev"])
                await _recv_type(a, TimelineOut)
                await _send(a, type="tl-load", item=B, pos=0)
                await _recv_type(a, TimelineOut)
                await _send(a, type="shows", op="add", series=A, next=A)
                await _recv_type(a, ShowsOut)
                await _send(b, type="shows", op="next", series=A, next=B)
                await _recv_type(a, ShowsOut)
        lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith(("timeline ", "shows "))]
        assert (
            lines[0]
            == "timeline group=%s by=alice op=tl-load item=aaaaaaaa pos=2690 phase=starting why=load from=-@0" % ROOM
        )
        assert lines[1].startswith("timeline group=%s by=bob op=tl-cmd/pause item=aaaaaaaa pos=" % ROOM)
        assert lines[1].endswith("phase=paused why=pause via=key")
        assert lines[2].startswith(
            "timeline group=%s by=bob op=tl-cmd/seek item=aaaaaaaa pos=2697 phase=paused why=seek from=@2690" % ROOM
        )
        assert "via" not in lines[2]
        assert lines[3].startswith(
            "timeline group=%s by=alice op=tl-load item=bbbbbbbb pos=0 phase=starting why=load from=aaaaaaaa@2697"
            % ROOM
        )
        assert lines[4:] == [
            "shows group=%s by=alice op=add +aaaaaaaa" % ROOM,
            "shows group=%s by=bob op=next aaaaaaaa next=aaaaaaaa>bbbbbbbb" % ROOM,
        ]
        assert len(lines) == 6
        await runner.cleanup()

    asyncio.run(scenario())


def test_shows_note_and_timeline_note_say_only_what_changed() -> None:
    x, y = cast("ShowWire", {"series": A, "next": A}), cast("ShowWire", {"movie": B})
    assert hub.shows_note([x], [x, y]) == "+bbbbbbbb"
    assert hub.shows_note([x, y], [y]) == "-aaaaaaaa"
    assert hub.shows_note([x, y], [y, x]) == "order=bbbbbbbb,aaaaaaaa"
    assert hub.shows_note([x], [x]) == "-"
    tl = timeline.Timeline()
    assert hub.timeline_note((None, "idle", 0, "", 0), tl, 0, "tl-ready") == ""  # nothing moved
    tl.item, tl.phase, tl.why, tl.rev, tl.pos = A, "playing", "load", 3, 5.0
    assert hub.timeline_note((A, "starting", 5.0, "load", 2), tl, 0, "tl-ready") == ""  # the start itself
    tl.why = "buffering"
    assert hub.timeline_note((A, "waiting", 5.0, "buffering", 2), tl, 0, "tl-wait") == ""  # back after a stall
    tl.phase = "waiting"
    assert (
        hub.timeline_note((A, "playing", 5.0, "load", 2), tl, 0, "tl-wait")
        == "op=tl-wait item=aaaaaaaa pos=5 phase=waiting why=buffering"
    )  # who stalled it: a line


def test_naming_a_passing_room_past_the_cap_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # a hello to any unused room id makes a room, and a name keeps it for good: without this, one
    # account could keep rooms past ROOMS_MAX and fill the server for everyone
    from watchparty.room import rooms

    monkeypatch.setattr(rooms, "ROOMS_MAX", 2)

    async def scenario() -> None:
        runner, url, app = await _start()
        parties = app[keys.HUB].parties
        async with websockets.connect(url) as a:
            for i in range(2):
                parties.create("alice", "kept %d" % i, [])
            await _join(a, "mallory", group="room:passing0001")
            await _send(a, type="room-meta", name="mine now", dropPause=False)
            assert (await _recv_type(a, ErrorOut))["reason"] == "rooms-full"
            meta = (await _recv_type(a, RoomMetaOut))["meta"]  # the rest of the edit still saves
            assert meta.get("name", "") == "" and meta["dropPause"] is False
            room = app[keys.HUB].rooms["room:passing0001"]
            assert not room.party.kept
            # a room that is kept already can still be renamed at the cap
            kept = next(r for g, r in app[keys.HUB].rooms.items() if r.party.kept)
            assert await parties.edit(kept, "alice", cast("RoomMetaIn", {"name": "renamed"}))
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_room_page_and_admin_cannot_be_framed_by_another_site() -> None:
    async def scenario() -> None:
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


def test_a_guest_cant_take_a_room_or_unkeep_it() -> None:
    async def scenario() -> None:
        runner, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "alice")  # her link: a room nobody created
            await _join(b, "bob")
            room = app[keys.HUB].rooms[ROOM]
            assert room.party.meta["by"] == "alice"
            # bob's edit doesn't make him its creator, so he can't lock alice out
            await _send(b, type="room-meta", name="Bob's now", access="list", allowed=["bob"])
            meta = (await _recv_type(a, RoomMetaOut))["meta"]
            assert meta["by"] == "alice" and meta.get("access") is None and meta["name"] == "Bob's now"
            # he renames it, but can't take the name away (that would let it be wiped: creator-only delete)
            await _send(b, type="room-meta", name="", dropPause=False)
            meta = (await _recv_type(a, RoomMetaOut))["meta"]
            assert meta["name"] == "Bob's now" and meta["dropPause"] is False and room.party.kept
            await _send(a, type="room-meta", name="")
            assert "name" not in (await _recv_type(a, RoomMetaOut))["meta"]  # alice can
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_room_with_its_own_emote_sets_gets_its_own_map() -> None:
    from helpers import emote_entry

    from watchparty.chat.emotepoll import refresh_emotes

    sets = {"global": [emote_entry("KEKW", "k1")], "abc123": [emote_entry("RoomOnly", "r1")]}

    async def fetch(set_id: str) -> list[Json]:
        return sets[set_id]

    async def scenario() -> None:
        app = create_app(default_cfg(), scratch_path(), "", emote_fetcher=fetch)
        runner, base = await serve(app)
        url, loop = chat_ws(base), asyncio.get_running_loop()

        async def emotes_json(q: str = "") -> EmotesJson:
            st, _, body = await loop.run_in_executor(None, http, base + "/emotes.json" + q)
            assert st == 200
            return json.loads(body)

        await refresh_emotes(app)  # the server's (default) sets
        default = await emotes_json()
        assert list(default["emotes"]) == ["KEKW"]
        async with websockets.connect(url) as a, websockets.connect(url) as s:
            assert (await _join(a, "alice"))["emoteRev"] == default["rev"]
            sp = await _join(s, "sam", group="room:otherroom1")  # a room with no sets of its own
            await _send(a, type="room-meta", emoteSets=["abc123", "global", "../evil"])
            assert (await _recv_type(a, RoomMetaOut))["meta"]["emoteSets"] == ["abc123", "global"]
            rev = (await _recv_type(a, EmotesOut))["rev"]  # told at once, not at the next poll
            mine = await emotes_json("?room=k3x9q2m7pa")
            assert mine["rev"] == rev != default["rev"] and list(mine["emotes"]) == ["RoomOnly", "KEKW"]
            assert await emotes_json("?room=otherroom1") == default  # a room without any: the server's
            assert await emotes_json("?room=../x") == default
            # a sticker of the room's own emote is good here
            await a.send('{"type":"sticker","e":"RoomOnly","s":1,"x":0.5,"y":0.5}')
            assert (await _recv_type(a, StickerOut))["e"] == "RoomOnly"
            # a rejoin is told the room's rev; the other room keeps the server's
            b = await websockets.connect(url)
            assert (await _join(b, "bob"))["emoteRev"] == rev
            await b.close()
            assert sp["emoteRev"] == default["rev"]
            # a poll that changes the default tells the other room, not the room on its own sets
            sets["global"] = [emote_entry("KEKW", "k2")]
            await refresh_emotes(app)
            assert (await _recv_type(s, EmotesOut))["rev"] == app[keys.EMOTES].rev
            got = await _recv_type(a, EmotesOut)  # the room's map has KEKW too: changed
            assert got["rev"] == (await emotes_json("?room=k3x9q2m7pa"))["rev"]
            # clearing them: back on the server's
            await _send(a, type="room-meta", emoteSets=[])
            await _recv_type(a, RoomMetaOut)
            assert (await _recv_type(a, EmotesOut))["rev"] == app[keys.EMOTES].rev
            assert await emotes_json("?room=k3x9q2m7pa") == await emotes_json()
        await runner.cleanup()

    asyncio.run(scenario())
