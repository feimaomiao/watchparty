"""The homepage's rooms (GET /rooms.json, POST /rooms, DELETE /rooms/<id>) and room-meta (Edit room)."""

import asyncio
import json
import websockets
import aiohttp
from helpers import default_cfg, scratch_path, serve, recv_type as _recv_type, chat_ws
from watchparty.app import create_app
from watchparty.room import rooms

S1, E1 = "1" * 32, "e" * 32


async def _nobody_is_admin(token):
    return False


async def _start(history_path=None, identity_check=None, cfg=None, admin_check=_nobody_is_admin):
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


def test_create_list_rename_and_delete_a_room(caplog):
    caplog.set_level("INFO", logger="watchparty")

    async def scenario():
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
            assert [(x["id"], x["name"], x["by"], x["kept"], x["shows"], x["people"]) for x in listed] == [
                (rid, "Movie nights", "alice", True, [{"series": S1, "next": E1, "by": "alice"}], [])
            ]
            room = app["hub"].rooms["room:" + rid]
            assert room.expire is None  # named: kept, no wipe timer
            r2 = await (await s.post(base + "/rooms", json={}, headers={"X-Watchparty-User": "bob"})).json()
            assert r2["name"] == "bob's room"
            ws_url = chat_ws(base)
            async with websockets.connect(ws_url) as a, websockets.connect(ws_url) as b:
                await a.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice", "player": True}))
                j = await _recv_type(a, "joined")
                assert j["meta"]["name"] == "Movie nights" and j["shows"][0]["series"] == S1
                await b.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "bob"}))
                await _recv_type(b, "joined")
                listed = (await (await s.get(base + "/rooms.json", headers=H)).json())["rooms"]
                assert listed[0]["id"] == rid and sorted(listed[0]["people"]) == ["alice", "bob"]  # people-in-it first
                # Edit room's Save: the name and the whole list in one frame
                await b.send(json.dumps({"type": "room-meta", "name": "Film Fridays", "shows": []}))
                assert (await _recv_type(a, "room-meta"))["meta"]["name"] == "Film Fridays"
                assert (await _recv_type(a, "shows"))["shows"] == [] and (await _recv_type(b, "shows"))["shows"] == []
                await a.send(
                    json.dumps({"type": "room-meta", "name": "Film Fridays", "shows": [{"series": S1, "next": E1}]})
                )
                assert [
                    {k: v for k, v in x.items() if k != "nextAt"} for x in (await _recv_type(b, "shows"))["shows"]
                ] == [{"series": S1, "next": E1, "by": "alice"}]  # (no rename to tell)
                renames = [r.getMessage() for r in caplog.records if "room renamed" in r.getMessage()]
                assert renames == [
                    "room renamed id=%s by=bob 'Movie nights' -> 'Film Fridays'" % rid
                ]  # who renamed it, logged once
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


def test_the_room_list_says_whether_the_caller_is_a_jellyfin_administrator():
    """`admin` (the pages then link to /admin): Jellyfin's word for the caller's own token; false while
    Jellyfin can't be asked."""
    ADMIN, USER, UNSURE = "adm1ntoken0123456789", "us3rtoken0123456789", "unsur3token0123456789"

    async def scenario():
        asked = []

        async def identify(token):
            return {ADMIN: "root", USER: "alice", UNSURE: "carol"}.get(token, "")

        async def admin_check(token):
            asked.append(token)
            return {ADMIN: True, USER: False}.get(token)  # (None: Jellyfin could not be asked)

        runner, base, _ = await _start(identity_check=identify, admin_check=admin_check)
        async with aiohttp.ClientSession() as s:

            async def listed(token):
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


