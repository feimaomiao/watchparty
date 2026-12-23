"""A room's own GIFs (chat/gifs.py, room/roomgifs.py).

Which files are taken, who may add and remove one, who hears of it, and that a file lives exactly as long as a
room lists it.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import os
import time
from typing import TYPE_CHECKING

import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, join, recv_type, scratch_path, serve, until_mark

from watchparty import keys
from watchparty.app import create_app
from watchparty.chat import gifs as g
from watchparty.messages import GifsOut, StickerNoOut, StickerOut

if TYPE_CHECKING:
    from collections.abc import Callable

    from watchparty.chat.gifs import Gif
    from watchparty.identity import Whoami
    from watchparty.jsonfile import Json

ALICE, BOB, CAROL = ({"X-Watchparty-User": n} for n in ("alice", "bob", "carol"))
RID = "group1"


def gif(
    w: int = 40,
    h: int = 30,
    frame: tuple[int, int, int, int] | None = None,
    table: bool = True,
    ext: bytes = b"",
    pad: int = 0,
    sig: bytes = b"GIF89a",
) -> bytes:
    """A GIF as far as the server reads one: the screen, a color table, extensions, the first frame's header."""
    x, y, fw, fh = frame or (0, 0, w, h)
    out = sig + w.to_bytes(2, "little") + h.to_bytes(2, "little") + (b"\x81" if table else b"\0") + b"\0\0"
    out += bytes(12) if table else b""
    out += b"\x21\xff\x0bNETSCAPE2.0\x03\x01\0\0\0" + ext
    out += b"\x2c" + b"".join(v.to_bytes(2, "little") for v in (x, y, fw, fh)) + b"\0"
    return out + bytes(pad) + b"\x3b"


def webp(kind: bytes = b"VP8X", w: int = 40, h: int = 30) -> bytes:
    if kind == b"VP8 ":
        body = b"\x10\0\0\x9d\x01\x2a" + w.to_bytes(2, "little") + h.to_bytes(2, "little")
    elif kind == b"VP8L":
        body = b"\x2f" + ((w - 1) | (h - 1) << 14).to_bytes(4, "little") + bytes(5)
    else:
        body = b"\x02\0\0\0" + (w - 1).to_bytes(3, "little") + (h - 1).to_bytes(3, "little")
    return b"RIFF" + (12 + len(body)).to_bytes(4, "little") + b"WEBP" + kind + len(body).to_bytes(4, "little") + body


