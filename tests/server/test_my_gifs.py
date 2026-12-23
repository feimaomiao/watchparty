"""A person's own GIFs (chat/gifs.py, room/mygifs.py, ProfileStore.gifs).

Only theirs to see, use and change, attached to a message or a sticker by the server's word alone, and a file
lives as long as a saved profile lists it. (What a file must be, and the adding itself, are test_gifs.py's.)
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
from typing import TYPE_CHECKING, TypedDict, Unpack

import aiohttp
import pytest
import websockets
from helpers import chat_ws, default_cfg, join, recv_type, scratch_path, serve, until_mark
from test_gifs import entry, gif, webp

from watchparty import keys, wire
from watchparty import profiles as p
from watchparty.app import create_app
from watchparty.chat import gifs as g
from watchparty.messages import GifGoneOut, MsgOut, MyGifsOut, StickerNoOut, StickerOut

if TYPE_CHECKING:
    from aiohttp import web
    from websockets.asyncio.client import ClientConnection

    from watchparty.chat.gifs import MineAttached, OwnGif
    from watchparty.identity import Whoami
    from watchparty.wire import HistoryWire

ALICE, BOB = {"X-Watchparty-User": "alice"}, {"X-Watchparty-User": "bob"}


class Options(TypedDict, total=False):
    """What a test here sets of create_app's arguments."""

    gifs_dir: str
    profile_gifs_dir: str
    profiles_path: str
    history_path: str
    identity_check: Whoami


def own(name: str = "cat", n: int = 1, *, id: str | None = None, size: int = 9) -> OwnGif:
    """entry() as a person's set has it: nobody else could have added it."""
    e = entry(name, n, id=id, size=size)
    return {"name": e["name"], "id": e["id"], "ext": e["ext"], "w": e["w"], "h": e["h"], "size": e["size"]}


async def _start(**kw: Unpack[Options]) -> tuple[web.AppRunner, str, web.Application]:
    app = create_app(default_cfg(), scratch_path(), "", **kw)
    runner, base = await serve(app)
    return runner, base, app


async def post(
    s: aiohttp.ClientSession, base: str, name: str, data: bytes | None = None, who: dict[str, str] = ALICE
) -> tuple[int, OwnGif | str]:
    r = await s.post(base + "/profile/gifs", params={"name": name}, data=data or gif(), headers=who)
    return r.status, (await r.json() if r.status == 200 else await r.text())


async def posted(
    s: aiohttp.ClientSession, base: str, name: str, data: bytes | None = None, who: dict[str, str] = ALICE
) -> OwnGif:
    """A GIF the set takes -> its entry."""
    status, got = await post(s, base, name, data, who)
    assert status == 200 and not isinstance(got, str), (status, got)
    return got


async def drop(s: aiohttp.ClientSession, base: str, gid: str, who: dict[str, str] = ALICE) -> tuple[int, str]:
    r = await s.delete(base + "/profile/gifs/" + gid, headers=who)
    return r.status, await r.text()


async def mine(s: aiohttp.ClientSession, base: str, who: dict[str, str] = ALICE) -> list[OwnGif]:
    return (await (await s.get(base + "/profile", headers=who)).json())["gifs"]


def attached(e: OwnGif) -> MineAttached:
    return {"kind": "mine", "name": e["name"], "id": e["id"], "ext": e["ext"], "w": e["w"], "h": e["h"]}


async def say(ws: ClientConnection, asked: object, **more: object) -> None:
    await ws.send(json.dumps({"type": "msg", "gif": asked, **more}))


async def stick(ws: ClientConnection, asked: object, **more: object) -> None:
    await ws.send(json.dumps({"type": "sticker", "gif": asked, "x": 0.5, "y": 0.5, "s": 1, **more}))


