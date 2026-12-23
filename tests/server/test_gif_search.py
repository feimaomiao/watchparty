"""GIF search on KLIPY: the host's key, and the GIFs picked with it.

Who is handed the host's key and who isn't (room/gifsearch.py), what the rooms hear when it changes, that it
is written nowhere but config.json, and which picked GIFs a message or a sticker may carry (chat/gifs.py).
Every key here is made up, and KLIPY is never called.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from typing import TYPE_CHECKING

import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, checked_cfg, recv_type, scratch_path, start, until_mark
from test_settings import _basic

from watchparty import config as cfgmod
from watchparty import keys, wire
from watchparty.app import AccessLog, create_app
from watchparty.chat.gifs import clean_attached
from watchparty.messages import GifSearchOut, JoinedOut, MsgOut, StickerNoOut, StickerOut

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Awaitable, Callable

    from websockets.asyncio.client import ClientConnection

    from watchparty.chat.gifs import KlipyAttached
    from watchparty.room.gifsearch import KeyReply
    from watchparty.wire import HistoryWire

KEY, KEY2 = "MADEUPkey-one_111", "MADEUPkey-two_222"
TOKENS = {"tok-alice-0001": "alice", "tok-bob-00002": "bob", "tok-carol-0003": "carol"}
ALICE, BOB, CAROL = TOKENS


class Server:
    """The app with sign-in on, asking `jellyfin` ({token: name}; None: it can't be asked) who a token is."""

    base: str
    app: web.Application

    def __init__(self, s: aiohttp.ClientSession) -> None:
        self.s = s
        self.jellyfin: dict[str, str] | None = dict(TOKENS)

    async def whoami(self, token: str) -> str | None:
        return None if self.jellyfin is None else self.jellyfin.get(token, "")

    async def ask(self, token: str, rid: str = "group1", **headers: str) -> tuple[int, KeyReply | str]:
        h = {"X-Jellyfin-Token": token, **headers} if token else headers
        r = await self.s.post(self.base + "/rooms/%s/gif-search" % rid, headers=h)
        return r.status, (await r.json() if r.status == 200 else await r.text())

    async def key(self, token: str) -> KeyReply:
        """What someone who may have the key is handed."""
        status, got = await self.ask(token)
        assert status == 200 and not isinstance(got, str), got
        return got

    async def save(self, **settings: object) -> tuple[int, str]:
        r = await self.s.post(self.base + "/admin", json=settings, headers=_basic("pw"))
        return r.status, await r.text()

    @contextlib.asynccontextmanager
    async def page(self, token: str, rid: str = "group1") -> AsyncGenerator[tuple[ClientConnection, JoinedOut]]:
        """A room page's socket, and its `joined`."""
        async with websockets.connect(chat_ws(self.base)) as ws:
            await ws.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "token": token}))
            yield ws, await recv_type(ws, JoinedOut)


def run(
    scenario: Callable[[Server], Awaitable[None]],
    key: str = KEY,
    signed_in: bool = True,
    config: str | None = None,
    history_path: str | None = None,
    profiles_path: str | None = None,
    telemetry_path: str | None = None,
) -> None:
    async def main() -> None:
        async with aiohttp.ClientSession() as s:
            srv = Server(s)
            srv.app = create_app(
                checked_cfg({"klipyKey": key}),
                config or scratch_path(),
                "pw",
                identity_check=srv.whoami if signed_in else None,
                history_path=history_path,
                profiles_path=profiles_path,
                telemetry_path=telemetry_path,
            )
            runner = web.AppRunner(srv.app, access_log_class=AccessLog)
            srv.base = await start(runner)
            try:
                await scenario(srv)
            finally:
                await runner.cleanup()

    asyncio.run(main())


