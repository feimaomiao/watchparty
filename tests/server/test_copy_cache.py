from __future__ import annotations

# The copy cache: one conversion fetched from Jellyfin once, downloaded by every viewer who asks
# for the same one (watchparty/media/copies.py "the copy cache", web/local-copy.js bookSlot).
import asyncio
import io
import json
import os
import tempfile
import time
from typing import TYPE_CHECKING, Literal, NamedTuple, TypedDict

import aiohttp
import pytest
from aiohttp import web
from helpers import default_cfg, scratch_path, serve

from watchparty import identity, keys
from watchparty.app import create_app
from watchparty.media import copies, fmp4

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from watchparty.media.copies import CopyCache, CopyEntry, CopyMeta, Download, Lease, SlotView

ITEM = "85bf5a793047af6ad04258be4ff9ffb2"
OTHER = "38e9bc40b37a1fc0fd03cb49220692e3"
DL: Download = {"device": "dev-alice-wpcopy", "session": "wpcopy1"}


def guid(item: str) -> str:
    return "%s-%s-%s-%s-%s" % (item[:8], item[8:12], item[12:16], item[16:20], item[20:])


# the shape Jellyfin 10.11 gives (production and the throwaway): a dashed GUID, "?&" first
def src(device: str = "dev-alice-wpcopy", session: str = "wpcopy1", item: str = ITEM, bitrate: str = "5000000") -> str:
    return (
        "/videos/%s/stream.mp4?&DeviceId=%s&MediaSourceId=%s&VideoCodec=h264&AudioCodec=aac&AudioStreamIndex=1"
        "&VideoBitrate=%s&PlaySessionId=%s&api_key=secrettoken&Tag=abc" % (guid(item), device, item, bitrate, session)
    )


def src_key(url: str, item: str | None = None) -> str:
    """The cache key of a conversion URL that is taken."""
    got = copies.copy_src(url, item)
    assert got is not None, url
    return got[1]


def test_copy_src_key_ignores_the_viewer_ids_and_keeps_what_the_copy_is() -> None:
    a = copies.copy_src(src(), ITEM)
    b = copies.copy_src(src(device="dev-bob-wpcopy", session="wpcopy9"), ITEM)
    assert a and b and a[1] == b[1]
    assert src_key(src(bitrate="8000000"), ITEM) != a[1]
    assert "api_key" not in a[0] and "DeviceId=dev-alice-wpcopy" in a[0]  # the token goes as a header
    assert copies.copy_src(src(), OTHER) is None  # another item's URL
    assert copies.copy_src("/Items/%s/Download" % ITEM, ITEM) is None
    assert copies.copy_src("http://evil/videos/%s/stream.mp4" % ITEM, ITEM) is None
    assert src_key(src(), None) == a[1]  # (any item's: the cache's own key)
    plain = src().replace(guid(ITEM), ITEM)  # a GUID without dashes is the same item
    assert src_key(plain, ITEM) == a[1]
    assert copies.copy_src(None) is None and copies.copy_src(12) is None


class FakeJellyfin:
    """/videos/{id}/stream.mp4: BODY in chunks; `gate` holds it after the first chunk; fail cuts it."""

    def __init__(self, body: bytes, chunk: int = 1 << 16) -> None:
        self.body, self.chunk, self.hits = body, chunk, 0
        self.tokens: list[str | None] = []
        self.gate = asyncio.Event()
        self.gate.set()
        self.fail = False

    async def stream(self, request: web.Request) -> web.StreamResponse:
        self.hits += 1
        self.tokens.append(request.headers.get("Authorization"))
        assert "api_key" not in request.query
        resp = web.StreamResponse(headers={"Content-Type": "video/mp4"})
        await resp.prepare(request)
        for i in range(0, len(self.body), self.chunk):
            await resp.write(self.body[i : i + self.chunk])
            if i == 0:
                await self.gate.wait()
            if self.fail and i > len(self.body) // 2:
                assert request.transport is not None
                request.transport.abort()
                return resp
        await resp.write_eof()
        return resp

    def app(self) -> web.Application:
        a = web.Application()
        a.add_routes([web.get("/videos/{id}/stream.mp4", self.stream)])
        return a


class SlotReply(TypedDict, total=False):
    """What /copies/slot answers: which keys are there depends on the op and how it went."""

    ok: bool
    error: str
    busy: SlotView
    lease: str
    ttl: float
    file: str
    ver: str
    source: Literal["jellyfin", "shared", "cache"]
    size: int | None


class Setup(NamedTuple):
    """A fake Jellyfin and the server in front of it. cleaned: the encodings stopped; seen: who asked for what."""

    jf: FakeJellyfin
    jrunner: web.AppRunner
    app: web.Application
    runner: web.AppRunner
    base: str
    cleaned: list[tuple[str, str, str]]
    seen: list[tuple[str, str]]
    cdir: str


def _cache(app: web.Application) -> CopyCache:
    cache = app[keys.COPY_CACHE]
    assert cache is not None
    return cache


def _lease(app: web.Application) -> Lease:
    """The booking that has the slot now."""
    lease = app[keys.COPY_SLOT].lease
    assert lease is not None
    return lease