def test_add_serve_use_and_remove() -> None:
    folder = scratch_path("profile-gifs")

    async def scenario() -> None:
        runner, base, _ = await _start(profile_gifs_dir=folder)
        url = chat_ws(base)
        async with websockets.connect(url) as a, websockets.connect(url) as b, aiohttp.ClientSession() as s:
            assert (await join(a, "room:group1", "alice"))["myGifs"] == []
            await join(b, "room:group1", "bob")
            one = await posted(s, base, "party_cat")
            assert one == {"name": "party_cat", "id": one["id"], "ext": "gif", "w": 40, "h": 30, "size": len(gif())}
            assert await mine(s, base) == [one] and await mine(s, base, BOB) == []
            assert os.listdir(folder) == [one["id"] + ".gif"]
            r = await s.get(base + "/profile-gifs/%s.gif" % one["id"])
            assert r.status == 200 and await r.read() == gif() and r.headers["Content-Type"] == "image/gif"
            assert r.headers["X-Content-Type-Options"] == "nosniff"
            assert "default-src 'none'" in r.headers["Content-Security-Policy"]
            assert "private" in r.headers["Cache-Control"] and "immutable" in r.headers["Cache-Control"]
            for at in ("/gifs/%s.gif" % one["id"], "/profile-gifs/%s.webp" % one["id"], "/profile-gifs/x.gif"):
                assert (await s.get(base + at)).status == 404
            # only its kind and id are read: the rest is what her own set says
            await until_mark(b)
            ask = {"kind": "mine", "id": one["id"], "name": "evil", "ext": "exe", "w": 9999, "url": "http://x"}
            await say(a, ask, text="something else", item="S1E1")
            m = await recv_type(b, MsgOut)
            assert m["gif"] == attached(one) and m["text"] == "party_cat" and m["item"] == "S1E1"
            await stick(a, ask, e="🙂")
            st = await recv_type(b, StickerOut)
            assert st["gif"] == attached(one) and st["e"] == "party_cat" and st["user"] == "alice"
            # a quote of it says it was one: its name is a word there, whatever else goes by it
            await b.send(json.dumps({"type": "msg", "text": "ha", "replyTo": m["id"]}))
            r = (await recv_type(b, MsgOut))["replyTo"]
            assert r is not None and r["text"] == "party_cat" and r["gif"] is True
            async with websockets.connect(url) as c:
                j = await join(c, "room:group1", "carol")
                assert [e.get("gif") for e in j["history"]] == [None, attached(one), None]
                assert "gif" not in j["history"][0]
                assert j["stickers"][0]["gif"] == attached(one)
                assert j["myGifs"] == [] and j["goneGifs"] == []
            # removed: the room that shows it hears so, whoever comes later too
            assert (await drop(s, base, one["id"]))[0] == 204
            assert await recv_type(b, GifGoneOut) == {"type": "gif-gone", "id": one["id"]}
            assert os.listdir(folder) == [] and await mine(s, base) == []
            assert (await s.get(base + "/profile-gifs/%s.gif" % one["id"])).status == 404
            assert (await drop(s, base, one["id"]))[0] == 404
            async with websockets.connect(url) as c:
                assert (await join(c, "room:group1", "carol"))["goneGifs"] == [one["id"]]
            await until_mark(b)
            await say(a, ask)
            assert not [f for f in await until_mark(b, a) if f["type"] == "msg"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_somebody_elses_gif_is_refused() -> None:
    async def scenario() -> None:
        runner, base, _ = await _start()
        url = chat_ws(base)
        async with websockets.connect(url) as a, websockets.connect(url) as b, aiohttp.ClientSession() as s:
            await join(a, "room:group1", "alice")
            await join(b, "room:group1", "bob")
            one = await posted(s, base, "cat")
            await say(a, {"kind": "mine", "id": one["id"]})
            for ws in (a, b):
                await recv_type(ws, MsgOut)
            # he has seen its id, and still can't send, stick or remove it
            for asked in (
                {"kind": "mine", "id": one["id"]},
                {"kind": "room", "id": one["id"]},
                {"id": one["id"]},
                {"kind": "mine"},
                {"kind": "mine", "id": [one["id"]]},
                attached(one),
                one["id"],
                [],
                False,
            ):
                await say(b, asked, text="cat")
                await stick(b, asked, e="🙂")
                assert (await recv_type(b, StickerNoOut))["reason"] == "bad"
            assert (await drop(s, base, one["id"], BOB))[0] == 404
            assert not [f for f in await until_mark(a, b) if f["type"] in ("msg", "sticker", "gif-gone")]
            assert await mine(s, base) == [one]
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_list_goes_to_its_owner_alone_in_every_room() -> None:
    async def scenario() -> None:
        runner, base, _ = await _start()
        url = chat_ws(base)
        async with (
            websockets.connect(url) as a1,
            websockets.connect(url) as a2,
            websockets.connect(url) as b,
            aiohttp.ClientSession() as s,
        ):
            await join(a1, "room:group1", "alice")
            await join(a2, "room:group2", "alice")  # another tab, another party
            seen: list[object] = [await join(b, "room:group1", "bob")]
            one = await posted(s, base, "cat")
            for ws in (a1, a2):
                assert await recv_type(ws, MyGifsOut) == {"type": "my-gifs", "gifs": [one]}
            async with websockets.connect(url) as a3:
                assert (await join(a3, "room:group1", "alice"))["myGifs"] == [one]
            async with websockets.connect(url) as c:
                seen.append(await join(c, "room:group1", "carol"))
            assert (await drop(s, base, one["id"]))[0] == 204
            for ws in (a1, a2):
                assert (await recv_type(ws, MyGifsOut))["gifs"] == []
            # nobody posted it: not one word of it reached anyone else, on the socket or over HTTP
            seen += await until_mark(b)
            seen.append(await (await s.get(base + "/rooms.json", headers=BOB)).json())
            seen.append(await (await s.get(base + "/profile", headers=BOB)).json())
            assert one["id"] not in json.dumps(seen)
        await runner.cleanup()

    asyncio.run(scenario())


def test_what_a_set_holds(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        store = app[keys.HUB].profiles
        async with aiohttp.ClientSession() as s:
            await post(s, base, "Cat")
            status, says = await post(s, base, "cat")
            assert status == 409 and says == "You have a GIF called cat already."
            assert (await post(s, base, "cat", who=BOB))[0] == 200  # (his own set)
            for name, data, status in (("c", None, 400), ("page", b"<svg/>", 400), ("heavy", gif(pad=g.GIF_MAX), 413)):
                assert (await post(s, base, name, data))[0] == status
            monkeypatch.setattr(g, "MINE", dataclasses.replace(g.MINE, bytes_max=2 * len(gif())))
            assert [(await post(s, base, n))[0] for n in ("g2", "g3")] == [200, 409]
            monkeypatch.undo()
            store.profiles["alice"]["gifs"] = [own("g%d" % n, n) for n in range(30)]
            status, says = await post(s, base, "more")
            assert status == 409 and says == "You have 30 GIFs already. Remove one first."
            store.profiles["alice"]["gifs"] = [own("big%d" % n, n, size=g.GIF_MAX) for n in range(6)]
            assert (await post(s, base, "ok"))[0] == 200  # (48 MB and a little)
            _, says = await post(s, base, "over", gif(pad=3 * 1024 * 1024))
            assert isinstance(says, str) and says.startswith("Your GIFs would be over 50 MB")
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_set_that_changed_while_the_file_was_written(monkeypatch: pytest.MonkeyPatch) -> None:
    folder = scratch_path("profile-gifs")

    async def scenario() -> None:
        runner, _, app = await _start(profile_gifs_dir=folder)
        hub = app[keys.HUB]
        keep = hub.profiles.gif_files.add

        def slow(data: bytes, ext: str) -> str:  # (off the loop: the other tab's GIF by that name is in the list first)
            hub.profiles.profiles["alice"] = {"seen": 1, "gifs": [own("LATE")]}
            return keep(data, ext)

        monkeypatch.setattr(hub.profiles.gif_files, "add", slow)
        with pytest.raises(g.GifRefused) as e:
            await hub.my_gifs.add("alice", "late", gif())
        assert e.value.status == 409 and os.listdir(folder) == []
        assert hub.profiles.gifs("alice") == [own("LATE")]
        await runner.cleanup()

    asyncio.run(scenario())


def test_it_needs_a_sign_in_and_is_the_tokens_own() -> None:
    async def scenario() -> None:
        async def identify(token: str) -> str | None:
            return {"a" * 32: "alice", "d" * 32: None}.get(token, "")

        runner, base, app = await _start(identity_check=identify)
        async with aiohttp.ClientSession() as s:
            assert (await post(s, base, "cat"))[0] == 401
            assert (await post(s, base, "cat", who={"X-Jellyfin-Token": "d" * 32}))[0] == 503
            assert (await drop(s, base, "0" * 32))[0] == 401
            one = await posted(s, base, "cat", who={"X-Jellyfin-Token": "a" * 32, "X-Watchparty-User": "bob"})
            assert app[keys.HUB].profiles.gifs("alice") == [one] and app[keys.HUB].profiles.gifs("bob") == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_restart_keeps_them_and_sweeps_what_no_profile_lists() -> None:
    rooms, folder = scratch_path("gifs"), scratch_path("profile-gifs")
    kw: Options = {"gifs_dir": rooms, "profile_gifs_dir": folder}
    kw |= {"profiles_path": scratch_path("profiles.json"), "history_path": scratch_path("history.json")}

    async def scenario() -> None:
        runner, base, app = await _start(**kw)
        async with websockets.connect(chat_ws(base)) as a, aiohttp.ClientSession() as s:
            await join(a, "room:group1", "alice")
            one = await posted(s, base, "cat", webp())
            # saved already: a crash now loses nothing
            assert p.ProfileStore(kw["profiles_path"]).load().gifs("alice") == [one]
            await say(a, {"kind": "mine", "id": one["id"]})
            await recv_type(a, MsgOut)
            in_room = await app[keys.HUB].gifs.add("group1", "alice", "cat", gif())
        await runner.cleanup()
        app[keys.HUB].profiles.gif_files.add(gif(), "gif")  # a crash between the file and the list
        runner, base, app = await _start(**kw)
        # each folder's own list goes over it: neither sweep takes the other's
        assert os.listdir(folder) == [one["id"] + ".webp"] and os.listdir(rooms) == [in_room["id"] + ".gif"]
        async with websockets.connect(chat_ws(base)) as a:
            j = await join(a, "room:group1", "alice")
            assert j["myGifs"] == [one] and j["history"][0]["gif"] == attached(one) and j["goneGifs"] == []
        await runner.cleanup()

    asyncio.run(scenario())


@pytest.mark.parametrize("broken", ["{", "[]", '{"profiles": 1}', None])
def test_profiles_that_cannot_be_read_cost_no_gif(broken: str | None) -> None:
    folder, path = scratch_path("profile-gifs"), scratch_path("profiles.json")
    if broken is not None:
        with open(path, "w", encoding="utf-8") as f:
            f.write(broken)
    name = p.ProfileStore(None, None, folder).gif_files.add(gif(), "gif") + ".gif"
    s = p.ProfileStore(path, None, folder).load()
    s.set_nick("alice", "Ally")
    assert s.save() and os.listdir(folder) == [name]


def _with_a_gif(folder: str, path: str, user: str = "old") -> p.ProfileStore:
    s = p.ProfileStore(path, None, folder).load()
    s.add_gif(user, own("cat", id=s.gif_files.add(gif(), "gif")))
    s.set_picture(user, b"jpeg")
    return s


def test_an_evicted_profile_takes_its_gifs_along_once_that_is_saved(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(p, "LIMIT", 2)
    folder, path = scratch_path("profile-gifs"), scratch_path("profiles.json")
    s = _with_a_gif(folder, path)
    s.profiles["old"]["seen"] = 1
    assert s.save()
    for user in ("b", "c"):
        s.touch(user)
    assert "old" not in s.profiles
    # profiles.json still names it: a crash now must find the file
    assert len(os.listdir(folder)) == 1 and len(s.pictures._mem) == 1
    assert s.save() and os.listdir(folder) == [] and s.pictures._mem == {}


def test_a_removal_that_cannot_be_saved_keeps_the_file_until_one_can() -> None:
    folder, path = scratch_path("profile-gifs"), scratch_path("profiles.json")
    s = _with_a_gif(folder, path)
    assert s.save()
    one = s.gifs("old")[0]
    os.mkdir(path + ".tmp")  # the atomic write's temp file can't be made
    assert s.remove_gif("old", one["id"]) == one and s.remove_gif("old", one["id"]) is None
    assert not s.save() and len(os.listdir(folder)) == 1
    assert p.ProfileStore(path).load().gifs("old") == [one]
    os.rmdir(path + ".tmp")
    assert s.save() and os.listdir(folder) == []


def test_a_bad_saved_entry_costs_only_itself() -> None:
    good = own("cat", 1)
    rec = {"seen": 1, "nick": "Al", "gifs": [good, own("CAT", 2), own("up", 3, id="../../x"), 7, own("yes", 4, size=0)]}
    assert p._clean(rec) == {"seen": 1, "nick": "Al", "gifs": [good]}
    assert p._clean({"seen": 1, "gifs": "cat"}) == {"seen": 1}
    many = p._clean({"seen": 1, "gifs": [own("g%d" % n, n) for n in range(80)]})
    assert many is not None and len(many["gifs"]) == g.MINE.most
    # `by` is the room lists' alone
    assert g.clean_gifs(g.MINE, [entry()]) == [own()] and g.clean_gifs(g.ROOM, [own()]) == [entry(by="")]


def test_a_saved_message_keeps_its_gif_and_a_hostile_one_does_not() -> None:
    ref = attached(own())
    base = {"id": "1", "user": "alice", "text": "cat", "ts": 1, "reactions": {}}

    def back(v: object) -> HistoryWire:
        kept = wire._restore_entry(json.loads(json.dumps({**base, "gif": v})))
        assert kept is not None
        return wire.hist_wire(kept)

    assert back(ref)["gif"] == ref
    assert back(dict(ref, url="http://x", size=9))["gif"] == ref
    for bad in (
        None,
        7,
        "cat",
        [ref],
        {},
        dict(ref, kind="room"),
        dict(ref, kind=["mine"]),
        {k: v for k, v in ref.items() if k != "kind"},
        dict(ref, id="../../config"),
        dict(ref, id=ref["id"] + "\n"),
        dict(ref, name="<b>"),
        dict(ref, name=None),
        dict(ref, ext="svg"),
        dict(ref, w=0),
        dict(ref, w=True),
        dict(ref, h=g.GIF_SIDE_MAX + 1),
        dict(ref, h="30"),
    ):
        got = back(bad)
        assert "gif" not in got and got["text"] == "cat", bad


def test_a_sticker_of_it_is_under_the_same_gate() -> None:
    async def scenario() -> None:
        runner, base, _ = await _start()
        async with websockets.connect(chat_ws(base)) as a, aiohttp.ClientSession() as s:
            await join(a, "room:group1", "alice")
            one = await posted(s, base, "cat")
            asked = {"kind": "mine", "id": one["id"]}
            await stick(a, asked, s=None)
            assert (await recv_type(a, StickerNoOut))["reason"] == "bad"
            for _ in range(3):
                await stick(a, asked)
                await recv_type(a, StickerOut)
            await stick(a, asked)
            assert (await recv_type(a, StickerNoOut))["reason"] == "cooldown"
        await runner.cleanup()

    asyncio.run(scenario())
