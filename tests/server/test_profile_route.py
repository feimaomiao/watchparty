"""The homepage's profile editor (GET / POST /profile).

A viewer's own nickname and color over HTTP, under the rules of the chat socket's `nick` / `color` frames, and heard
by their open sockets and rooms.
"""

from __future__ import annotations

import asyncio
import json
from typing import TYPE_CHECKING

import aiohttp
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, join, recv_type, scratch_path, serve

from watchparty import keys
from watchparty.app import create_app
from watchparty.messages import MsgOut, PresentOut, ProfileOut
from watchparty.room import rooms

if TYPE_CHECKING:
    from watchparty.identity import Whoami

ALICE = {"X-Watchparty-User": "alice"}
GOOD, OTHER, BAD = "g00dtoken0123456789", "0thertoken123456789", "badtoken0123456789"


async def _start(
    identity_check: Whoami | None = None, profiles_path: str | None = None
) -> tuple[web.AppRunner, str, web.Application]:
    app = create_app(default_cfg(), scratch_path(), "", identity_check=identity_check, profiles_path=profiles_path)
    runner, base = await serve(app)
    return runner, base, app


def test_reading_and_changing_your_own_profile() -> None:
    path = scratch_path("profiles.json")

    async def scenario() -> None:
        runner, base, app = await _start(profiles_path=path)
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/profile", headers=ALICE)
            assert r.status == 200 and r.headers["Cache-Control"] == "no-store"
            assert await r.json() == {"user": "alice", "nick": "", "color": "", "pic": "", "gifs": []}
            assert "alice" not in app[keys.HUB].profiles.profiles  # (reading makes no record)
            # the frames' rules: control characters out, trimmed; a dark color lifted
            r = await s.post(base + "/profile", json={"nick": "  Al\nly\t ", "color": "#222222"}, headers=ALICE)
            assert r.status == 200 and r.headers["Cache-Control"] == "no-store"
            assert await r.json() == {"user": "alice", "nick": "Ally", "color": "#737373", "pic": ""}
            # only what the body names changes
            r = await s.post(base + "/profile", json={"color": "#FF4D4D"}, headers=ALICE)
            assert await r.json() == {"user": "alice", "nick": "Ally", "color": "#ff4d4d", "pic": ""}
            r = await s.post(base + "/profile", json={"nick": "x" * 80}, headers=ALICE)
            assert await r.json() == {"user": "alice", "nick": "x" * 64, "color": "#ff4d4d", "pic": ""}
            r = await s.post(base + "/profile", json={}, headers=ALICE)
            assert await r.json() == {"user": "alice", "nick": "x" * 64, "color": "#ff4d4d", "pic": ""}
            # "" (and a color that isn't one) is the default again
            r = await s.post(base + "/profile", json={"nick": "", "color": "potato"}, headers=ALICE)
            assert await r.json() == {"user": "alice", "nick": "", "color": "", "pic": ""}
            assert await (await s.get(base + "/profile", headers=ALICE)).json() == {
                "user": "alice",
                "nick": "",
                "color": "",
                "pic": "",
                "gifs": [],
            }
            # someone else's is their own
            await s.post(base + "/profile", json={"nick": "Bobby"}, headers={"X-Watchparty-User": "bob"})
            assert (await (await s.get(base + "/profile", headers=ALICE)).json())["nick"] == ""
            await s.post(base + "/profile", json={"nick": "Ally"}, headers=ALICE)
        await runner.cleanup()  # (the debounced save is flushed)
        with open(path, encoding="utf-8") as f:
            saved = json.load(f)["profiles"]
        assert saved["alice"]["nick"] == "Ally" and saved["alice"]["color"] == ""
        assert saved["bob"]["nick"] == "Bobby"

    asyncio.run(scenario())