def test_with_sign_in_checks_off_nobody_is_an_administrator():
    async def scenario():
        asked = []

        async def admin_check(token):
            asked.append(token)
            return True

        runner, base, _ = await _start(admin_check=admin_check)
        async with aiohttp.ClientSession() as s:
            H = {"X-Watchparty-User": "alice", "X-Jellyfin-Token": "adm1ntoken0123456789"}
            assert await (await s.get(base + "/rooms.json", headers=H)).json() == {"rooms": [], "admin": False}
            assert asked == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_named_room_survives_a_restart_and_unnaming_it_lets_it_go(monkeypatch):
    path = scratch_path("history.json")

    async def scenario():
        runner, base, app = await _start(history_path=path)
        async with aiohttp.ClientSession() as s:
            rid = (
                await (
                    await s.post(
                        base + "/rooms",
                        json={"name": "Kept", "shows": [{"series": S1, "next": E1}]},
                        headers={"X-Watchparty-User": "alice"},
                    )
                ).json()
            )["id"]
        await runner.cleanup()  # a deploy
        runner, base, app = await _start(history_path=path)
        room = app["hub"].rooms.get("room:" + rid)
        assert room is not None and room.party.meta["name"] == "Kept" and room.expire is None
        assert room.party.shows[0]["next"] == E1
        ws_url = chat_ws(base)
        async with websockets.connect(ws_url) as a:
            await a.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice"}))
            await _recv_type(a, "joined")
            await a.send(json.dumps({"type": "room-meta", "name": ""}))  # unnamed: a passing room again
            m = (await _recv_type(a, "room-meta"))["meta"]
            assert "name" not in m and m["by"] == "alice"  # (its creator stays: review R1)
        await asyncio.sleep(0.2)
        assert room.expire is not None  # now it goes once empty long enough
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_homepage_is_the_room_page():
    async def scenario():
        runner, base, _ = await _start()
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/")
            assert r.status == 200 and "<title>Watch Party</title>" in await r.text()
        await runner.cleanup()

    asyncio.run(scenario())


# ---- who can join (user 10-31: chosen at creation; only the creator changes it) ----


def test_an_invite_only_room_lets_in_its_list_and_hides_from_everyone_else():
    async def scenario():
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
            room = app["hub"].rooms["room:" + rid]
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
                m = await _recv_type(c, "error")
                assert (m["reason"], m["by"], m["name"]) == ("not-invited", "alice", "Just us")
            assert not room.clients
            async with websockets.connect(ws_url) as b:
                await b.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "bob"}))
                j = await _recv_type(b, "joined")
                assert j["meta"]["allowed"] == ["bob"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_only_the_creator_changes_who_can_join_and_anyone_taken_off_is_let_go():
    async def scenario():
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
                    await _recv_type(ws, "joined")
                await b.send(
                    json.dumps({"type": "room-meta", "name": "Bob's now", "access": "anyone"})
                )  # a guest renames...
                m = await _recv_type(a, "room-meta")
                assert m["meta"]["name"] == "Bob's now" and m["meta"]["access"] == "list"  # ...but can't open it up
                await _recv_type(b, "room-meta")  # (his own, back)
                await a.send(
                    json.dumps({"type": "room-meta", "access": "list", "allowed": ["bob"]})
                )  # the creator takes carol off
                assert (await _recv_type(c, "error"))["reason"] == "not-invited"
                assert (await _recv_type(b, "room-meta"))["meta"]["allowed"] == ["bob"]
                await asyncio.sleep(0.2)
                assert sorted(r["user"] for r in app["hub"].rooms["room:" + rid].clients.values()) == ["alice", "bob"]
                await a.send(json.dumps({"type": "room-meta", "access": "anyone"}))
                assert "access" not in (await _recv_type(b, "room-meta"))["meta"]
            assert (await s.delete(base + "/rooms/" + rid, headers={"X-Watchparty-User": "bob"})).status == 403
            assert (await s.delete(base + "/rooms/" + rid, headers={"X-Watchparty-User": "alice"})).status == 204
        await runner.cleanup()

    asyncio.run(scenario())


def test_who_can_join_survives_a_restart():
    path = scratch_path("history.json")

    async def scenario():
        runner, base, app = await _start(history_path=path)
        async with aiohttp.ClientSession() as s:
            rid = (
                await (
                    await s.post(
                        base + "/rooms",
                        json={"name": "Kept", "access": "list", "allowed": ["bob"]},
                        headers={"X-Watchparty-User": "alice"},
                    )
                ).json()
            )["id"]
        await runner.cleanup()
        runner, base, app = await _start(history_path=path)
        m = app["hub"].rooms["room:" + rid].party.meta
        assert (m["by"], m["access"], m["allowed"]) == ("alice", "list", ["bob"])
        await runner.cleanup()

    asyncio.run(scenario())


# ---- review fixes (2026-10-31) ----


def test_a_guest_clearing_the_name_cant_take_an_invite_only_room():
    """R1: clearing the name once dropped the creator and the guest list. Since 2026-11-12 a guest can't
    clear it at all (an unnamed room is wiped once empty: a way round creator-only delete)."""

    async def scenario():
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            rid = (
                await (
                    await s.post(
                        base + "/rooms",
                        json={"name": "Ours", "access": "list", "allowed": ["bob"]},
                        headers={"X-Watchparty-User": "alice"},
                    )
                ).json()
            )["id"]
            ws_url = chat_ws(base)
            async with websockets.connect(ws_url) as b:
                await b.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "bob"}))
                await _recv_type(b, "joined")
                await b.send(json.dumps({"type": "room-meta", "name": "", "dropPause": False}))
                m = (await _recv_type(b, "room-meta"))["meta"]
                assert (m["by"], m["access"], m["allowed"], m["name"]) == ("alice", "list", ["bob"], "Ours")
                await b.send(json.dumps({"type": "room-meta", "name": "Mine", "access": "list", "allowed": []}))
                m = (await _recv_type(b, "room-meta"))["meta"]
                assert (m["name"], m["by"], m["allowed"]) == ("Mine", "alice", ["bob"])  # renamed, nothing else
            assert (await s.delete(base + "/rooms/" + rid, headers={"X-Watchparty-User": "bob"})).status == 403
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_deleted_rooms_id_is_refused_for_a_while_and_a_bad_id_always():
    """R5: a tab reconnecting after the delete re-made the room; R4: hello took any room: id."""

    async def scenario():
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            rid = (
                await (
                    await s.post(base + "/rooms", json={"name": "Gone"}, headers={"X-Watchparty-User": "alice"})
                ).json()
            )["id"]
            assert (await s.delete(base + "/rooms/" + rid, headers={"X-Watchparty-User": "alice"})).status == 204
        ws_url = chat_ws(base)
        for group, reason in (
            ("room:" + rid, "room-deleted"),
            ("room:NOT_AN_ID", "bad-hello"),
            ("room:" + "a" * 40, "bad-hello"),
        ):
            async with websockets.connect(ws_url) as a:
                await a.send(json.dumps({"type": "hello", "groupId": group, "user": "alice"}))
                assert (await _recv_type(a, "error"))["reason"] == reason, group
        assert "room:" + rid not in app["hub"].rooms
        await runner.cleanup()

    asyncio.run(scenario())