def test_someone_in_the_room_gets_the_key_and_the_pages_only_its_id() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (_, j):
            r = await srv.s.post(srv.base + "/rooms/group1/gif-search", headers={"X-Jellyfin-Token": ALICE})
            assert r.status == 200 and r.headers["Cache-Control"] == "no-store"
            assert await r.json() == {"key": KEY, "id": j["gifSearch"]}
            assert j["gifSearch"] and KEY not in json.dumps(j)

    run(scenario)


def test_nobody_else_gets_it() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (a, _):
            for token, headers in (("", {}), ("", {"X-Watchparty-User": "alice"}), ("tok-nobody-09", {})):
                assert (await srv.ask(token, **headers))[0] == 401
            assert (await srv.ask(BOB))[0] == 403  # signed in, and not in the room
            assert (await srv.ask(ALICE, rid="group2"))[0] == 404  # no such room
            async with srv.page(BOB, "group2"):
                assert (await srv.ask(BOB, rid="group2"))[0] == 200
                assert (await srv.ask(BOB))[0] == 403  # in another room only
                assert (await srv.ask(ALICE, rid="group2"))[0] == 403
            async with srv.page(BOB) as (b, _):
                assert (await srv.ask(BOB))[0] == 200
                # invite-only now: he may not join, even while his socket is still being closed
                srv.app[keys.HUB].rooms["room:group1"].party.meta.update(access="list", allowed=[], by="alice")
                assert (await srv.ask(BOB))[0] == 403 and not b.close_code
                assert (await srv.ask(ALICE))[0] == 200
            await until_mark(a)

    run(scenario)


def test_jellyfin_is_asked_afresh_each_time() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(BOB), srv.page(ALICE):
            assert (await srv.ask(BOB))[0] == 200
            assert srv.jellyfin is not None
            del srv.jellyfin[BOB]  # the host disables his account
            assert (await srv.app[keys.HUB].ident.whoami(BOB)) == "bob"  # (the other routes still know him)
            assert (await srv.ask(BOB))[0] == 401
            srv.jellyfin = None
            assert (await srv.ask(ALICE))[0] == 503

    run(scenario)


def test_an_answer_from_before_he_was_disabled_does_not_count() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(BOB):
            ident, asked, arrives = srv.app[keys.HUB].ident, asyncio.Event(), asyncio.Event()
            whoami = ident.check
            assert whoami is not None

            async def on_its_way(token: str) -> str | None:
                name = await whoami(token)
                asked.set()
                await arrives.wait()
                return name

            ident.forget()
            ident.check = on_its_way
            earlier = asyncio.create_task(ident.whoami(BOB))
            await asked.wait()
            ident.check = whoami
            assert srv.jellyfin is not None
            del srv.jellyfin[BOB]
            assert (await asyncio.wait_for(srv.ask(BOB), 2))[0] == 401
            arrives.set()
            assert await earlier == "bob"

    run(scenario)


def test_what_changed_while_jellyfin_was_asked_counts() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (a, j):
            whoami, saves = srv.app[keys.HUB].ident.check, [{"klipyKey": KEY2}, {"klipyKey": ""}]
            assert whoami is not None

            async def slow(token: str) -> str | None:
                assert (await srv.save(**saves.pop(0)))[0] == 200
                return await whoami(token)

            srv.app[keys.HUB].ident.check = slow
            got = await srv.key(ALICE)
            assert got == {"key": KEY2, "id": (await recv_type(a, GifSearchOut))["id"]}
            assert got["id"] != j["gifSearch"]
            assert (await srv.ask(ALICE))[0] == 404

    run(scenario)