def test_a_change_is_heard_like_the_frame_by_every_room_they_are_in() -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        url = chat_ws(base)
        async with (
            websockets.connect(url) as a1,
            websockets.connect(url) as a2,
            websockets.connect(url) as b,
            websockets.connect(url) as c,
            aiohttp.ClientSession() as s,
        ):
            await join(a1, "room:group1", "alice")
            await join(b, "room:group1", "bob")
            await join(a2, "room:group2", "alice")  # a second tab, in another party
            await join(c, "room:group3", "carol")  # a party alice isn't in
            await recv_type(a1, PresentOut)  # (bob's arrival)
            r = await s.post(base + "/profile", json={"nick": "Ally", "color": "#222222"}, headers=ALICE)
            assert r.status == 200
            for ws in (a1, a2):  # her own sockets: the profile, as after a nick / color frame
                assert await recv_type(ws, ProfileOut) == {"type": "profile", "nick": "Ally", "color": "#737373"}
            assert set((await recv_type(b, PresentOut))["users"]) == {"Ally", "bob"}  # the room: who's here
            assert (await recv_type(a2, PresentOut))["users"] == ["Ally"]
            await a1.send(json.dumps({"type": "msg", "text": "hi"}))  # and what she says next carries it
            m = await recv_type(b, MsgOut)
            assert (m["user"], m["nick"], m["color"]) == ("alice", "Ally", "#737373")
            # a color alone: no new list of who's here
            await s.post(base + "/profile", json={"color": ""}, headers=ALICE)
            assert await recv_type(a1, ProfileOut) == {"type": "profile", "nick": "Ally", "color": ""}
            await b.send(json.dumps({"type": "msg", "text": "marker"}))
            nxt = json.loads(await asyncio.wait_for(b.recv(), timeout=2))
            assert nxt["type"] == "msg" and nxt["text"] == "marker"
            # carol's party heard none of it (her room's own timeline frames aside)
            await c.send(json.dumps({"type": "msg", "text": "alone"}))
            heard = []
            while not heard or heard[-1]["type"] != "msg":
                heard.append(json.loads(await asyncio.wait_for(c.recv(), timeout=2)))
            assert heard[-1]["text"] == "alone"
            assert not [m for m in heard if m["type"] in ("profile", "present")]
            # a new socket of hers starts from it
            async with websockets.connect(url) as a3:
                j = await join(a3, "room:group4", "alice")
                assert (j["nick"], j["color"]) == ("Ally", "")
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_route_and_the_frames_clean_alike() -> None:
    """One set of rules: whatever a frame would store for a value, the route stores for it too."""
    values = ["Ally", "  spaced  ", "new\nline", "x" * 100, "", None, 7, ["a"], "\ud83d", "#222222", "#ABCDEF", "red"]

    async def scenario() -> None:
        runner, base, app = await _start()
        hub = app[keys.HUB]
        async with websockets.connect(chat_ws(base)) as f, aiohttp.ClientSession() as s:
            await join(f, "room:group1", "frank")
            for v in values:
                await f.send(json.dumps({"type": "nick", "nick": v}))
                await recv_type(f, ProfileOut)
                await f.send(json.dumps({"type": "color", "color": v}))
                by_frame = await recv_type(f, ProfileOut)
                r = await s.post(base + "/profile", json={"nick": v, "color": v}, headers=ALICE)
                by_route = await r.json()
                assert (by_route["nick"], by_route["color"]) == (by_frame["nick"], by_frame["color"]), repr(v)
                assert hub.profiles.get("alice") == hub.profiles.get("frank"), repr(v)
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_profile_needs_a_jellyfin_sign_in_and_is_the_tokens_own() -> None:
    async def scenario() -> None:
        async def identify(token: str) -> str | None:
            return {GOOD: "alice", OTHER: "bob", "d0wntoken0123456789": None}.get(token, "")

        runner, base, app = await _start(identity_check=identify)
        async with aiohttp.ClientSession() as s:
            for method in (s.get, s.post):
                assert (await method(base + "/profile")).status == 401
                assert (await method(base + "/profile", headers={"X-Jellyfin-Token": BAD})).status == 401
                assert (await method(base + "/profile", headers=ALICE)).status == 401  # a name alone is nobody
                r = await method(base + "/profile", headers={"X-Jellyfin-Token": "d0wntoken0123456789"})
                assert r.status == 503  # Jellyfin can't be asked
            # whose it is comes from the token, never from a name the caller sends
            r = await s.post(
                base + "/profile",
                json={"nick": "Ally", "user": "bob"},
                headers={"X-Jellyfin-Token": GOOD, "X-Watchparty-User": "bob"},
            )
            assert await r.json() == {"user": "alice", "nick": "Ally", "color": "", "pic": ""}
            r = await s.get(base + "/profile", headers={"X-Jellyfin-Token": OTHER})
            assert await r.json() == {"user": "bob", "nick": "", "color": "", "pic": "", "gifs": []}
            assert app[keys.HUB].profiles.get("alice")["nick"] == "Ally"
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_body_that_is_no_object_or_too_big_is_refused() -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        async with aiohttp.ClientSession() as s:
            for body in (b"[1]", b'"Ally"', b"not json", b""):
                assert (await s.post(base + "/profile", data=body, headers=ALICE)).status == 400
            big = json.dumps({"nick": "x" * rooms.PROFILE_BODY_MAX}).encode()
            assert (await s.post(base + "/profile", data=big, headers=ALICE)).status == 413
            assert app[keys.HUB].profiles.get("alice") == {"nick": "", "color": "", "pic": ""}
            # a 64-character name of astral characters fits
            r = await s.post(base + "/profile", json={"nick": "\U0001f600" * 64}, headers=ALICE)
            assert r.status == 200 and (await r.json())["nick"] == "\U0001f600" * 64
        await runner.cleanup()

    asyncio.run(scenario())
