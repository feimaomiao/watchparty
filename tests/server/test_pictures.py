"""Account pictures (filestore.FileStore; POST / DELETE /profile/picture, GET /pictures/<id>.jpg).

What is taken, how it is served, who hears of it, and that no file outlives the profile that had it.
"""

from __future__ import annotations

import asyncio
import os
from typing import TYPE_CHECKING

import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, join, recv_type, scratch_path, serve

from watchparty import keys
from watchparty import profiles as p
from watchparty.app import create_app
from watchparty.messages import MsgOut, PresentOut

if TYPE_CHECKING:
    from watchparty.identity import Whoami

ALICE, BOB = {"X-Watchparty-User": "alice"}, {"X-Watchparty-User": "bob"}
GOOD = "g00dtoken0123456789"


def jpeg(w: int = 256, h: int = 256, sof: int = 0xC0, pad: int = 0) -> bytes:
    """The start of a JPEG, as far as the server reads one: an APP0, a frame header, then picture data."""
    app0 = b"\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    frame = b"\xff" + bytes([sof]) + b"\x00\x11\x08" + h.to_bytes(2) + w.to_bytes(2) + b"\x03" + bytes(9)
    return b"\xff\xd8" + app0 + frame + b"\xff\xda\x00\x02" + bytes(pad) + b"\xff\xd9"


async def _start(
    pictures_dir: str | None = None, profiles_path: str | None = None, identity_check: Whoami | None = None
) -> tuple[web.AppRunner, str, web.Application]:
    app = create_app(
        default_cfg(),
        scratch_path(),
        "",
        pictures_dir=pictures_dir,
        profiles_path=profiles_path,
        identity_check=identity_check,
    )
    runner, base = await serve(app)
    return runner, base, app