def test_named_rooms_are_capped(monkeypatch):
    """R7: history.json is rewritten whole at every save."""
    monkeypatch.setattr(rooms, "ROOMS_MAX", 2)

    async def scenario():
        runner, base, _ = await _start()
        async with aiohttp.ClientSession() as s:
            for i, want in ((1, 200), (2, 200), (3, 409)):
                assert (
                    await s.post(base + "/rooms", json={"name": "r%d" % i}, headers={"X-Watchparty-User": "a"})
                ).status == want
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_body_sent_in_pieces_is_read_whole_and_a_huge_one_refused():
    # wire.read_json_body: one read can hand back part of a body (liveaudio's ticket once took that as all)
    async def scenario():
        runner, base, app = await _start()
        H = {"X-Watchparty-User": "alice"}
        body = json.dumps({"name": "Pieces", "shows": [{"series": S1, "next": E1}]}).encode()

        async def pieces():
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

            async def huge():
                for _ in range(40):
                    yield b" " * 1024

            assert (await s.post(base + "/rooms", data=huge(), headers=H)).status == 413  # chunked: no length to check
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_room_id_alphabets_agree():
    # room.js makes ids for Watch together (newRoomId), the server for the homepage: one alphabet
    import os
    import re

    src = open(os.path.join(os.path.dirname(__file__), "..", "..", "web", "room.js"), encoding="utf-8").read()
    js = re.search(r"var ID_CHARS = '([^']+)'", src).group(1)
    assert js == rooms._ROOM_ID_CHARS
    assert all(rooms._ROOM_ID_RE.match(c * 10) for c in js)  # and every id made of it is one the server takes