def test_changing_or_clearing_the_key_tells_every_room() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (a, j), srv.page(BOB, "group2") as (b, j2):
            ids = [j["gifSearch"]]
            assert j2["gifSearch"] == ids[0]
            for key in (KEY2, KEY):  # (the first one again: a new id all the same)
                assert (await srv.save(klipyKey=key))[0] == 200
                heard = [await recv_type(ws, GifSearchOut) for ws in (a, b)]
                assert heard[0] == heard[1] == {"type": "gif-search", "id": heard[0]["id"]}
                ids.append(heard[0]["id"])
                assert (await srv.ask(ALICE))[1] == {"key": key, "id": ids[-1]}
            assert len(set(ids)) == 3
            async with srv.page(CAROL) as (_, j3):
                assert j3["gifSearch"] == ids[-1]
            # a save that leaves it alone says nothing
            await until_mark(a)
            assert (await srv.save(instanceName="Friday"))[0] == 200
            assert "gif-search" not in [f["type"] for f in await until_mark(a)]
            assert (await srv.save(klipyKey=""))[0] == 200
            for ws in (a, b):
                assert await recv_type(ws, GifSearchOut) == {"type": "gif-search", "id": None}
            assert (await srv.ask(ALICE))[0] == 404
            async with srv.page(CAROL) as (_, j3):
                assert j3["gifSearch"] is None

    run(scenario)


@pytest.mark.parametrize("key, signed_in", [("", True), (KEY, False)])
def test_no_key_or_no_sign_in_is_no_search(key: str, signed_in: bool) -> None:
    async def scenario(srv: Server) -> None:
        async with websockets.connect(chat_ws(srv.base)) as ws:
            await ws.send(json.dumps({"type": "hello", "groupId": "room:group1", "user": "alice", "token": ALICE}))
            assert (await recv_type(ws, JoinedOut))["gifSearch"] is None
            status, says = await srv.ask(ALICE, **{"X-Watchparty-User": "alice"})
            assert status == 404 and KEY not in says

    run(scenario, key, signed_in)


def test_turning_the_sign_in_on_brings_the_search() -> None:
    async def scenario(srv: Server) -> None:
        srv.app[keys.CONFIG]["jellyfinAuth"] = False
        async with websockets.connect(chat_ws(srv.base)) as ws:
            await ws.send(json.dumps({"type": "hello", "groupId": "room:group1", "user": "alice"}))
            await recv_type(ws, JoinedOut)
            assert (await srv.save(jellyfinAuth=True))[0] == 200
            assert (await recv_type(ws, GifSearchOut))["id"]

    run(scenario, signed_in=False)


def test_the_log_says_who_got_which_key_once(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)

    def given() -> list[str]:
        return [r.getMessage().split("given ")[1] for r in caplog.records if "key given" in r.getMessage()]

    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (_, j), srv.page(BOB):
            for token in (ALICE, ALICE, BOB, ALICE):
                assert (await srv.ask(token))[0] == 200
            assert given() == ["user=%s key-id=%s" % (u, j["gifSearch"]) for u in ("alice", "bob")]
            await srv.save(klipyKey=KEY2)
            got = await srv.key(ALICE)
            assert given()[2:] == ["user=alice key-id=%s" % got["id"]]

    run(scenario)