async def _setup(
    monkeypatch: pytest.MonkeyPatch, body: bytes, cap: int = 10**9, access: Callable[[str, str], bool] | None = None
) -> Setup:
    jf = FakeJellyfin(body)
    jrunner, jbase = await serve(jf.app())
    monkeypatch.setattr(identity, "JELLYFIN_URL", jbase)
    monkeypatch.setattr(copies, "COPY_CACHE_RESERVE", 0)
    cleaned: list[tuple[str, str, str]] = []

    async def cleanup(token: str, device: str, session: str) -> int:
        cleaned.append((token, device, session))
        return 204

    async def whoami(token: str) -> str:
        return {"tokenAlice-1234": "alice", "tokenBob-12345": "bob", "tokenCara-1234": "cara"}.get(token, "")

    seen: list[tuple[str, str]] = []

    async def can_see(token: str, item: str) -> bool:
        seen.append((token, item))
        return access(token, item) if access else True

    cdir = tempfile.mkdtemp(dir=os.path.dirname(scratch_path()))
    app = create_app(
        default_cfg(),
        scratch_path(),
        "",
        identity_check=whoami,
        copy_cleanup=cleanup,
        copy_cache_dir=cdir,
        copy_cache_bytes=cap,
        copy_access=can_see,
    )
    runner, base = await serve(app)
    return Setup(jf, jrunner, app, runner, base, cleaned, seen, cdir)


async def _post(s: aiohttp.ClientSession, base: str, body: Mapping[str, object]) -> tuple[int, SlotReply]:
    r = await s.post(base + "/copies/slot", data=json.dumps(body), headers={"Content-Type": "text/plain;charset=UTF-8"})
    return r.status, await r.json()


def _take(tok: str, **kw: object) -> dict[str, object]:
    b: dict[str, object] = {
        "op": "take",
        "token": tok,
        "item": ITEM,
        "name": "Dune",
        "size": 300000,
        "dl": DL,
        "src": src(),
    }
    b.update(kw)
    return b


async def _read(s: aiohttp.ClientSession, base: str, ticket: str) -> bytes:
    r = await s.get(base + "/copies/file?t=" + ticket)
    assert r.status == 200 and r.headers.get("Cache-Control") == "no-store"
    return await r.read()


async def _until(cond: Callable[[], object], timeout: int = 5) -> None:
    for _ in range(int(timeout / 0.02)):
        if cond():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("timed out")