def test_streaming_only_is_each_members_own_choice_for_each_room():
    async def scenario():
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            H = {"X-Watchparty-User": "alice"}
            ra = (await (await s.post(base + "/rooms", json={"name": "A"}, headers=H)).json())["id"]
            rb = (await (await s.post(base + "/rooms", json={"name": "B"}, headers=H)).json())["id"]
        ws_url = chat_ws(base)

        async def join(group, user):
            w = await websockets.connect(ws_url)
            await w.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
            return w, await _recv_type(w, "joined")

        a1, j = await join("room:" + ra, "alice")
        assert j["streamOnly"] is False  # downloading: the default
        a2, _ = await join("room:" + ra, "alice")  # her other tab
        b, _ = await join("room:" + ra, "bob")
        await a1.send(json.dumps({"type": "copy-pref", "streamOnly": True}))
        assert (await _recv_type(a1, "copy-pref"))["streamOnly"] is True
        assert (await _recv_type(a2, "copy-pref"))["streamOnly"] is True
        await b.send(json.dumps({"type": "typing", "state": False}))  # bob hears no copy-pref of hers
        m = json.loads(await asyncio.wait_for(b.recv(), 2))
        assert m["type"] != "copy-pref"
        assert app["hub"].rooms["room:" + ra].party.stream_only == {"alice"}
        a3, j = await join("room:" + rb, "alice")
        assert j["streamOnly"] is False  # another room: its own choice
        b2, j = await join("room:" + ra, "bob")
        assert j["streamOnly"] is False  # bob's own, in the same room
        a4, j = await join("room:" + ra, "alice")
        assert j["streamOnly"] is True  # hers, in a new tab too
        g, j = await join("syncplay-group-1", "alice")
        assert j["streamOnly"] is None  # a SyncPlay group: per account instead
        await g.send(json.dumps({"type": "copy-pref", "streamOnly": True}))
        await a1.send(json.dumps({"type": "copy-pref", "streamOnly": False}))
        assert (await _recv_type(a4, "copy-pref"))["streamOnly"] is False
        assert app["hub"].rooms["room:" + ra].party.stream_only == set()
        for w in (a1, a2, a3, a4, b, b2, g):
            await w.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_rooms_streaming_only_choices_survive_a_restart():
    async def scenario():
        hp = scratch_path("history.json")
        runner, base, app = await _start(history_path=hp)
        async with aiohttp.ClientSession() as s:
            rid = (
                await (
                    await s.post(base + "/rooms", json={"name": "Kept"}, headers={"X-Watchparty-User": "alice"})
                ).json()
            )["id"]
        ws_url = chat_ws(base)
        async with websockets.connect(ws_url) as a:
            await a.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "user": "alice"}))
            await _recv_type(a, "joined")
            await a.send(json.dumps({"type": "copy-pref", "streamOnly": True}))
            await _recv_type(a, "copy-pref")
        app["hub"].flush_history()
        await runner.cleanup()
        runner, base, app = await _start(history_path=hp)
        assert app["hub"].rooms["room:" + rid].party.stream_only == {"alice"}
        await runner.cleanup()

    asyncio.run(scenario())


def test_each_member_says_how_much_of_the_movie_their_browser_holds():
    # 2026-11-02 movies in pieces: each browser's own budget decides how much it holds; the room hears all
    async def scenario():
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            rid = (
                await (await s.post(base + "/rooms", json={"name": "M"}, headers={"X-Watchparty-User": "alice"})).json()
            )["id"]
        ws_url = chat_ws(base)

        async def join(group, user):
            w = await websockets.connect(ws_url)
            await w.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
            await _recv_type(w, "joined")
            return w

        a, b = await join("room:" + rid, "alice"), await join("room:" + rid, "bob")
        await a.send(
            json.dumps(
                {"type": "copy-state", "item": "a" * 32, "mode": "pieces", "ahead": 1800.4, "held": 2e9, "budget": 8e9}
            )
        )
        m = await _recv_type(b, "copy-states")
        assert m["users"] == [
            {
                "item": "a" * 32,
                "mode": "pieces",
                "ahead": 1800,
                "held": 2000000000,
                "budget": 8000000000,
                "user": "alice",
                "name": "alice",
            }
        ]
        await _recv_type(a, "copy-states")  # (her own, heard too)
        await b.send(
            json.dumps({"type": "copy-state", "item": "nope", "mode": "evil", "ahead": -5, "held": "x", "budget": True})
        )
        m = await _recv_type(a, "copy-states")
        assert sorted(u["user"] for u in m["users"]) == ["alice", "bob"]
        bob = [u for u in m["users"] if u["user"] == "bob"][0]
        assert bob["item"] is None and bob["mode"] == "stream" and bob["ahead"] == bob["held"] == bob["budget"] == 0
        g = await join("syncplay-group-1", "cara")  # a SyncPlay group: nothing
        await g.send(json.dumps({"type": "copy-state", "item": "a" * 32, "mode": "pieces"}))
        await g.send(json.dumps({"type": "typing", "state": False}))
        for w in (a, b, g):
            await w.close()
        await runner.cleanup()

    asyncio.run(scenario())