@pytest.mark.parametrize(
    "data, got",
    [
        (gif(), ("gif", 40, 30)),
        (gif(sig=b"GIF87a", table=False), ("gif", 40, 30)),
        (gif(ext=b"\x21\xfe\x05hello\0\x21\xf9\x04\0\0\0\0\0"), ("gif", 40, 30)),
        (gif(1, 1, frame=(0, 0, 60000, 60000)), ("gif", 60000, 60000)),  # browsers grow the screen to it
        (gif(0, 0, frame=(0, 0, 40, 30)), ("gif", 40, 30)),
        (gif(frame=(0, 0, 0, 30)), None),
        (gif(ext=b"\x21\xfe\xff"), None),  # a comment that runs past the end
        (gif(ext=b"\x21\xfe" + b"\x01a" * g.GIF_HEAD_MAX + b"\0"), None),
        (webp(b"VP8 "), ("webp", 40, 30)),
        (webp(b"VP8L"), ("webp", 40, 30)),
        (webp(b"VP8L", 16384, 1), ("webp", 16384, 1)),
        (webp(b"VP8X"), ("webp", 40, 30)),
        (webp(b"VP8X", 1 << 24, 1 << 24), ("webp", 1 << 24, 1 << 24)),
        (webp(b"ALPH"), None),
        (webp(b"VP8 ").replace(b"\x9d\x01\x2a", b"\0\0\0"), None),
        (b"RIFF\0\0\0\0WAVEfmt " + bytes(40), None),
        (b"\x89PNG\r\n\x1a\n" + bytes(64), None),
        (b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", None),
        (b"", None),
    ],
)
def test_a_file_is_what_its_headers_say(data: bytes, got: tuple[str, int, int] | None) -> None:
    assert g.parse_gif(data) == got


@pytest.mark.parametrize("whole", [gif(), webp(b"VP8 "), webp(b"VP8X")])
def test_a_file_cut_off_in_its_headers_is_none(whole: bytes) -> None:
    head = len(whole) - (1 if whole[:3] == b"GIF" else 0)  # (up to where its size is known)
    assert g.parse_gif(whole[:head])
    assert [n for n in range(head) if g.parse_gif(whole[:n])] == []


def entry(
    name: str = "cat", n: int = 1, ext: str = "gif", *, id: str | None = None, size: int = 9, by: str = "alice"
) -> Gif:
    fid = "%032x" % n if id is None else id
    return {"name": name, "id": fid, "ext": ext, "w": 4, "h": 3, "size": size, "by": by}


def spoiled(name: str, n: int, /, **kw: Json) -> object:
    """An entry with something else under some of its keys."""
    return {**entry(name, n), **kw}


def test_a_bad_saved_entry_costs_only_itself() -> None:
    good = [entry("cat", 1), entry("__proto__", 2, ext="webp")]
    bad = [
        7,
        entry("CAT", 3),
        entry("same_file", 1),
        entry("x", 4),
        entry("two words", 5),
        entry("a" * 33, 6),
        spoiled("none", 7, name=None),
        spoiled("up", 8, id="../../config"),
        entry("exe", 9, ext="exe"),
        spoiled("list", 10, ext=["gif"]),
        spoiled("flat", 11, h=0),
        spoiled("huge", 12, w=g.GIF_SIDE_MAX + 1),
        spoiled("yes", 13, size=True),
        {"name": "bare"},
    ]
    assert g.clean_gifs(g.ROOM, [good[0], *bad, spoiled("__proto__", 2, ext="webp", junk=1)]) == good
    assert g.clean_gifs(g.ROOM, {"cat": 1}) == [] and g.clean_gifs(g.ROOM, None) == []
    assert len(g.clean_gifs(g.ROOM, [entry("g%d" % n, n) for n in range(80)])) == g.ROOM.most


# ---- over the wire ----


async def _start(
    gifs_dir: str | None = None, history_path: str | None = None, identity_check: Whoami | None = None
) -> tuple[web.AppRunner, str, web.Application]:
    app = create_app(
        default_cfg(),
        scratch_path(),
        "",
        gifs_dir=gifs_dir,
        history_path=history_path,
        identity_check=identity_check,
    )
    runner, base = await serve(app)
    app[keys.HUB].room("room:" + RID).party.meta = {"by": "alice", "created": 1}
    return runner, base, app


async def post(
    s: aiohttp.ClientSession,
    base: str,
    name: str,
    data: bytes | None = None,
    who: dict[str, str] = ALICE,
    rid: str = RID,
) -> tuple[int, Gif | str]:
    r = await s.post(base + "/rooms/%s/gifs" % rid, params={"name": name}, data=data or gif(), headers=who)
    return r.status, (await r.json() if r.status == 200 else await r.text())


async def posted(
    s: aiohttp.ClientSession,
    base: str,
    name: str,
    data: bytes | None = None,
    who: dict[str, str] = ALICE,
    rid: str = RID,
) -> Gif:
    """A GIF the room takes -> its entry."""
    status, got = await post(s, base, name, data, who, rid)
    assert status == 200 and not isinstance(got, str), (status, got)
    return got


async def drop(
    s: aiohttp.ClientSession, base: str, gid: str, who: dict[str, str] = ALICE, rid: str = RID
) -> tuple[int, str]:
    r = await s.delete(base + "/rooms/%s/gifs/%s" % (rid, gid), headers=who)
    return r.status, await r.text()


def test_add_serve_hear_and_remove() -> None:
    folder = scratch_path("gifs")

    async def scenario() -> None:
        runner, base, app = await _start(gifs_dir=folder)
        app[keys.HUB].profiles.set_nick("bob", "Bobby")
        url = chat_ws(base)
        async with websockets.connect(url) as a, websockets.connect(url) as b, aiohttp.ClientSession() as s:
            assert (await join(a, "room:" + RID, "alice"))["gifs"] == []
            await join(b, "room:other1", "bob")
            one = await posted(s, base, "party_cat", who=BOB)
            assert one == {
                **{"name": "party_cat", "id": one["id"], "ext": "gif", "w": 40, "h": 30},
                **{"size": len(gif()), "by": "bob"},
            }
            assert await recv_type(a, GifsOut) == {
                **{"type": "gifs", "gifs": [one], "op": "add", "name": "party_cat"},
                **{"user": "bob", "nick": "Bobby"},
            }
            assert os.listdir(folder) == [one["id"] + ".gif"]
            # an <img> asks with no sign-in; whatever the file is, it can only be a picture
            r = await s.get(base + "/gifs/%s.gif" % one["id"])
            assert r.status == 200 and await r.read() == gif() and r.headers["Content-Type"] == "image/gif"
            assert r.headers["X-Content-Type-Options"] == "nosniff"
            assert "default-src 'none'" in r.headers["Content-Security-Policy"]
            assert "private" in r.headers["Cache-Control"] and "immutable" in r.headers["Cache-Control"]
            for name in (one["id"] + ".webp", one["id"] + ".exe", "x.gif", "..%2f..%2fconfig.json.gif"):
                assert (await s.get(base + "/gifs/" + name)).status == 404
            two = await posted(s, base, "wave", webp())
            r = await s.get(base + "/gifs/%s.webp" % two["id"])
            assert r.headers["Content-Type"] == "image/webp"
            await recv_type(a, GifsOut)
            assert (await drop(s, base, one["id"]))[0] == 204  # (alice's room)
            m = await recv_type(a, GifsOut)
            assert m["gifs"] == [two] and (m["op"], m["name"], m["user"]) == ("remove", "party_cat", "alice")
            assert os.listdir(folder) == [two["id"] + ".webp"]
            assert (await s.get(base + "/gifs/%s.gif" % one["id"])).status == 404
            assert (await drop(s, base, one["id"]))[0] == 404
            # no other room hears of it, and the list is nowhere a stranger can ask
            assert not [f for f in await until_mark(b) if f["type"] == "gifs"]
            assert two["id"] not in await (await s.get(base + "/emotes.json", params={"room": RID})).text()
            async with websockets.connect(url) as c:
                assert (await join(c, "room:" + RID, "carol"))["gifs"] == [two]
        await runner.cleanup()

    asyncio.run(scenario())


def test_what_is_refused_says_why_and_leaves_nothing() -> None:
    folder = scratch_path("gifs")

    async def scenario() -> None:
        runner, base, app = await _start(gifs_dir=folder)
        async with aiohttp.ClientSession() as s:
            await post(s, base, "Cat")
            for name, data, status, says in (
                ("cat", None, 409, "called cat already"),
                ("c", None, 400, "2 to 32"),
                ("two words", None, 400, "2 to 32"),
                ("cat\n", None, 400, "2 to 32"),
                ("", None, 400, "2 to 32"),
                ("page", b"<html><script>1</script></html>", 400, "not a GIF"),
                ("cut", gif()[:20], 400, "not a GIF"),
                ("wide", gif(g.GIF_SIDE_MAX + 1, 8), 400, "2048 px"),
                ("bomb", gif(1, 1, frame=(0, 0, 60000, 60000)), 400, "2048 px"),
                ("heavy", gif(pad=g.GIF_MAX), 413, "over 8 MB"),
            ):
                got = await post(s, base, name, data)
                assert got[0] == status and says in got[1], (name, got)
            assert (await post(s, base, "cat2", rid="nosuch1"))[0] == 404
            assert "room:nosuch1" not in app[keys.HUB].rooms
            assert len(os.listdir(folder)) == 1
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_room_keeps_so_many_and_so_much(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        party = app[keys.HUB].rooms["room:" + RID].party
        async with aiohttp.ClientSession() as s:
            monkeypatch.setattr(g, "ROOM", dataclasses.replace(g.ROOM, bytes_max=2 * len(gif())))
            assert [(await post(s, base, n))[0] for n in ("g1", "g2", "g3")] == [200, 200, 409]
            monkeypatch.undo()
            party.gifs = [entry("g%d" % n, n) for n in range(g.ROOM.most)]
            status, says = await post(s, base, "more")
            assert status == 409 and "50 GIFs already" in says
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_room_that_filled_up_or_went_while_the_file_came_in(monkeypatch: pytest.MonkeyPatch) -> None:
    folder = scratch_path("gifs")

    async def scenario() -> None:
        runner, base, app = await _start(gifs_dir=folder)
        hub = app[keys.HUB]
        keep = hub.gifs.files.add

        async def add(meanwhile: Callable[[], object]) -> int:
            loop = asyncio.get_running_loop()

            def slow(data: bytes, ext: str) -> str:  # (runs off the loop, as the file is written)
                fid = keep(data, ext)
                done = asyncio.run_coroutine_threadsafe(asyncio.to_thread(lambda: None), loop)
                done.result(5)
                loop.call_soon_threadsafe(meanwhile)
                asyncio.run_coroutine_threadsafe(asyncio.sleep(0), loop).result(5)
                return fid

            monkeypatch.setattr(hub.gifs.files, "add", slow)
            with pytest.raises(g.GifRefused) as e:
                await hub.gifs.add(RID, "bob", "late", gif())
            return e.value.status

        party = hub.rooms["room:" + RID].party
        assert await add(lambda: party.gifs.append(entry("LATE"))) == 409
        party.gifs.clear()
        assert await add(lambda: party.meta.update(access="list", allowed=[])) == 403
        party.meta.pop("access")
        assert await add(lambda: hub.parties.delete(RID, "alice")) == 404
        assert os.listdir(folder) == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_only_who_added_it_or_the_creator_removes_it() -> None:
    async def scenario() -> None:
        runner, base, _ = await _start()
        async with aiohttp.ClientSession() as s:
            of_bob = await posted(s, base, "bobs", who=BOB)
            of_alice = await posted(s, base, "alices")
            assert (await drop(s, base, of_bob["id"], CAROL))[0] == 403
            assert (await drop(s, base, of_alice["id"], BOB))[0] == 403
            assert (await drop(s, base, of_bob["id"], BOB))[0] == 204
            assert (await drop(s, base, of_alice["id"]))[0] == 204
        await runner.cleanup()

    asyncio.run(scenario())


def test_an_invite_only_room_takes_only_its_guests() -> None:
    async def scenario() -> None:
        runner, base, app = await _start()
        party = app[keys.HUB].rooms["room:" + RID].party
        party.meta.update(access="list", allowed=["bob"])
        async with aiohttp.ClientSession() as s:
            one = await posted(s, base, "in", who=BOB)
            assert (await post(s, base, "out", who=CAROL))[0] == 403
            assert (await drop(s, base, one["id"], CAROL))[0] == 403
            party.meta["allowed"] = []
            assert (await drop(s, base, one["id"], BOB))[0] == 403  # (his own, but no longer let in)
            assert party.gifs == [one]
        await runner.cleanup()

    asyncio.run(scenario())


def test_adding_needs_a_sign_in_and_is_the_tokens_own() -> None:
    async def scenario() -> None:
        async def identify(token: str) -> str | None:
            return {"a" * 32: "alice", "d" * 32: None}.get(token, "")

        runner, base, app = await _start(identity_check=identify)
        async with aiohttp.ClientSession() as s:
            assert (await post(s, base, "cat"))[0] == 401
            assert (await post(s, base, "cat", who={"X-Jellyfin-Token": "d" * 32}))[0] == 503
            assert (await drop(s, base, "0" * 32))[0] == 401
            one = await posted(s, base, "cat", who={"X-Jellyfin-Token": "a" * 32, "X-Watchparty-User": "bob"})
            assert one["by"] == "alice"
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_gif_is_a_sticker_with_7tv_off_and_only_in_its_room() -> None:
    async def scenario() -> None:
        cfg = default_cfg()
        cfg["sevenTv"]["enabled"] = False
        app = create_app(cfg, scratch_path(), "")
        runner, base = await serve(app)
        async with websockets.connect(chat_ws(base)) as a, websockets.connect(chat_ws(base)) as b:
            await join(a, "room:" + RID, "alice")
            await join(b, "room:other1", "bob")
            # (called from the server itself, as a search's pick will be)
            one = await app[keys.HUB].gifs.add(RID, "alice", "party_cat", gif())
            put = json.dumps({"type": "sticker", "e": "party_cat", "x": 0.5, "y": 0.5, "s": 1})
            await a.send(put)
            assert (await recv_type(a, StickerOut))["e"] == "party_cat"
            await b.send(put)
            assert (await recv_type(b, StickerNoOut))["reason"] == "bad"
            await a.send(put.replace("party_cat", "Party_Cat"))
            assert (await recv_type(a, StickerNoOut))["reason"] == "bad"
            await app[keys.HUB].gifs.remove(RID, "alice", one["id"])
            await a.send(put)
            assert (await recv_type(a, StickerNoOut))["reason"] == "bad"
        await runner.cleanup()

    asyncio.run(scenario())


def test_gifs_outlive_a_restart_and_files_nobody_lists_do_not() -> None:
    folder, path = scratch_path("gifs"), scratch_path("history.json")

    async def scenario() -> None:
        runner, base, app = await _start(gifs_dir=folder, history_path=path)
        async with aiohttp.ClientSession() as s:
            one = await posted(s, base, "cat")
        await runner.cleanup()
        orphan = app[keys.HUB].gifs.files.add(gif(), "gif") + ".gif"
        for name in (one["id"] + ".gif.tmp", "notes.txt"):
            with open(os.path.join(folder, name), "wb") as f:
                f.write(b"x")
        assert orphan in os.listdir(folder)
        app = create_app(default_cfg(), scratch_path(), "", gifs_dir=folder, history_path=path)
        runner, base = await serve(app)
        assert app[keys.HUB].rooms["room:" + RID].party.gifs == [one]
        assert sorted(os.listdir(folder)) == sorted([one["id"] + ".gif", "notes.txt"])
        await runner.cleanup()

    asyncio.run(scenario())


@pytest.mark.parametrize("broken", ["{", "[]", None])
def test_a_history_that_cannot_be_read_costs_no_gif(broken: str | None) -> None:
    folder, path = scratch_path("gifs"), scratch_path("history.json")
    if broken is not None:  # (None: it isn't there at all, as while a backup is being put back)
        with open(path, "w", encoding="utf-8") as f:
            f.write(broken)

    async def scenario() -> None:
        app = create_app(default_cfg(), scratch_path(), "", gifs_dir=folder, history_path=path)
        name = app[keys.HUB].gifs.files.add(gif(), "gif") + ".gif"
        runner, _ = await serve(app)
        assert os.listdir(folder) == [name]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_rooms_files_go_with_it(monkeypatch: pytest.MonkeyPatch) -> None:
    folder, path = scratch_path("gifs"), scratch_path("history.json")

    async def scenario() -> None:
        runner, base, app = await _start(gifs_dir=folder, history_path=path)
        hub = app[keys.HUB]
        async with aiohttp.ClientSession() as s:
            await post(s, base, "cat")
            assert (await s.delete(base + "/rooms/" + RID, headers=ALICE)).status == 204
            assert os.listdir(folder) == []
            # an unnamed room goes once it has been empty for a while
            room = hub.room("room:passing1")
            one = await posted(s, base, "cat", rid="passing1")
            hub.config["roomGraceMin"] = 0
            hub._arm_expire(room.group, room)
            end = time.monotonic() + 5
            while os.listdir(folder) and time.monotonic() < end:
                await asyncio.sleep(0.01)
            assert "room:passing1" not in hub.rooms and os.listdir(folder) == []
            assert one["id"] not in open(path, encoding="utf-8").read()
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_list_that_cannot_be_saved_keeps_its_files() -> None:
    # history.json still names it: after a restart it must be there
    folder, path = scratch_path("gifs"), scratch_path("history.json")

    async def scenario() -> None:
        runner, base, app = await _start(gifs_dir=folder, history_path=path)
        async with aiohttp.ClientSession() as s:
            one = await posted(s, base, "cat")
            app[keys.HUB].flush_history()
            os.mkdir(path + ".tmp")  # the atomic write's temp file can't be made
            assert (await drop(s, base, one["id"]))[0] == 204
            assert os.listdir(folder) == [one["id"] + ".gif"]
            assert one["id"] in open(path, encoding="utf-8").read()
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_folder_that_cannot_be_written_adds_nothing() -> None:
    blocked = scratch_path("gifs")
    with open(blocked, "w", encoding="utf-8") as f:  # a file where the folder should be
        f.write("x")

    async def scenario() -> None:
        runner, base, app = await _start(gifs_dir=blocked)
        async with aiohttp.ClientSession() as s:
            assert await post(s, base, "cat") == (500, "The GIF could not be saved.")
            assert app[keys.HUB].rooms["room:" + RID].party.gifs == []
        await runner.cleanup()

    asyncio.run(scenario())
