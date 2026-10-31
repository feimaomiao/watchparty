"""The homepage's rooms (GET /rooms.json, POST /rooms, DELETE /rooms/<id>) and room-meta (Edit room)."""
import asyncio, json
import pytest
import websockets
import aiohttp
import watchparty_server as wps
from helpers import default_cfg, scratch_path, serve
from watchparty_server import create_app

S1, E1 = "1" * 32, "e" * 32


async def _start(history_path=None, identity_check=None, cfg=None):
    app = create_app(cfg or default_cfg(), scratch_path(), "", history_path=history_path, identity_check=identity_check)
    runner, base = await serve(app)
    return runner, base, app


async def _recv_type(ws, t, timeout=2.0):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


def test_create_list_rename_and_delete_a_room():
    async def scenario():
        runner, base, app = await _start()
        H = {"X-Watchparty-User": "alice"}
        async with aiohttp.ClientSession() as s:
            r = await s.post(base + "/rooms", json={"name": "  Movie nights ", "shows": [{"series": S1, "next": E1}, {"series": "junk"}]}, headers=H)
            assert r.status == 200
            rid = (await r.json())["id"]
            assert wps._ROOM_ID_RE.match(rid) and (await r.json())["name"] == "Movie nights"
            rooms = (await (await s.get(base + "/rooms.json", headers=H)).json())["rooms"]
            assert [(x["id"], x["name"], x["by"], x["kept"], x["shows"], x["people"]) for x in rooms] == \
                [(rid, "Movie nights", "alice", True, [{"series": S1, "next": E1, "by": "alice"}], [])]
            room = app["hub"].rooms["room:" + rid]
            assert room.expire is None                                  # named: kept, no wipe timer
            r2 = await (await s.post(base + "/rooms", json={}, headers={"X-Watchparty-User": "bob"})).json()
            assert r2["name"] == "bob's room"
            ws_url = base.replace("http://", "ws://", 1) + "/ws"
            async with websockets.connect(ws_url) as a, websockets.connect(ws_url) as b:
                await a.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice", "player": True}))
                j = await _recv_type(a, "joined")
                assert j["meta"]["name"] == "Movie nights" and j["timeline"]["shows"][0]["series"] == S1
                await b.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "bob"}))
                await _recv_type(b, "joined")
                rooms = (await (await s.get(base + "/rooms.json", headers=H)).json())["rooms"]
                assert rooms[0]["id"] == rid and sorted(rooms[0]["people"]) == ["alice", "bob"]      # people-in-it first
                await b.send(json.dumps({"type": "room-meta", "name": "Film Fridays"}))
                assert (await _recv_type(a, "room-meta"))["meta"]["name"] == "Film Fridays"
                await a.send(json.dumps({"type": "tl-shows", "op": "set", "shows": []}))
                assert (await _recv_type(b, "timeline"))["shows"] == []
                r = await s.delete(base + "/rooms/" + rid, headers=H)
                assert r.status == 204
                assert (await _recv_type(a, "room-deleted"))["user"] == "alice"
            assert "room:" + rid not in app["hub"].rooms
            assert (await s.delete(base + "/rooms/" + rid, headers=H)).status == 404
            assert (await s.delete(base + "/rooms/BAD", headers=H)).status == 404
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_room_list_needs_a_jellyfin_sign_in():
    async def scenario():
        async def identify(token):
            return {"g00dtoken0123456789": "alice"}.get(token, "")
        runner, base, _ = await _start(identity_check=identify)
        async with aiohttp.ClientSession() as s:
            assert (await s.get(base + "/rooms.json")).status == 401
            assert (await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "badtoken0123456789"})).status == 401
            assert (await s.post(base + "/rooms", json={}, headers={"X-Jellyfin-Token": "badtoken0123456789"})).status == 401
            assert (await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "g00dtoken0123456789"})).status == 200
            r = await (await s.post(base + "/rooms", json={"name": "x"}, headers={"X-Jellyfin-Token": "g00dtoken0123456789"})).json()
            rooms = (await (await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "g00dtoken0123456789"})).json())["rooms"]
            assert rooms[0]["id"] == r["id"] and rooms[0]["by"] == "alice"
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_named_room_survives_a_restart_and_unnaming_it_lets_it_go(monkeypatch):
    path = scratch_path("history.json")
    async def scenario():
        runner, base, app = await _start(history_path=path)
        async with aiohttp.ClientSession() as s:
            rid = (await (await s.post(base + "/rooms", json={"name": "Kept", "shows": [{"series": S1, "next": E1}]},
                                       headers={"X-Watchparty-User": "alice"})).json())["id"]
        await runner.cleanup()                                          # a deploy
        runner, base, app = await _start(history_path=path)
        room = app["hub"].rooms.get("room:" + rid)
        assert room is not None and room.meta["name"] == "Kept" and room.expire is None
        assert room.timeline.shows[0]["next"] == E1
        ws_url = base.replace("http://", "ws://", 1) + "/ws"
        async with websockets.connect(ws_url) as a:
            await a.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice"}))
            await _recv_type(a, "joined")
            await a.send(json.dumps({"type": "room-meta", "name": ""}))       # unnamed: a passing room again
            assert (await _recv_type(a, "room-meta"))["meta"] == {}
        await asyncio.sleep(0.2)
        assert room.expire is not None                                  # now it goes once empty long enough
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_homepage_is_the_room_page():
    async def scenario():
        runner, base, _ = await _start()
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/")
            assert r.status == 200 and "<title>Watch party</title>" in await r.text()
        await runner.cleanup()
    asyncio.run(scenario())