def test_the_key_is_written_nowhere_but_the_settings_file(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    config = scratch_path()
    folder = os.path.dirname(config)
    at = lambda name: os.path.join(folder, name)
    said: list[str] = []

    async def scenario(srv: Server) -> None:
        assert (await srv.save(klipyKey=KEY))[0] == 200
        async with srv.page(ALICE) as (a, j):
            assert (await srv.key(ALICE))["key"] == KEY
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            said.append(json.dumps([j, await recv_type(a, MsgOut)]))
            for path, headers in (
                ("/config.json", {}),
                ("/rooms.json", {"X-Jellyfin-Token": ALICE}),
                ("/profile", {"X-Jellyfin-Token": ALICE}),
                ("/admin", _basic("pw")),
            ):
                r = await srv.s.get(srv.base + path, headers=headers)
                assert r.status == 200
                said.append(await r.text())
            assert 'id="klipyKey"' in said[-1] and 'data-kept="1"' in said[-1]
            status, says = await srv.save(klipyKey=KEY + " and more")
            assert status == 400 and says.startswith('{"error": "klipyKey')
            said.append(says)
            said.append((await srv.save(instanceName="Friday"))[1])
            row = {"type": "startup", "trigger": "room-item", "res": "pbinfo@1+2"}
            assert (await srv.s.post(srv.base + "/telemetry", json=row)).status == 204
            await srv.save(klipyKey=KEY2)
            said.append(json.dumps(await recv_type(a, GifSearchOut)))

    run(
        scenario,
        "",
        config=config,
        history_path=at("history.json"),
        profiles_path=at("profiles.json"),
        telemetry_path=at("telemetry.jsonl"),
    )
    with open(config, encoding="utf-8") as f:
        cfg = json.load(f)
    assert cfg["klipyKey"] == KEY2
    # a hand edit that fails its check costs the search, and isn't quoted either
    with open(at("edited.json"), "w", encoding="utf-8") as f:
        json.dump(dict(cfg, klipyKey=KEY + "\n"), f)
    assert cfgmod.load_config(at("edited.json"))["klipyKey"] == ""
    os.remove(at("edited.json"))
    files = sorted(os.listdir(folder))
    assert files == ["config.json", "history.json", "profiles.json", "telemetry.jsonl"]
    for name in files[1:]:
        with open(at(name), encoding="utf-8") as f:
            said.append(f.read())
    assert "/gif-search" in caplog.text and "klipyKey" in caplog.text  # (the access log and the bad edit)
    said.append(caplog.text)
    assert [s for s in said if "MADEUPkey" in s] == []


# ---- a picked GIF ----

URL = "https://static.klipy.com/ii/0f1e/ab/cd/party-cat.gif"
PICK: KlipyAttached = {"kind": "klipy", "id": "party-cat-4xY_1", "url": URL, "w": 498, "h": 280, "name": "Party Cat"}
BAD_PICKS: list[dict[str, object]] = [
    *(
        dict(PICK, url=url)
        for url in (
            URL.replace("https", "http"),
            URL.replace("https:", ""),
            URL.replace("static.klipy.com", "api.klipy.com"),
            URL.replace("static.klipy.com", "klipy.com"),
            URL.replace("static.klipy.com", "static3.klipy.com"),
            URL.replace("static.klipy.com", "static.klipy.com.evil.example"),
            URL.replace("static.klipy.com", "evil.example/static.klipy.com"),
            URL.replace("static.klipy.com", "static.klipy.com@evil.example"),
            URL.replace("static.klipy.com", "evil.example@static.klipy.com"),
            URL.replace("static.klipy.com", "static.klipy.com:8443"),
            URL.replace("static.klipy.com", "static.klipy.com:443"),
            URL.replace("static.klipy.com", "evil.example\\@static.klipy.com"),
            URL.replace("static.klipy.com", "evil.example#static.klipy.com"),
            URL.replace("static.klipy.com", "static.klipy\u3002com"),
            URL.replace("static", "sta\ttic"),
            " " + URL,
            URL + "\n",
            URL + '"onerror="x',
            URL + "a" * 500,
            "javascript:alert(1)",
            "",
            None,
            [URL],
        )
    ),
    *(dict(PICK, w=w) for w in (0, -1, 2049, True, 498.5, "498", None)),
    dict(PICK, h=0),
    *(dict(PICK, id=gid) for gid in ("", "a b", "../x", "a\n", "a" * 201, 7, None)),
    *(dict(PICK, name=title) for title in (None, 7, ["x"])),
    {k: v for k, v in PICK.items() if k != "name"},
    dict(PICK, kind="KLIPY"),
    dict(PICK, kind=["klipy"]),
]


async def say(ws: ClientConnection, gif: object, **more: object) -> None:
    await ws.send(json.dumps({"type": "msg", "gif": gif, **more}))


async def stick(ws: ClientConnection, gif: object, **more: object) -> None:
    await ws.send(json.dumps({"type": "sticker", "gif": gif, "x": 0.5, "y": 0.5, "s": 1, **more}))


def test_a_picked_gif_in_a_message_and_a_sticker() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (a, _), srv.page(BOB) as (b, _):
            await say(a, dict(PICK, by="mallory", ext="exe"), text="something else", item="S1E1")
            m = await recv_type(b, MsgOut)
            assert m["gif"] == PICK and m["text"] == "Party Cat" and m["user"] == "alice" and m["item"] == "S1E1"
            await b.send(json.dumps({"type": "msg", "text": "ha", "replyTo": m["id"]}))
            quote = (await recv_type(b, MsgOut))["replyTo"]
            assert quote is not None and quote["text"] == "Party Cat" and quote["gif"] is True
            # its title is anybody's words: never what a sticker says over the movie on an older tab
            await stick(a, PICK, e="🙂")
            st = await recv_type(b, StickerOut)
            assert st["gif"] == PICK and st["e"] == "GIF" and st["user"] == "alice"
            async with srv.page(CAROL) as (_, j):
                assert [e.get("gif") for e in j["history"]] == [PICK, None] and j["stickers"][0]["gif"] == PICK
                assert j["goneGifs"] == []  # (not one of hers that she removed)

    run(scenario)


@pytest.mark.parametrize(
    "title, shown",
    [
        ("  Party\n\x00 Cat\u202e\ud83d ", "Party Cat"),
        ("", "GIF"),
        ("\n", "GIF"),
        ("x" * 300, "x" * 100),
        ("Fête 🎉", "Fête 🎉"),
    ],
)
def test_its_title_is_cleaned(title: str, shown: str) -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (a, _):
            await say(a, dict(PICK, name=title))
            m = await recv_type(a, MsgOut)
            assert m["text"] == m["gif"]["name"] == shown

    run(scenario)


def test_what_the_search_cannot_have_given_is_refused() -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (a, _):
            for bad in BAD_PICKS:
                await say(a, bad, text="cat")
                await stick(a, bad, e="🙂")
                assert (await recv_type(a, StickerNoOut))["reason"] == "bad", bad
            assert not [f for f in await until_mark(a) if f["type"] in ("msg", "sticker")]

    run(scenario)


@pytest.mark.parametrize("key, signed_in", [("", True), (KEY, False)])
def test_without_the_search_a_picked_gif_is_refused(key: str, signed_in: bool) -> None:
    async def scenario(srv: Server) -> None:
        async with srv.page(ALICE) as (a, _):
            await say(a, PICK)
            await stick(a, PICK)
            assert (await recv_type(a, StickerNoOut))["reason"] == "bad"
            assert not [f for f in await until_mark(a) if f["type"] in ("msg", "sticker")]

    run(scenario, key, signed_in)


def test_a_restart_keeps_it_with_or_without_the_search() -> None:
    config, history = scratch_path(), scratch_path("history.json")

    async def posted(srv: Server) -> None:
        async with srv.page(ALICE) as (a, _):
            await say(a, PICK)
            await recv_type(a, MsgOut)

    async def still_there(srv: Server) -> None:
        async with srv.page(ALICE) as (_, j):
            assert j["history"][0]["gif"] == PICK and j["goneGifs"] == []

    run(posted, config=config, history_path=history)
    run(still_there, "", config=config, history_path=history)


def test_klipys_other_picture_hosts() -> None:
    for host in ("static1.klipy.com", "static2.klipy.com"):
        pick = dict(PICK, url=URL.replace("static.klipy.com", host))
        assert clean_attached(pick) == pick


def test_a_saved_one_goes_through_the_same_check() -> None:
    def back(gif: object) -> HistoryWire:
        saved = {"id": "1", "user": "alice", "text": "Party Cat", "ts": 1, "reactions": {}, "gif": gif}
        entry = wire._restore_entry(json.loads(json.dumps(saved)))
        assert entry is not None
        return wire.hist_wire(entry)

    assert back(dict(PICK, size=9))["gif"] == PICK
    assert back(dict(PICK, name="a\nb"))["gif"]["name"] == "a b"
    for bad in BAD_PICKS:
        got = back(bad)
        assert "gif" not in got and got["text"] == "Party Cat", bad