def test_one_fetch_from_jellyfin_serves_everyone(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        body = os.urandom(300000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.gate.clear()  # Jellyfin is slow: the fetch is under way
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            assert st == 200 and a["lease"] and a["file"] and a["source"] == "jellyfin"
            assert jf.tokens == [] or jf.tokens == ['MediaBrowser Token="tokenAlice-1234"']
            # Bob asks for the same conversion while it's fetched: he reads along, no slot, no 2nd encode
            st, b = await _post(
                s,
                base,
                _take(
                    "tokenBob-12345",
                    dl={"device": "dev-bob-wpcopy", "session": "wpcopy2"},
                    src=src(device="dev-bob-wpcopy", session="wpcopy2"),
                ),
            )
            assert st == 200 and b["source"] == "shared" and "lease" not in b and seen == [("tokenBob-12345", ITEM)]
            ra = asyncio.ensure_future(_read(s, base, a["file"]))
            rb = asyncio.ensure_future(_read(s, base, b["file"]))
            await asyncio.sleep(0.2)
            assert not ra.done() and not rb.done()
            jf.gate.set()
            assert await ra == body and await rb == body
            assert jf.hits == 1 and jf.tokens == ['MediaBrowser Token="tokenAlice-1234"']
            # all here: Jellyfin's encoding stopped, the slot free for the next one, Alice's booking alive
            await _until(lambda: cleaned)
            assert cleaned == [("tokenAlice-1234", DL["device"], DL["session"])]
            assert app[keys.COPY_SLOT].view(time.monotonic())["busy"] is False
            st, j = await _post(s, base, {"op": "renew", "lease": a["lease"]})
            assert st == 200 and j["ok"]
            st, j = await _post(s, base, {"op": "free", "lease": a["lease"], "outcome": "done"})
            assert j["ok"]
            await asyncio.sleep(0.05)
            assert len(cleaned) == 1  # (stopped once, when it was all here: not again at the free)
            # later: Cara gets it straight from the cache, its size known
            st, c = await _post(s, base, _take("tokenCara-1234", src=src(device="dev-cara-wpcopy", session="x")))
            assert c["source"] == "cache" and c["size"] == len(body) and "lease" not in c
            r = await s.get(base + "/copies/file?t=" + c["file"])
            assert r.headers.get("Content-Length") == str(len(body)) and await r.read() == body
            assert jf.hits == 1
            assert src_key(src()) in _cache(app).entries
            assert sorted(os.listdir(cdir)) == sorted([src_key(src()) + ".mp4", src_key(src()) + ".json"])
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_access_is_asked_with_the_viewers_own_token(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        body = os.urandom(70000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(
            monkeypatch, body, access=lambda tok, item: tok != "tokenBob-12345"
        )
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            assert await _read(s, base, a["file"]) == body
            st, b = await _post(s, base, _take("tokenBob-12345"))
            assert st == 403 and b["error"] == "auth"
            r = await s.get(base + "/copies/file?t=not-a-real-ticket-xx")
            assert r.status == 403
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_a_failed_fetch_cuts_the_readers_off_and_leaves_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        body = os.urandom(600000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.fail = True
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            r = await s.get(base + "/copies/file?t=" + a["file"])
            try:
                got = await r.read()
                assert len(got) < len(body), "a cut-off fetch must never look whole"
            except aiohttp.ClientPayloadError:
                pass
            # (the .part goes in a thread after the entry: the books first, then the disk)
            await _until(lambda: not _cache(app).entries and not os.listdir(cdir))
            assert cleaned == []  # (the tab frees its booking: that stops the encoding)
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_stopping_the_booking_stops_the_fetch(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        body = os.urandom(300000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.gate.clear()
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            await _until(lambda: jf.hits == 1)
            st, j = await _post(s, base, {"op": "free", "lease": a["lease"], "outcome": "stopped"})
            assert j["ok"]
            # (the .part goes in a thread after the entry: the books first, then the disk)
            await _until(lambda: not _cache(app).entries and not os.listdir(cdir))
            jf.gate.set()
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_a_reload_takes_its_own_fetch_over(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        body = os.urandom(300000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.gate.clear()
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            await _until(lambda: jf.hits == 1)
            st, a2 = await _post(s, base, _take("tokenAlice-1234", src=src(session="wpcopy7")))
            assert st == 200 and a2["source"] == "shared" and a2["lease"] and a2["lease"] != a["lease"]
            jf.gate.set()
            assert await _read(s, base, a2["file"]) == body
            assert jf.hits == 1  # the fetch went on: not started over
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_cap_evicts_the_least_recently_read_and_no_room_means_direct(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        body = os.urandom(100000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body, cap=250000)
        async with aiohttp.ClientSession() as s:
            for br in ("1", "2", "3"):
                st, a = await _post(s, base, _take("tokenAlice-1234", size=100000, src=src(bitrate=br)))
                assert a["source"] == "jellyfin"
                assert await _read(s, base, a["file"]) == body
                await _post(s, base, {"op": "free", "lease": a["lease"], "outcome": "done"})
                await asyncio.sleep(0.02)
            held = set(_cache(app).entries)
            assert src_key(src(bitrate="1")) not in held and len(held) == 2
            # bigger than the whole cache: the tab fetches it from Jellyfin itself, as before
            st, a = await _post(s, base, _take("tokenAlice-1234", size=10**7, src=src(bitrate="9")))
            assert st == 200 and a["lease"] and "file" not in a
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_off_without_a_cache_and_partial_files_go_at_start(monkeypatch: pytest.MonkeyPatch) -> None:
    async def stop(token: str, device: str, session: str) -> None:
        return None

    async def scenario() -> None:
        app = create_app(default_cfg(), scratch_path(), "", identity_check=None, copy_cleanup=stop)
        assert app[keys.COPY_CACHE] is None
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234", user="alice"))
            assert st == 200 and a["lease"] and "file" not in a
        await runner.cleanup()
        d = tempfile.mkdtemp(dir=os.path.dirname(scratch_path()))
        open(os.path.join(d, "k1.mp4.part"), "wb").write(b"x")
        open(os.path.join(d, "k2.mp4"), "wb").write(b"abc")
        open(os.path.join(d, "k3.json"), "w", encoding="utf-8").write("{}")
        c = copies.CopyCache(d, 10**9).load()
        assert sorted(os.listdir(d)) == ["k2.mp4"] and c.entries["k2"].size == 3

    asyncio.run(scenario())


def test_an_unusable_cache_dir_leaves_the_cache_off() -> None:
    f = scratch_path("not-a-dir")
    open(f, "w", encoding="utf-8").write("x")  # a file where the folder should be
    app = create_app(
        default_cfg(), scratch_path(), "", copy_cache_dir=os.path.join(f, "copies"), copy_cache_bytes=10**9
    )
    assert app[keys.COPY_CACHE] is None


# ---- resuming: the rest of a download that stopped part-way (web/local-copy.js transfer) ----
def test_a_stopped_download_resumes_from_the_same_file_only(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def scenario() -> None:
        body = os.urandom(300000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.gate.clear()
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            ver = a["ver"]
            assert st == 200 and a["source"] == "jellyfin" and ver
            # mid-fetch: the rest from byte 1000 on -- waits for the fetch, 206, no length yet
            r = await s.get(base + "/copies/file?t=%s&from=1000&ver=%s" % (a["file"], ver))
            assert r.status == 206 and r.headers.get("Cache-Control") == "no-store"
            # ...and a tab that left meanwhile: logged with where it stood (the access log says 0)
            gone = await s.get(base + "/copies/file?t=%s&from=2000&ver=%s" % (a["file"], ver))
            gone.close()
            with caplog.at_level("INFO", logger="watchparty"):
                jf.gate.set()
                assert await r.read() == body[1000:]
                await _until(lambda: any("cut off" in x.getMessage() for x in caplog.records))
            msg = [x.getMessage() for x in caplog.records if "cut off" in x.getMessage()][0]
            assert "copy file to alice cut off at" in msg and "(from" in msg and msg.endswith(": gone"), msg
            await _post(s, base, {"op": "free", "lease": a["lease"], "outcome": "done"})
            # from the cache: 206 with its length and range; the ver is the same in every answer
            st, c = await _post(s, base, _take("tokenCara-1234", src=src(device="dev-cara-wpcopy", session="x")))
            assert c["source"] == "cache" and c["ver"] == ver
            r = await s.get(base + "/copies/file?t=%s&from=250000&ver=%s" % (c["file"], ver))
            assert r.status == 206 and r.headers["Content-Length"] == "50000"
            assert r.headers["Content-Range"] == "bytes 250000-299999/300000" and await r.read() == body[250000:]
            # another ver (the cache fetched it again meanwhile): the whole file, 200 -- the tab starts over
            r = await s.get(base + "/copies/file?t=%s&from=250000&ver=other1" % c["file"])
            assert r.status == 200 and await r.read() == body
            # nothing past the end; junk is refused
            r = await s.get(base + "/copies/file?t=%s&from=400000&ver=%s" % (c["file"], ver))
            assert r.status == 416 and r.headers["Content-Range"] == "bytes */300000"
            for bad in ("-5", "x", ""):
                assert (await s.get(base + "/copies/file?t=%s&from=%s&ver=%s" % (c["file"], bad, ver))).status == 400
        await runner.cleanup()
        await jrunner.cleanup()
        # the ver is the file's for good: the same after a restart
        assert copies.CopyCache(cdir, 10**9).load().entries[src_key(src())].ver == ver

    asyncio.run(scenario())


FRAG = os.path.join(os.path.dirname(__file__), "..", "fixtures", "frag.mp4")


def test_a_movie_fetched_in_pieces_has_an_index_and_ranged_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    # web/local-copy-roll.js: where each moment is (/copies/index), then one part at a time (&to=)
    async def scenario() -> None:
        with open(FRAG, "rb") as f:
            body = f.read()
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.chunk = 4096
        jf.gate.clear()
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234", size=len(body)))
            ver = a["ver"]
            # mid-fetch: only what's here so far, not done
            r = await s.get(base + "/copies/index?t=" + a["file"])
            j = await r.json()
            assert r.status == 200 and r.headers["Cache-Control"] == "no-store"
            assert j["ok"] and j["done"] is False and j["ver"] == ver and j["n"] == 0
            # a part that isn't fetched yet waits for it
            r = await s.get(base + "/copies/file?t=%s&from=1355&to=20695&ver=%s" % (a["file"], ver))
            assert r.status == 206 and r.headers["Content-Length"] == str(20695 - 1355)
            assert r.headers["Content-Range"] == "bytes 1355-20694/*"
            got = asyncio.ensure_future(r.read())
            await asyncio.sleep(0.1)
            assert not got.done()
            jf.gate.set()
            assert await got == body[1355:20695]
            await _until(lambda: not _cache(app).entries[src_key(src())].fill)
            r = await s.get(base + "/copies/index?t=%s&from=6" % a["file"])
            j = await r.json()
            assert j["done"] is True and j["n"] == 8 and j["init"] == 1355 and j["size"] == len(body)
            assert j["whole"] is True and j["secs"] == 8.0 and j["ver"] == ver  # (a hidden tab's copy check)
            assert [f[2] for f in j["frags"]] == [6.0, 7.0] and j["from"] == 6
            # from the cache: exact length, clamped to the file; past the end 416; junk refused
            r = await s.get(base + "/copies/file?t=%s&from=80000&to=99999999&ver=%s" % (a["file"], ver))
            assert r.status == 206 and r.headers["Content-Range"] == "bytes 80000-%d/%d" % (len(body) - 1, len(body))
            assert await r.read() == body[80000:]
            assert (
                await s.get(
                    base + "/copies/file?t=%s&from=%d&to=%d&ver=%s" % (a["file"], len(body), len(body) + 9, ver)
                )
            ).status == 416
            assert (await s.get(base + "/copies/file?t=%s&from=10&to=10&ver=%s" % (a["file"], ver))).status == 400
            assert (await s.get(base + "/copies/file?t=%s&from=10&to=20&ver=nope" % a["file"])).status == 409
            assert (await s.get(base + "/copies/index?t=nope-nope-nope-nope")).status == 403
            assert (await s.get(base + "/copies/index?t=%s&from=x" % a["file"])).status == 400
        await runner.cleanup()
        await jrunner.cleanup()
        # after a restart the index is read from the file on disk at the first ask
        cache = copies.CopyCache(cdir, 10**9).load()
        ent = cache.entries[src_key(src())]
        assert ent.index is None

    asyncio.run(scenario())


def test_a_movie_read_in_pieces_lately_is_not_evicted(monkeypatch: pytest.MonkeyPatch) -> None:
    cdir = tempfile.mkdtemp(dir=os.path.dirname(scratch_path()))
    for k in ("a" * 32, "b" * 32):
        with open(os.path.join(cdir, k + ".mp4"), "wb") as f:
            f.write(b"x" * 1000)
    cache = copies.CopyCache(cdir, 10**9).load()
    old, new = cache.entries["a" * 32], cache.entries["b" * 32]
    old.used, new.used = 1.0, 2.0
    old.rolled = __import__("time").time()  # someone's movie: read in pieces just now
    cache.cap = 1500
    cache.evict(0)
    assert "a" * 32 in cache.entries and "b" * 32 not in cache.entries


# ---- a conversion that ended short is never stored ----


def _frag_body() -> bytes:
    with open(FRAG, "rb") as f:
        return f.read()


async def _fetch_all(s: aiohttp.ClientSession, base: str, a: SlotReply) -> bytes | None:
    """A viewer reading the fetch to its end: what it got, or None when it was cut off."""
    r = await s.get(base + "/copies/file?t=" + a["file"])
    try:
        return await r.read()
    except aiohttp.ClientPayloadError:
        return None


def _fill(
    monkeypatch: pytest.MonkeyPatch, body: bytes, **take: object
) -> tuple[dict[str, CopyEntry], list[str], bytes | None]:
    """Jellyfin sends `body` and ends cleanly -> (the cache's entries, the files left, what a reader got)."""

    async def scenario() -> tuple[dict[str, CopyEntry], list[str], bytes | None]:
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234", size=len(body), **take))
            assert st == 200 and a["source"] == "jellyfin"
            got = await _fetch_all(s, base, a)
            cache = _cache(app)
            await _until(
                lambda: all(e.fill is None for e in cache.entries.values())
                and not any(n.endswith(".part") for n in os.listdir(cdir))
            )
            out = (dict(cache.entries), sorted(os.listdir(cdir)), got)
        await runner.cleanup()
        await jrunner.cleanup()
        return out

    return asyncio.run(scenario())


def test_a_clean_short_end_with_no_mfra_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # every fragment that came is whole: only the missing mfra says the conversion stopped early
    body = _frag_body()
    ends = [f[0] + f[1] for f in fmp4.scan_file(FRAG).complete()]
    for cut in (ends[3], ends[-1], ends[3] + 100):  # at fragments' ends, and inside one
        entries, left, got = _fill(monkeypatch, body[:cut])
        assert entries == {} and left == [], "a truncated conversion must leave nothing"
        assert got is None or len(got) <= cut


def test_a_viewer_reading_a_fill_that_is_refused_is_cut_off(monkeypatch: pytest.MonkeyPatch) -> None:
    # a tab downloading while the fetch runs takes a clean end for the whole file: it must never get one
    async def read_along(body: bytes, **take: object) -> bytes | None:
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.chunk = 4096
        jf.gate.clear()  # held after its first chunk
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234", size=len(body), **take))
            r = await s.get(base + "/copies/file?t=" + a["file"])
            assert r.status == 200  # attached, reading as it comes
            jf.gate.set()
            try:
                got = await r.read()
            except aiohttp.ClientPayloadError:
                got = None
            await _until(lambda: not _cache(app).entries)
        await runner.cleanup()
        await jrunner.cleanup()
        return got

    async def scenario() -> None:
        whole = _frag_body()
        assert await read_along(whole[: fmp4.scan_file(FRAG).end]) is None, "no mfra"
        assert await read_along(whole, runTicks=20 * 10**7) is None, "short of the runtime"

    asyncio.run(scenario())


def test_a_refused_fill_ends_as_a_failed_fetch_does(monkeypatch: pytest.MonkeyPatch) -> None:
    # the same exit as a fetch that failed: no slot retired, Jellyfin's encoding left to the booking
    async def scenario() -> None:
        body = _frag_body()[: fmp4.scan_file(FRAG).end]
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234", size=len(body)))
            await _fetch_all(s, base, a)
            await _until(lambda: not _cache(app).entries)
            assert cleaned == []
            r = await s.get(base + "/copies/index?t=" + a["file"])
            assert r.status == 404
            # the booking stands (the tab frees it)
            assert app[keys.COPY_SLOT].lease is not None and not app[keys.COPY_SLOT].retired
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_a_refused_conversion_is_not_fetched_again_for_a_while(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # a wrong runtime fails every time: the tab fetches this one itself until the hold ends
    caplog.set_level("INFO", logger="watchparty")

    async def scenario() -> None:
        body = _frag_body()[: fmp4.scan_file(FRAG).end]
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234", size=len(body)))
            await _fetch_all(s, base, a)
            await _until(lambda: not _cache(app).entries)
            st, b = await _post(s, base, _take("tokenAlice-1234", size=len(body)))
            assert st == 200 and b["ok"] and "file" not in b
            assert jf.hits == 1
            # (the log says why: not "no room", which sent a look at the disk on 2026-11-25)
            said = [
                r.getMessage() for r in caplog.records if "the tab fetches it from Jellyfin itself" in r.getMessage()
            ]
            assert said and "came back short" in said[-1] and "no room" not in said[-1]
            # (a cut-off is a shorter hold than a wrong runtime: it may just be one bad night for ffmpeg)
            left = max(_cache(app).refused.values()) - time.monotonic()
            assert left <= copies.COPY_CUT_HOLD_S < copies.COPY_REFUSED_HOLD_S
            _cache(app).refused = {k: 0 for k in _cache(app).refused}
            st, c = await _post(s, base, _take("tokenAlice-1234", size=len(body)))
            assert c["source"] == "jellyfin"
            await _until(lambda: jf.hits == 2)
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_a_conversion_short_of_the_runtime_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # ffmpeg stopped cleanly still writes its mfra: the fixture is 8 s and whole, the item's runtime 20 s
    entries, left, got = _fill(monkeypatch, _frag_body(), runTicks=20 * 10**7)
    assert entries == {} and left == []


def test_a_whole_conversion_is_stored(monkeypatch: pytest.MonkeyPatch) -> None:
    body = _frag_body()
    for take in ({}, {"runTicks": 8 * 10**7}, {"runTicks": 12 * 10**7}, {"runTicks": 0}, {"runTicks": "junk"}):
        entries, left, got = _fill(monkeypatch, body, **take)  # (12 s: within the 5 s tolerance; junk: unknown)
        assert len(entries) == 1 and got == body, take
        assert len(left) == 2 and not any(x.endswith(".part") for x in left), take


def test_the_tolerance_is_a_share_of_a_long_item() -> None:
    class Ix(fmp4.FragIndex):
        def __init__(self, secs: int) -> None:
            super().__init__()
            self.init_end, self.secs = 100, secs

        def whole(self) -> bool:
            return True

        def end_s(self) -> float:
            return self.secs

    # two hours: 1% is 72 s, past the 5 s floor
    assert copies.fill_short(Ix(7200 - 71), 7200) is None
    assert copies.fill_short(Ix(7200 - 73), 7200)
    assert copies.fill_short(Ix(300 - 5), 300) is None
    assert copies.fill_short(Ix(300 - 6), 300)
    assert copies.fill_short(Ix(10), None) is None  # no runtime: only the mfra counts
    assert copies.fill_short(Ix(10), 0) is None


def test_what_is_not_a_fragmented_mp4_is_stored_as_before(monkeypatch: pytest.MonkeyPatch) -> None:
    # no moov came by (bytes that aren't an mp4), or the index gave up (bad): no box to look for
    entries, left, got = _fill(monkeypatch, os.urandom(300000), runTicks=7200 * 10**7)
    assert len(entries) == 1 and len(left) == 2
    entries, left, got = _fill(monkeypatch, _frag_body()[1355:], runTicks=7200 * 10**7)  # (a moof first: bad)
    assert len(entries) == 1 and len(left) == 2


def test_a_copy_cached_before_the_check_stays(monkeypatch: pytest.MonkeyPatch) -> None:
    # only a fill is refused: a short file already on disk still loads, indexes and reads
    async def scenario() -> None:
        body = _frag_body()[: fmp4.scan_file(FRAG).end]
        cdir = tempfile.mkdtemp(dir=os.path.dirname(scratch_path()))
        key = src_key(src(), ITEM)
        with open(os.path.join(cdir, key + ".mp4"), "wb") as f:
            f.write(body)
        with open(os.path.join(cdir, key + ".json"), "w", encoding="utf-8") as f:
            json.dump({"item": ITEM, "name": "Dune", "size": len(body), "ver": "oldver"}, f)
        jrunner, jbase = await serve(FakeJellyfin(b"").app())
        monkeypatch.setattr(identity, "JELLYFIN_URL", jbase)

        async def whoami(token: str) -> str:
            return "alice"

        async def can_see(token: str, item: str) -> bool:
            return True

        app = create_app(
            default_cfg(),
            scratch_path(),
            "",
            identity_check=whoami,
            copy_cache_dir=cdir,
            copy_cache_bytes=10**9,
            copy_access=can_see,
        )
        runner, base = await serve(app)
        assert key in _cache(app).entries
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            assert a["source"] == "cache"
            r = await s.get(base + "/copies/index?t=" + a["file"])
            j = await r.json()
            assert r.status == 200 and j["n"] == 8 and j["done"] is True
            assert await _read(s, base, a["file"]) == body
        assert key in _cache(app).entries and sorted(os.listdir(cdir)) == sorted([key + ".mp4", key + ".json"])
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_a_booking_gone_quiet_mid_fetch_keeps_the_fetch_for_its_tab_to_come_back(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # 2026-11-09: a drop of a minute (or a background tab's slow renewals) let the booking lapse, which
    # stopped the fetch and threw the conversion away; the tab, back, started over on a new file
    caplog.set_level("INFO", logger="watchparty")

    async def scenario() -> None:
        body = os.urandom(300000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.gate.clear()
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            await _until(lambda: jf.hits == 1)
            t = time.monotonic() + copies.COPY_SLOT_TTL_S + 1
            copies._slot_lapse(app, t)  # no renewal for 90 s
            assert _lease(app)["id"] == a["lease"] and _cache(app).entries
            copies._slot_lapse(app, t + copies.COPY_SLOT_QUIET_S - 5)  # still inside the grace
            assert app[keys.COPY_SLOT].lease is not None
            st, j = await _post(s, base, {"op": "renew", "lease": a["lease"]})
            assert j["ok"] and "quiet" not in _lease(app)
            jf.gate.set()
            assert await _read(s, base, a["file"]) == body  # the same file, fetched once
            assert jf.hits == 1
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())
    assert any(r.getMessage().startswith("copy slot quiet user=alice") for r in caplog.records)


def test_a_quiet_booking_nobody_comes_back_for_lapses_after_the_grace(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        body = os.urandom(300000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.gate.clear()
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            await _until(lambda: jf.hits == 1)
            t = time.monotonic() + copies.COPY_SLOT_TTL_S + 1
            copies._slot_lapse(app, t)
            copies._slot_lapse(app, t + copies.COPY_SLOT_QUIET_S + 1)
            assert app[keys.COPY_SLOT].lease is None
            await _until(lambda: not _cache(app).entries)
            jf.gate.set()
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())


def test_a_lapse_with_nothing_being_fetched_is_as_before() -> None:
    slot = copies.CopySlot()
    booked = slot.take("alice", "tok", ITEM, "Dune", 1, None, 0)
    assert booked is not None
    lease, _ = booked
    assert slot.quiet(10, 600) is None  # not run out yet
    assert slot.quiet(91, 600) is lease and slot.quiet(92, 600) is None  # once
    assert slot.expire(600) is None and slot.expire(692) is lease


def test_one_account_cant_push_everyone_elses_copy_tickets_out(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(copies, "COPY_TICKETS_PER_USER", 2)
    monkeypatch.setattr(copies, "COPY_TICKETS_MAX", 4)
    with tempfile.TemporaryDirectory() as d:
        c = copies.CopyCache(d, 10**9).load()
        bob = c.ticket("k", "bob", 0)
        mallory = [c.ticket("k", "mallory", 0) for _ in range(10)]
        assert bob in c.tickets  # (a plain first-in-first-out would have dropped it)
        assert [k for k, t in c.tickets.items() if t["user"] == "mallory"] == mallory[-2:]


def test_a_reader_waits_for_the_part_to_exist_and_follows_it_to_the_whole_file() -> None:
    # the race CI's first Linux run found: /copies/file came before the fetch's thread had made the
    # .part (a 404), or while the .part became the whole file
    async def scenario() -> None:
        d = tempfile.mkdtemp(dir=os.path.dirname(scratch_path()))
        ent = copies.CopyEntry("k", os.path.join(d, "k.mp4"))
        fill = ent.fill = copies.CopyFill("k", "/src", "alice", "tok", "lease", DL)
        loop = asyncio.get_running_loop()
        early = asyncio.ensure_future(copies._open_copy(ent, fill, loop))
        await asyncio.sleep(0.05)
        assert not early.done(), "no .part yet: the reader waits"
        open(ent.path + ".part", "wb").write(b"part")
        fill.poke()
        f = await asyncio.wait_for(early, 2)
        assert f.read() == b"part"
        f.close()
        # the .part renamed, the fill not yet marked done: the reader waits for done, then opens the whole
        os.rename(ent.path + ".part", ent.path)
        late = asyncio.ensure_future(copies._open_copy(ent, fill, loop))
        await asyncio.sleep(0.05)
        assert not late.done()
        fill.done = True
        fill.poke()
        f = await asyncio.wait_for(late, 2)
        assert f.read() == b"part"
        f.close()
        # a fetch that failed: no wait, a 404
        os.unlink(ent.path)
        fill.done, fill.error = False, "stopped"
        try:
            await copies._open_copy(ent, fill, loop)
            raise AssertionError("expected FileNotFoundError")
        except FileNotFoundError:
            pass

    asyncio.run(scenario())


def test_a_copy_becomes_whole_while_a_reader_has_its_part_open() -> None:
    # Windows refuses to rename or delete a file someone has open the plain way: downloads ahead never
    # finished there (elsewhere this always passes)
    async def scenario() -> None:
        d = tempfile.mkdtemp(dir=os.path.dirname(scratch_path()))
        ent = copies.CopyEntry("k", os.path.join(d, "k.mp4"))
        fill = ent.fill = copies.CopyFill("k", "/src", "alice", "tok", "lease", DL)
        loop = asyncio.get_running_loop()
        with open(ent.path + ".part", "wb") as w:
            w.write(b"whole copy")
        f = await copies._open_copy(ent, fill, loop)
        assert f.read(5) == b"whole"
        meta: CopyMeta = {"item": ITEM, "name": "Dune", "size": 10, "ver": ent.ver}
        copies._finish_copy(ent.path + ".part", ent.path, os.path.join(d, "k.json"), meta)
        assert f.read() == b" copy"
        f.close()
        f = await copies._open_copy(ent, None, loop)
        copies._unlink(ent.path)  # evicted under a reader
        assert not os.path.exists(ent.path) and f.read() == b"whole copy"
        f.close()

    asyncio.run(scenario())


def test_a_fetch_bigger_than_the_size_given_stops_at_the_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    """The size is the viewer's word: none, or one too small, must not fill the disk."""

    async def scenario(size: int | None) -> None:
        body = os.urandom(12 << 20)
        jf, jrunner, app, runner, base, _, _, cdir = await _setup(monkeypatch, body, cap=6 << 20)
        async with aiohttp.ClientSession() as s:
            _, got = await _post(s, base, _take("tokenAlice-1234", size=size))
            assert got["source"] == "jellyfin"
            cache = _cache(app)
            fill = next(iter(cache.entries.values())).fill
            assert fill is not None and fill.task is not None
            await asyncio.wait_for(fill.task, 5)
            assert fill.error is not None and "no room" in fill.error and fill.size <= 6 << 20
            assert not cache.entries and not os.listdir(cdir)
            assert cache.refused_now(fill.key)  # (not fetched again straight away)
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario(None))
    asyncio.run(scenario(1000))


def test_a_cache_of_0_gb_starts_nothing() -> None:
    cache = copies.CopyCache(tempfile.mkdtemp(dir=os.path.dirname(scratch_path())), 0, reserve=0).load()
    assert asyncio.run(cache.can_start(0)) is False and asyncio.run(cache.can_start(1000)) is False
    cache.cap = 10**9
    assert asyncio.run(cache.can_start(1000)) is True


def test_eviction_keeps_the_books_at_once_and_deletes_in_a_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    """A dropped copy is out of total() at once; its multi-GB file goes off the event loop.

    The disk is asked how much is free only after it has gone.
    """
    cdir = tempfile.mkdtemp(dir=os.path.dirname(scratch_path()))
    for k in ("a" * 32, "b" * 32):
        with open(os.path.join(cdir, k + ".mp4"), "wb") as f:
            f.write(b"x" * 1000)
        with open(os.path.join(cdir, k + ".json"), "w", encoding="utf-8") as f:
            f.write("{}")
    cache = copies.CopyCache(cdir, 10**9, reserve=0).load()
    now = time.time()  # (within copyCacheDays: only the cap evicts)
    cache.entries["a" * 32].used, cache.entries["b" * 32].used = now - 20, now - 10
    old = os.path.join(cdir, "a" * 32 + ".mp4")
    seen: list[bool] = []
    real = copies.shutil.disk_usage

    def disk_usage(path: str) -> tuple[int, int, int]:
        seen.append(os.path.exists(old))
        return real(path)

    monkeypatch.setattr(copies.shutil, "disk_usage", disk_usage)

    async def scenario() -> None:
        cache.cap = 1500
        gone = cache.evict(0)  # (what /admin does, from its handler: no await)
        assert "a" * 32 not in cache.entries and cache.total() == 1000 and len(gone) == 2
        await asyncio.gather(*gone)
        assert not os.path.exists(old) and not os.path.exists(os.path.join(cdir, "a" * 32 + ".json"))
        assert await cache.can_start(1000)  # b goes to make room, before the disk is asked
        assert seen == [False] and not cache.entries and os.listdir(cdir) == []

    asyncio.run(scenario())
    # no event loop (load() before serving): deleted there and then
    with open(old, "wb") as f:
        f.write(b"x" * 1000)
    cache = copies.CopyCache(cdir, 500).load()
    assert not cache.entries and os.listdir(cdir) == []


def test_a_fetch_stopped_mid_write_closes_its_file_after_the_write(monkeypatch: pytest.MonkeyPatch) -> None:
    """A cancel lands while a thread is writing: the file is closed once that write is through.

    Never under it, and the .part goes.
    """
    steps: list[str] = []
    write, close = copies._write_all, copies._close_quietly

    def slow_write(f: io.FileIO, b: bytes) -> None:
        steps.append("write")
        time.sleep(0.3)
        write(f, b)
        steps.append("written")

    def closing(f: io.FileIO) -> None:
        steps.append("close")
        close(f)

    monkeypatch.setattr(copies, "_write_all", slow_write)
    monkeypatch.setattr(copies, "_close_quietly", closing)
    monkeypatch.setattr(copies, "COPY_WRITE_BATCH", 1000)

    async def scenario() -> None:
        body = os.urandom(300000)
        jf, jrunner, app, runner, base, cleaned, seen, cdir = await _setup(monkeypatch, body)
        jf.gate.clear()  # the first chunk comes, then Jellyfin waits
        async with aiohttp.ClientSession() as s:
            st, a = await _post(s, base, _take("tokenAlice-1234"))
            await _until(lambda: steps == ["write"])
            fill = next(iter(_cache(app).entries.values())).fill
            assert fill is not None and fill.task is not None
            st, j = await _post(s, base, {"op": "free", "lease": a["lease"], "outcome": "stopped"})
            assert j["ok"]
            try:
                await asyncio.wait_for(fill.task, 5)
            except asyncio.CancelledError:
                pass
            assert steps == ["write", "written", "close"] and fill.error == "stopped"
            assert not _cache(app).entries and os.listdir(cdir) == []
            jf.gate.set()
        await runner.cleanup()
        await jrunner.cleanup()

    asyncio.run(scenario())