@pytest.mark.parametrize(
    "data, ok",
    [
        (jpeg(), True),
        (jpeg(sof=0xC2), True),  # progressive
        (jpeg(p.PICTURE_SIDE_MAX, 8), True),
        (jpeg(p.PICTURE_SIDE_MAX + 1, 8), False),  # a small file that unpacks huge
        (jpeg(0, 8), False),
        (jpeg(pad=p.PICTURE_MAX), False),
        (jpeg()[:24], False),  # cut off before its size
        (b"\xff\xd8\xff" + b"\xff" * 64, False),
        (b"\xff\xd8\xff\xda\x00\x02", False),
        (b"\x89PNG\r\n\x1a\n" + bytes(64), False),
        (b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", False),
        (b"", False),
    ],
)
def test_only_a_small_jpeg_is_a_picture(data: bytes, ok: bool) -> None:
    assert p.picture_ok(data) is ok


def test_upload_serve_replace_remove() -> None:
    folder, path = scratch_path("pictures"), scratch_path("profiles.json")

    async def scenario() -> None:
        runner, base, _ = await _start(pictures_dir=folder, profiles_path=path)
        async with aiohttp.ClientSession() as s:
            r = await s.post(base + "/profile/picture", data=jpeg(), headers=ALICE)
            first = (await r.json())["pic"]
            assert r.status == 200 and os.listdir(folder) == [first + ".jpg"]
            assert (await (await s.get(base + "/profile", headers=ALICE)).json())["pic"] == first
            assert (await (await s.get(base + "/profile", headers=BOB)).json())["pic"] == ""
            # an <img> asks with no sign-in; whatever the file is, it can only be a picture
            r = await s.get(base + "/pictures/" + first + ".jpg")
            assert r.status == 200 and await r.read() == jpeg()
            assert r.headers["Content-Type"] == "image/jpeg" and r.headers["X-Content-Type-Options"] == "nosniff"
            assert "default-src 'none'" in r.headers["Content-Security-Policy"]
            assert "immutable" in r.headers["Cache-Control"] and "private" in r.headers["Cache-Control"]
            # saved already: a crash now loses nothing
            assert p.ProfileStore(path, folder).load().get("alice")["pic"] == first
            # another takes its place, under another address
            r = await s.post(base + "/profile/picture", data=jpeg(200, 200), headers=ALICE)
            second = (await r.json())["pic"]
            assert second != first and os.listdir(folder) == [second + ".jpg"]
            assert (await s.get(base + "/pictures/" + first + ".jpg")).status == 404
            # a name or color change keeps it
            r = await s.post(base + "/profile", json={"nick": "Ally"}, headers=ALICE)
            assert (await r.json())["pic"] == second
            r = await s.delete(base + "/profile/picture", headers=ALICE)
            assert await r.json() == {"user": "alice", "nick": "Ally", "color": "", "pic": ""}
            assert os.listdir(folder) == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_what_is_no_picture_is_refused_and_the_old_one_stays() -> None:
    async def scenario() -> None:
        runner, base, _ = await _start()
        async with aiohttp.ClientSession() as s:
            had = (await (await s.post(base + "/profile/picture", data=jpeg(), headers=ALICE)).json())["pic"]
            for body, status in (
                (b"", 400),
                (b"<html><script>1</script></html>", 400),
                (jpeg(5000, 5000), 400),
                (jpeg(pad=p.PICTURE_MAX), 413),
            ):
                r = await s.post(base + "/profile/picture", data=body, headers={**ALICE, "Content-Type": "image/jpeg"})
                assert r.status == status
            assert (await (await s.get(base + "/profile", headers=ALICE)).json())["pic"] == had
            for name in ("x.jpg", had + ".png", had.upper() + "Z.jpg", "..%2f..%2fconfig.json.jpg"):
                assert (await s.get(base + "/pictures/" + name)).status == 404
        await runner.cleanup()

    asyncio.run(scenario())


def test_it_needs_a_sign_in_and_is_the_tokens_own() -> None:
    async def scenario() -> None:
        async def identify(token: str) -> str:
            return "alice" if token == GOOD else ""

        runner, base, app = await _start(identity_check=identify)
        async with aiohttp.ClientSession() as s:
            for method in (s.post, s.delete):
                assert (await method(base + "/profile/picture", data=jpeg(), headers=ALICE)).status == 401
            hdr = {"X-Jellyfin-Token": GOOD, "X-Watchparty-User": "bob"}
            r = await s.post(base + "/profile/picture", data=jpeg(), headers=hdr)
            assert (await r.json())["user"] == "alice"
            assert app[keys.HUB].profiles.get("bob")["pic"] == ""
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_room_hears_it_and_a_joiner_gets_everyones() -> None:
    async def scenario() -> None:
        runner, base, _ = await _start()
        url = chat_ws(base)
        async with websockets.connect(url) as a, websockets.connect(url) as b, aiohttp.ClientSession() as s:
            j = await join(a, "room:group1", "alice")
            assert j["who"] == [{"user": "alice", "name": "alice", "pic": ""}] and j["pics"] == {}
            await join(b, "room:group1", "bob")
            await recv_type(a, PresentOut)
            pic = (await (await s.post(base + "/profile/picture", data=jpeg(), headers=ALICE)).json())["pic"]
            m = await recv_type(b, PresentOut)
            while not m["who"][0]["pic"]:
                m = await recv_type(b, PresentOut)
            # (the names as before, for a tab from before pictures)
            assert m["users"] == ["alice", "bob"]
            assert m["who"] == [
                {"user": "alice", "name": "alice", "pic": pic},
                {"user": "bob", "name": "bob", "pic": ""},
            ]
            card = (await (await s.get(base + "/rooms.json", headers=BOB)).json())["rooms"][0]
            assert card["people"] == ["alice", "bob"] and card["who"] == m["who"]
            # one who wrote in the chat and left is still drawn with theirs
            await a.send('{"type": "msg", "text": "hi"}')
            await recv_type(b, MsgOut)
            await a.close()
            await recv_type(b, PresentOut)
            async with websockets.connect(url) as c:
                j = await join(c, "room:group1", "carol")
                assert [w["user"] for w in j["who"]] == ["bob", "carol"] and j["pics"] == {"alice": pic}
                assert "pic" not in j["history"][0]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_folder_that_cannot_be_written_keeps_the_old_profile() -> None:
    blocked = scratch_path("pictures")
    with open(blocked, "w", encoding="utf-8") as f:  # a file where the folder should be
        f.write("x")

    async def scenario() -> None:
        runner, base, app = await _start(pictures_dir=blocked)
        async with aiohttp.ClientSession() as s:
            assert (await s.post(base + "/profile/picture", data=jpeg(), headers=ALICE)).status == 500
            assert app[keys.HUB].profiles.get("alice")["pic"] == ""
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_profile_that_cannot_be_saved_keeps_both_pictures() -> None:
    # the old one is what profiles.json still names: after a restart it must be there
    folder, path = scratch_path("pictures"), scratch_path("profiles.json")

    async def scenario() -> None:
        runner, base, _ = await _start(pictures_dir=folder, profiles_path=path)
        async with aiohttp.ClientSession() as s:
            old = (await (await s.post(base + "/profile/picture", data=jpeg(), headers=ALICE)).json())["pic"]
            os.mkdir(path + ".tmp")  # the atomic write's temp file can't be made
            new = (await (await s.post(base + "/profile/picture", data=jpeg(), headers=ALICE)).json())["pic"]
            assert sorted(os.listdir(folder)) == sorted([old + ".jpg", new + ".jpg"])
            assert p.ProfileStore(path).load().get("alice")["pic"] == old
        await runner.cleanup()

    asyncio.run(scenario())


def test_files_no_profile_has_are_swept_at_start() -> None:
    folder, path = scratch_path("pictures"), scratch_path("profiles.json")
    s = p.ProfileStore(path, folder).load()
    s.set_picture("alice", jpeg())
    s.save()
    kept = s.get("alice")["pic"] + ".jpg"
    orphan = s.pictures.add(jpeg()) + ".jpg"
    for name in (kept + ".tmp", "notes.txt"):
        with open(os.path.join(folder, name), "wb") as f:
            f.write(b"x")
    assert orphan in os.listdir(folder)
    p.ProfileStore(path, folder).load()
    assert sorted(os.listdir(folder)) == sorted([kept, "notes.txt"])  # (only what this store named)
    # a profiles.json that can't be read is set aside, to be mended by hand: its pictures are not touched
    with open(path, "w", encoding="utf-8") as f:
        f.write("{")
    assert p.ProfileStore(path, folder).load().recovered
    assert kept in os.listdir(folder)


def test_an_evicted_profile_takes_its_picture_along(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(p, "LIMIT", 2)
    folder = scratch_path("pictures")
    s = p.ProfileStore(None, folder)
    s.set_picture("old", jpeg())
    s.profiles["old"]["seen"] = 1
    s.touch("b")
    s.touch("c")
    assert "old" not in s.profiles and os.listdir(folder) == []


def test_a_bad_id_on_disk_costs_the_picture_only() -> None:
    assert p._clean({"seen": 1, "nick": "Al", "pic": "../../etc/passwd"}) == {"seen": 1, "nick": "Al"}
