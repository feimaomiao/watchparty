"""The homepage's rooms (GET /rooms.json, POST /rooms, DELETE /rooms/<id>) and room-meta (its Settings)."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import TYPE_CHECKING, TypedDict

import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, own_scripts, scratch_path, serve
from helpers import recv_type as _recv_type

from watchparty import keys
from watchparty.app import create_app
from watchparty.messages import (
    CopyPrefOut,
    CopyStatesOut,
    ErrorOut,
    JoinedOut,
    MsgOut,
    RoomDeletedOut,
    RoomMetaOut,
    ShowsOut,
)
from watchparty.room import rooms

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

    from watchparty.config import Config
    from watchparty.identity import AdminCheck, Whoami
    from watchparty.room.rooms import RoomCard


class RoomsJson(TypedDict):
    """GET /rooms.json."""

    rooms: list[RoomCard]
    admin: bool


S1, E1 = "1" * 32, "e" * 32


async def _nobody_is_admin(token: str) -> bool:
    return False


async def _start(
    history_path: str | None = None,
    identity_check: Whoami | None = None,
    cfg: Config | None = None,
    admin_check: AdminCheck = _nobody_is_admin,
) -> tuple[web.AppRunner, str, web.Application]:
    """admin_check: /rooms.json asks it once sign-in checks are on (a fake: the real one asks Jellyfin)."""
    app = create_app(
        cfg or default_cfg(),
        scratch_path(),
        "",
        history_path=history_path,
        identity_check=identity_check,
        admin_check=admin_check,
    )
    runner, base = await serve(app)
    return runner, base, app


def test_create_list_rename_and_delete_a_room(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level("INFO", logger="watchparty")

    async def scenario() -> None:
        runner, base, app = await _start()
        H = {"X-Watchparty-User": "alice"}
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/rooms",
                json={"name": "  Movie nights ", "shows": [{"series": S1, "next": E1}, {"series": "junk"}]},
                headers=H,
            )
            assert r.status == 200
            rid = (await r.json())["id"]
            assert rooms._ROOM_ID_RE.match(rid) and (await r.json())["name"] == "Movie nights"
            listed = (await (await s.get(base + "/rooms.json", headers=H)).json())["rooms"]
            assert [(x["id"], x["name"], x["by"], x["shows"], x["people"]) for x in listed] == [
                (rid, "Movie nights", "alice", [{"series": S1, "next": E1, "by": "alice"}], [])
            ]
            room = app[keys.HUB].rooms["room:" + rid]
            assert room.expire is None  # named: kept, no wipe timer
            r2 = await (await s.post(base + "/rooms", json={}, headers={"X-Watchparty-User": "bob"})).json()
            assert r2["name"] == "bob's room"
            ws_url = chat_ws(base)
            async with websockets.connect(ws_url) as a, websockets.connect(ws_url) as b:
                await a.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice", "player": True}))
                j = await _recv_type(a, JoinedOut)
                assert j["meta"]["name"] == "Movie nights" and j["shows"][0]["series"] == S1
                await b.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "bob"}))
                await _recv_type(b, JoinedOut)
                listed = (await (await s.get(base + "/rooms.json", headers=H)).json())["rooms"]
                assert listed[0]["id"] == rid and sorted(listed[0]["people"]) == ["alice", "bob"]  # people-in-it first
                # the name and the whole list in one frame
                await b.send(json.dumps({"type": "room-meta", "name": "Film Fridays", "shows": []}))
                assert (await _recv_type(a, RoomMetaOut))["meta"]["name"] == "Film Fridays"
                assert (await _recv_type(a, ShowsOut))["shows"] == [] and (await _recv_type(b, ShowsOut))["shows"] == []
                await a.send(
                    json.dumps({"type": "room-meta", "name": "Film Fridays", "shows": [{"series": S1, "next": E1}]})
                )
                assert [
                    {k: v for k, v in x.items() if k != "nextAt"} for x in (await _recv_type(b, ShowsOut))["shows"]
                ] == [{"series": S1, "next": E1, "by": "alice"}]  # (no rename to tell)
                renames = [r.getMessage() for r in caplog.records if "room renamed" in r.getMessage()]
                assert renames == [
                    "room renamed id=%s by=bob 'Movie nights' -> 'Film Fridays'" % rid
                ]  # who renamed it, logged once
                r = await s.delete(base + "/rooms/" + rid, headers=H)
                assert r.status == 204
                assert (await _recv_type(a, RoomDeletedOut))["user"] == "alice"
            assert "room:" + rid not in app[keys.HUB].rooms
            assert (await s.delete(base + "/rooms/" + rid, headers=H)).status == 404
            assert (await s.delete(base + "/rooms/BAD", headers=H)).status == 404
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_room_is_made_with_its_colors_and_the_list_says_them() -> None:
    async def scenario() -> None:
        runner, base, _ = await _start()
        H = {"X-Watchparty-User": "alice"}
        async with aiohttp.ClientSession() as s:
            for name, theme in (
                ("Blue", {"accent": "#93B5FF", "bg": "#102030"}),
                ("Amber", {"accent": "#ffb454"}),
                ("Junk", "blue"),
                ("None", None),
            ):
                assert (await s.post(base + "/rooms", json={"name": name, "theme": theme}, headers=H)).status == 200
            listed = (await (await s.get(base + "/rooms.json", headers=H)).json())["rooms"]
            assert {c["name"]: c["theme"] for c in listed} == {
                "Blue": {"accent": "#93b5ff", "bg": "#102030"},
                "Amber": None,
                "Junk": None,
                "None": None,
            }
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_room_list_needs_a_jellyfin_sign_in() -> None:
    async def scenario() -> None:
        async def identify(token: str) -> str:
            return {"g00dtoken0123456789": "alice"}.get(token, "")

        runner, base, _ = await _start(identity_check=identify)
        async with aiohttp.ClientSession() as s:
            assert (await s.get(base + "/rooms.json")).status == 401
            assert (await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "badtoken0123456789"})).status == 401
            assert (
                await s.post(base + "/rooms", json={}, headers={"X-Jellyfin-Token": "badtoken0123456789"})
            ).status == 401
            assert (
                await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "g00dtoken0123456789"})
            ).status == 200
            r = await (
                await s.post(base + "/rooms", json={"name": "x"}, headers={"X-Jellyfin-Token": "g00dtoken0123456789"})
            ).json()
            listed = (
                await (await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "g00dtoken0123456789"})).json()
            )["rooms"]
            assert listed[0]["id"] == r["id"] and listed[0]["by"] == "alice"
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_room_list_says_whether_the_caller_is_a_jellyfin_administrator() -> None:
    """`admin` (the pages then link to /admin): Jellyfin's word for the caller's own token.

    False while Jellyfin can't be asked.
    """
    ADMIN, USER, UNSURE = "adm1ntoken0123456789", "us3rtoken0123456789", "unsur3token0123456789"

    async def scenario() -> None:
        asked = []

        async def identify(token: str) -> str:
            return {ADMIN: "root", USER: "alice", UNSURE: "carol"}.get(token, "")

        async def admin_check(token: str) -> bool | None:
            asked.append(token)
            return {ADMIN: True, USER: False}.get(token)  # (None: Jellyfin could not be asked)

        runner, base, _ = await _start(identity_check=identify, admin_check=admin_check)
        async with aiohttp.ClientSession() as s:

            async def listed(token: str) -> RoomsJson:
                r = await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": token})
                assert r.status == 200
                return await r.json()

            assert (await listed(ADMIN))["admin"] is True
            assert (await listed(USER))["admin"] is False
            j = await listed(UNSURE)
            assert j["admin"] is False and j["rooms"] == []  # the list still comes
            assert asked == [ADMIN, USER, UNSURE]
            assert (await listed(ADMIN))["admin"] is True and asked == [ADMIN, USER, UNSURE]  # (a verdict is kept)
            assert (
                (await listed(UNSURE))["admin"] is False and asked[-1] == UNSURE and len(asked) == 4
            )  # (none: asked again)
            # nobody's token: refused before anyone is asked about administrators
            assert (await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "badtoken0123456789"})).status == 401
            assert len(asked) == 4
        await runner.cleanup()

    asyncio.run(scenario())


def test_with_sign_in_checks_off_nobody_is_an_administrator() -> None:
    async def scenario() -> None:
        asked = []

        async def admin_check(token: str) -> bool:
            asked.append(token)
            return True

        runner, base, _ = await _start(admin_check=admin_check)
        async with aiohttp.ClientSession() as s:
            H = {"X-Watchparty-User": "alice", "X-Jellyfin-Token": "adm1ntoken0123456789"}
            assert await (await s.get(base + "/rooms.json", headers=H)).json() == {"rooms": [], "admin": False}
            assert asked == []
        await runner.cleanup()

    asyncio.run(scenario())


# ---- who can join (10-31: chosen at creation; only the creator changes it) ----


def test_an_invite_only_room_lets_in_its_list_and_hides_from_everyone_else() -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            r = await (
                await s.post(
                    base + "/rooms",
                    json={"name": "Just us", "access": "list", "allowed": ["bob", "bob", " "]},
                    headers={"X-Watchparty-User": "alice"},
                )
            ).json()
            rid = r["id"]
            room = app[keys.HUB].rooms["room:" + rid]
            assert room.party.meta["access"] == "list" and room.party.meta["allowed"] == ["bob"]
            for who, sees in (("alice", True), ("bob", True), ("carol", False)):
                ids = [
                    x["id"]
                    for x in (await (await s.get(base + "/rooms.json", headers={"X-Watchparty-User": who})).json())[
                        "rooms"
                    ]
                ]
                assert (rid in ids) == sees, who
            ws_url = chat_ws(base)
            async with websockets.connect(ws_url) as c:
                await c.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "carol"}))
                m = await _recv_type(c, ErrorOut)
                assert (m["reason"], m["by"], m["name"]) == ("not-invited", "alice", "Just us")
            assert not room.clients
            async with websockets.connect(ws_url) as b:
                await b.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "bob"}))
                j = await _recv_type(b, JoinedOut)
                assert j["meta"]["allowed"] == ["bob"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_only_the_creator_changes_who_can_join_and_anyone_taken_off_is_let_go() -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            rid = (
                await (
                    await s.post(
                        base + "/rooms",
                        json={"name": "Ours", "access": "list", "allowed": ["bob", "carol"]},
                        headers={"X-Watchparty-User": "alice"},
                    )
                ).json()
            )["id"]
            ws_url = chat_ws(base)
            async with (
                websockets.connect(ws_url) as a,
                websockets.connect(ws_url) as b,
                websockets.connect(ws_url) as c,
            ):
                for ws, who in ((a, "alice"), (b, "bob"), (c, "carol")):
                    await ws.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": who}))
                    await _recv_type(ws, JoinedOut)
                await b.send(
                    json.dumps({"type": "room-meta", "name": "Bob's now", "access": "anyone"})
                )  # a guest renames...
                m = await _recv_type(a, RoomMetaOut)
                assert m["meta"]["name"] == "Bob's now" and m["meta"]["access"] == "list"  # ...but can't open it up
                await _recv_type(b, RoomMetaOut)  # (his own, back)
                # R1: clearing the name once dropped the creator and the guest list; a guest can't clear
                # it at all (an unnamed room is wiped once empty: a way round creator-only delete)
                await b.send(json.dumps({"type": "room-meta", "name": "", "allowed": [], "dropPause": False}))
                m = (await _recv_type(a, RoomMetaOut))["meta"]
                assert (m["name"], m["by"], m["allowed"]) == ("Bob's now", "alice", ["bob", "carol"])
                await _recv_type(b, RoomMetaOut)
                await a.send(
                    json.dumps({"type": "room-meta", "access": "list", "allowed": ["bob"]})
                )  # the creator takes carol off
                assert (await _recv_type(c, ErrorOut))["reason"] == "not-invited"
                assert (await _recv_type(b, RoomMetaOut))["meta"]["allowed"] == ["bob"]
                await asyncio.sleep(0.2)
                assert sorted(r["user"] for r in app[keys.HUB].rooms["room:" + rid].clients.values()) == [
                    "alice",
                    "bob",
                ]
                await a.send(json.dumps({"type": "room-meta", "access": "anyone"}))
                assert "access" not in (await _recv_type(b, RoomMetaOut))["meta"]
            assert (await s.delete(base + "/rooms/" + rid, headers={"X-Watchparty-User": "bob"})).status == 403
            assert (await s.delete(base + "/rooms/" + rid, headers={"X-Watchparty-User": "alice"})).status == 204
        await runner.cleanup()

    asyncio.run(scenario())


# ---- review fixes (2026-10-31) ----


def test_a_deleted_rooms_id_is_refused_for_a_while() -> None:
    """R5: a tab reconnecting after the delete re-made the room."""

    async def scenario() -> None:
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            rid = (
                await (
                    await s.post(base + "/rooms", json={"name": "Gone"}, headers={"X-Watchparty-User": "alice"})
                ).json()
            )["id"]
            assert (await s.delete(base + "/rooms/" + rid, headers={"X-Watchparty-User": "alice"})).status == 204
        ws_url = chat_ws(base)
        async with websockets.connect(ws_url) as a:  # (a bad id: test_server's group id test)
            await a.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice"}))
            assert (await _recv_type(a, ErrorOut))["reason"] == "room-deleted"
        assert "room:" + rid not in app[keys.HUB].rooms
        await runner.cleanup()

    asyncio.run(scenario())


def test_named_rooms_are_capped(monkeypatch: pytest.MonkeyPatch) -> None:
    """R7: history.json is rewritten whole at every save."""
    monkeypatch.setattr(rooms, "ROOMS_MAX", 2)

    async def scenario() -> None:
        runner, base, _ = await _start()
        async with aiohttp.ClientSession() as s:
            for i, want in ((1, 200), (2, 200), (3, 409)):
                assert (
                    await s.post(base + "/rooms", json={"name": "r%d" % i}, headers={"X-Watchparty-User": "a"})
                ).status == want
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_body_sent_in_pieces_is_read_whole_and_a_huge_one_refused() -> None:
    # wire.read_json_body: one read can hand back part of a body (a handler once took that as all)
    async def scenario() -> None:
        runner, base, app = await _start()
        H = {"X-Watchparty-User": "alice"}
        body = json.dumps({"name": "Pieces", "shows": [{"series": S1, "next": E1}]}).encode()

        async def pieces() -> AsyncIterator[bytes]:
            for k in range(0, len(body), 7):
                yield body[k : k + 7]
                await asyncio.sleep(0.01)

        async with aiohttp.ClientSession() as s:
            r = await s.post(base + "/rooms", data=pieces(), headers=H)
            assert r.status == 200 and (await r.json())["name"] == "Pieces"
            r = await s.post(
                base + "/rooms", data=b'{"name": "' + b"x" * (rooms.ROOMS_BODY_MAX + 10) + b'"}', headers=H
            )
            assert r.status == 413

            async def huge() -> AsyncIterator[bytes]:
                for _ in range(40):
                    yield b" " * 1024

            assert (await s.post(base + "/rooms", data=huge(), headers=H)).status == 413  # chunked: no length to check
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_room_id_alphabets_agree() -> None:
    # room.js makes ids for Watch together (newRoomId), the server for the homepage: one alphabet
    import re

    found = re.findall(r"\bID_CHARS = '([^']+)'", "".join(p.read_text(encoding="utf-8") for p in own_scripts()))
    assert len(found) == 1
    js = found[0]
    assert js == rooms._ROOM_ID_CHARS
    assert all(rooms._ROOM_ID_RE.match(c * 10) for c in js)  # and every id made of it is one the server takes


def test_a_link_to_no_room_says_so_and_leaves_nothing_in_the_list() -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        H = {"X-Watchparty-User": "alice"}
        ws_url = chat_ws(base)
        async with aiohttp.ClientSession() as s:

            async def listed() -> list[str]:
                return [c["id"] for c in (await (await s.get(base + "/rooms.json", headers=H)).json())["rooms"]]

            async def visit(rid: str, say: str = "", drop_pause: bool = True) -> bool:
                """Into the room and out again: whether the server called it a fresh one."""
                async with websockets.connect(ws_url) as w:
                    await w.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice"}))
                    fresh = (await _recv_type(w, JoinedOut))["fresh"]
                    assert rid in await listed()  # (somebody is in it)
                    if say:
                        await w.send(json.dumps({"type": "msg", "text": say}))
                        await _recv_type(w, MsgOut)
                    if not drop_pause:
                        await w.send(json.dumps({"type": "room-meta", "dropPause": False}))
                        await _recv_type(w, RoomMetaOut)
                async with asyncio.timeout(2):
                    while app[keys.HUB].rooms["room:" + rid].clients:
                        await asyncio.sleep(0.01)
                return fresh

            made = (await (await s.post(base + "/rooms", json={"name": "A"}, headers=H)).json())["id"]
            assert await visit(made) is False
            assert await visit("mistyped22") is True
            assert await listed() == [made]
            assert await visit("mistyped22", say="anyone?") is False  # a reload finds it there
            assert sorted(await listed()) == sorted([made, "mistyped22"])  # now there is something to come back to
            assert await visit("mistyped33", drop_pause=False) is True
            assert "mistyped33" in await listed()  # a setting is something too
        await runner.cleanup()

    asyncio.run(scenario())


def test_streaming_only_is_each_members_own_choice_for_each_room() -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            H = {"X-Watchparty-User": "alice"}
            ra = (await (await s.post(base + "/rooms", json={"name": "A"}, headers=H)).json())["id"]
            rb = (await (await s.post(base + "/rooms", json={"name": "B"}, headers=H)).json())["id"]
        ws_url = chat_ws(base)

        async def join(group: str, user: str) -> tuple[ClientConnection, JoinedOut]:
            w = await websockets.connect(ws_url)
            await w.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
            return w, await _recv_type(w, JoinedOut)

        a1, j = await join("room:" + ra, "alice")
        assert j["streamOnly"] is False  # downloading: the default
        a2, _ = await join("room:" + ra, "alice")  # her other tab
        b, _ = await join("room:" + ra, "bob")
        await a1.send(json.dumps({"type": "copy-pref", "streamOnly": True}))
        assert (await _recv_type(a1, CopyPrefOut))["streamOnly"] is True
        assert (await _recv_type(a2, CopyPrefOut))["streamOnly"] is True
        # (a change of bob's typing state: echoed to him, so the next frame he gets is known to come)
        await b.send(json.dumps({"type": "typing", "state": True}))  # bob hears no copy-pref of hers
        m = json.loads(await asyncio.wait_for(b.recv(), 2))
        assert m["type"] != "copy-pref"
        assert app[keys.HUB].rooms["room:" + ra].party.stream_only == {"alice"}
        a3, j = await join("room:" + rb, "alice")
        assert j["streamOnly"] is False  # another room: its own choice
        b2, j = await join("room:" + ra, "bob")
        assert j["streamOnly"] is False  # bob's own, in the same room
        a4, j = await join("room:" + ra, "alice")
        assert j["streamOnly"] is True  # hers, in a new tab too
        await a1.send(json.dumps({"type": "copy-pref", "streamOnly": False}))
        assert (await _recv_type(a4, CopyPrefOut))["streamOnly"] is False
        assert app[keys.HUB].rooms["room:" + ra].party.stream_only == set()
        for w in (a1, a2, a3, a4, b, b2):
            await w.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_each_member_says_how_much_of_the_movie_their_browser_holds() -> None:
    # 2026-11-02 movies in pieces: each browser's own budget decides how much it holds; the room hears all
    async def scenario() -> None:
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            rid = (
                await (await s.post(base + "/rooms", json={"name": "M"}, headers={"X-Watchparty-User": "alice"})).json()
            )["id"]
        ws_url = chat_ws(base)

        async def join(group: str, user: str) -> ClientConnection:
            w = await websockets.connect(ws_url)
            await w.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
            await _recv_type(w, JoinedOut)
            return w

        a, b = await join("room:" + rid, "alice"), await join("room:" + rid, "bob")
        await a.send(
            json.dumps(
                {"type": "copy-state", "item": "a" * 32, "mode": "pieces", "ahead": 1800.4, "held": 2e9, "budget": 8e9}
            )
        )
        m = await _recv_type(b, CopyStatesOut)
        assert m["users"] == [
            {
                "item": "a" * 32,
                "mode": "pieces",
                "ahead": 1800,
                "held": 2000000000,
                "budget": 8000000000,
                "state": "ok",
                "eta": None,
                "user": "alice",
                "name": "alice",
            }
        ]
        await _recv_type(a, CopyStatesOut)  # (her own, heard too)
        await b.send(
            json.dumps({"type": "copy-state", "item": "nope", "mode": "evil", "ahead": -5, "held": "x", "budget": True})
        )
        m = await _recv_type(a, CopyStatesOut)
        assert sorted(u["user"] for u in m["users"]) == ["alice", "bob"]
        bob = [u for u in m["users"] if u["user"] == "bob"][0]
        assert bob["item"] is None and bob["mode"] == "stream" and bob["ahead"] == bob["held"] == bob["budget"] == 0
        # how their player is doing goes along, cleaned
        for said, heard in (
            (("stalled", 6.6), ("stalled", 6)),
            (("stalled", 1e9), ("stalled", 600)),
            (("low", "x"), ("low", None)),
            (("on fire", -3), ("ok", None)),
            (([], None), ("ok", None)),
        ):
            await b.send(json.dumps({"type": "copy-state", "item": "a" * 32, "state": said[0], "eta": said[1]}))
            m = await _recv_type(a, CopyStatesOut)
            bob = [u for u in m["users"] if u["user"] == "bob"][0]
            assert (bob["state"], bob["eta"]) == heard
        for w in (a, b):
            await w.close()
        await runner.cleanup()

    asyncio.run(scenario())
