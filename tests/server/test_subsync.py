"""The party room's subtitle sync: /subsync jobs (a fake runner), their kept results, the room's subfile frame."""

import asyncio
import json
import os
import aiohttp
import websockets
from helpers import default_cfg, scratch_path, serve, recv_type as _recv_type, chat_ws
from watchparty.app import create_app
from watchparty import identity
from watchparty.media import subsync

ITEM, MS = "fcf3c324f4291930596c5898f52c4779", "fcf3c324f4291930596c5898f52c4779"
ROOM = "room:k3x9q2m7pa"
SRT = b"1\n00:00:09,955 --> 00:00:11,590\nBut before I learned\n"

# what ffsubsync 0.5.1 printed on server (Show B S01E04 against its pre-sync subtitle), rich's columns and all
LOG = """[21:43:20] INFO     extracting speech segments from reference     ffsubsync.py:298
           INFO     offset seconds: -46.580                     ffsubsync.py:256
           INFO     framerate scale factor: 1.000               ffsubsync.py:257
           INFO     writing output to /tmp/x/out.srt              ffsubsync.py:330
"""


def test_the_log_gives_offset_and_speed():
    assert subsync.parse_result(LOG) == (-46.58, 1.0)
    assert subsync.parse_result(LOG.replace("1.000", "1.0427")) == (-46.58, 1.0427)
    assert subsync.parse_result("offset seconds: 2.5\n") is None  # no speed: not an answer
    assert subsync.parse_result("") is None and subsync.parse_result(None) is None


ASS = """[Script Info]
Title: x

[V4+ Styles]
Format: Name, Fontname, Fontsize
Style: Default,Arial,20

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:10.00,0:00:12.50,Default,,0,0,0,,Hello, there, {\\i1}you{\\i0}
Comment: 0,1:00:00.00,1:00:01.00,Default,,0,0,0,,a note
Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,before the start
"""


def test_an_ass_subtitle_gets_ffsubsyncs_change_on_its_times_and_nothing_else():
    out = subsync.shift_ass(ASS, 0.999, -9.59)
    lines = out.splitlines()
    assert lines[:9] == ASS.splitlines()[:9]  # headers, styles, the Format line untouched
    # 0.999 * 10 - 9.59 = 0.40; 0.999 * 12.5 - 9.59 = 2.89 (2.8975); the text's commas and tags kept
    assert lines[9] == "Dialogue: 0,0:00:00.40,0:00:02.90,Default,,0,0,0,,Hello, there, {\\i1}you{\\i0}"
    assert lines[10] == "Comment: 0,0:59:46.81,0:59:47.81,Default,,0,0,0,,a note"  # 3600 * 0.999 - 9.59
    assert lines[11].startswith("Dialogue: 0,0:00:00.00,0:00:00.00,")  # not before 0
    assert subsync.shift_ass(ASS, 1.0, 0.0) == ASS
    # a Format with Start/End elsewhere (SSA's Marked first) and CRLF line ends
    ssa = (
        "[Events]\r\nFormat: Marked, Start, End, Style, Text\r\nDialogue: Marked=0,0:00:05.00,0:00:06.00,Default,hi\r\n"
    )
    assert subsync.shift_ass(ssa, 1.0, 2.5).splitlines()[2] == "Dialogue: Marked=0,0:00:07.50,0:00:08.50,Default,hi"


def test_the_commands_read_the_picked_track_of_the_original_with_the_viewers_token(monkeypatch):
    monkeypatch.setattr(identity, "JELLYFIN_URL", "http://jf:8096")
    cmd = subsync.decode_cmd("/usr/local/bin/ffmpeg", "tok-123456789", ITEM, 1, "/t/sound.wav")
    assert cmd[:3] == ["nice", "-n", "10"] and "X-Emby-Token: tok-123456789\r\n" in cmd
    assert cmd[cmd.index("-i") + 1] == "http://jf:8096/Items/%s/Download" % ITEM
    assert cmd[cmd.index("-map") + 1] == "0:a:1" and cmd[-1] == "/t/sound.wav" and "pcm_s16le" in cmd
    tools = {"ffmpeg": "/usr/local/bin/ffmpeg", "ffsubsync": "/usr/local/bin/ffsubsync"}
    s = subsync.sync_cmd(tools, "/t/sound.wav", "/t/in.srt", "/t/out.srt")
    assert s[3:8] == ["/usr/local/bin/ffsubsync", "/t/sound.wav", "-i", "/t/in.srt", "-o"]
    assert s[s.index("--ffmpeg-path") + 1] == "/usr/local/bin" and s[s.index("--max-offset-seconds") + 1] == "60"


async def _who(token):
    return None if token == "tokenDown-1234" else {"tokenAlice-1234": "alice", "tokenBob-12345": "bob"}.get(token, "")


class FakeRun:
    """A runner the test lets finish: calls recorded, each answer set before release()."""

    def __init__(self):
        self.calls, self.gate, self.answer = [], asyncio.Event(), {"offset": -46.58, "scale": 1.0, "data": SRT}

    async def __call__(self, *args):
        self.calls.append(args)
        await self.gate.wait()
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def _app(run, path=None):
    return create_app(default_cfg(), scratch_path(), "", identity_check=_who, subsync_run=run, subsync_dir=path)


def _body(**kw):
    b = {"token": "tokenAlice-1234", "item": ITEM, "msid": MS, "sub": 0, "pos": 0, "fmt": "srt"}
    b.update(kw)
    return b


async def _post(s, base, body):
    r = await s.post(base + "/subsync", data=json.dumps(body))
    return r.status, await r.json()


async def _until(s, base, body, state, n=100):
    for _ in range(n):
        st, j = await _post(s, base, body)
        if j.get("state") == state:
            return j
        await asyncio.sleep(0.01)
    raise AssertionError("never %s: %s" % (state, j))


def test_off_without_the_tools():
    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "", identity_check=_who)
        app["subsync"]["run"] = None  # (whatever this machine has installed)
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            assert (await (await s.get(base + "/config.json")).json())["subsync"] is False
            assert (await _post(s, base, _body()))[0] == 403
        await runner.cleanup()

    asyncio.run(scenario())


def test_one_job_per_question_polled_to_its_answer_and_the_file_served():
    async def scenario():
        run = FakeRun()
        runner, base = await serve(_app(run))
        async with aiohttp.ClientSession() as s:
            assert (await (await s.get(base + "/config.json")).json())["subsync"] is True
            st, j = await _post(s, base, _body())
            assert st == 200 and j["ok"] and j["state"] in ("queued", "running")
            await _until(s, base, _body(), "running")
            await _post(s, base, _body(token="tokenBob-12345"))  # bob asks the same: the same job
            assert len(run.calls) == 1 and run.calls[0] == ("tokenAlice-1234", ITEM, MS, 0, 0, "srt")
            run.gate.set()
            j = await _until(s, base, _body(), "done")
            assert (j["offset"], j["scale"], j["fmt"]) == (-46.58, 1.0, "srt") and len(j["key"]) == 24
            r = await s.get(base + "/subsync/file/%s.srt" % j["key"])
            assert r.status == 200 and (await r.read()) == SRT
            assert (await s.get(base + "/subsync/file/%s.ass" % j["key"])).status == 404
            assert (await s.get(base + "/subsync/file/" + "x" * 24 + ".srt")).status == 404
            assert (await s.get(base + "/subsync/file/..%2Fconfig.json")).status == 404
            assert (await _post(s, base, _body()))[1]["key"] == j["key"] and len(run.calls) == 1  # kept
            # another track of the same file is another question
            run.answer = {"offset": -15.64, "scale": 1.0427, "data": b"[Script Info]\n"}
            await _post(s, base, _body(pos=1, fmt="ass"))
            j2 = await _until(s, base, _body(pos=1, fmt="ass"), "done")
            assert j2["scale"] == 1.0427 and j2["key"] != j["key"] and len(run.calls) == 2
        await runner.cleanup()

    asyncio.run(scenario())


def test_bad_questions_and_sign_ins_are_refused():
    async def scenario():
        run = FakeRun()
        runner, base = await serve(_app(run))
        async with aiohttp.ClientSession() as s:
            for bad in (
                _body(item="nope"),
                _body(msid="x"),
                _body(sub=-1),
                _body(sub=True),
                _body(pos=32),
                _body(pos="1"),
                _body(fmt="vtt"),
                _body(token=""),
            ):
                assert (await _post(s, base, bad))[0] == 400, bad
            assert (await _post(s, base, _body(token="nobody-123456")))[0] == 403
            assert (await _post(s, base, _body(token="tokenDown-1234")))[0] == 503
            r = await s.post(base + "/subsync", data="x" * 5000)
            assert r.status == 413
            assert run.calls == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_failed_job_says_why_and_is_tried_again_later(monkeypatch):
    async def scenario():
        run = FakeRun()
        run.answer = subsync.SubsyncError("sound", "ffmpeg: 404")
        run.gate.set()
        runner, base = await serve(_app(run))
        async with aiohttp.ClientSession() as s:
            await _post(s, base, _body())
            j = await _until(s, base, _body(), "failed")
            assert j["ok"] is False and j["error"] == "sound"
            assert (await _post(s, base, _body()))[1]["error"] == "sound" and len(run.calls) == 1  # not at once
            monkeypatch.setattr(subsync, "SUBSYNC_RETRY_S", 0)
            run.answer = {"offset": 0.02, "scale": 1.0, "data": SRT}
            await _post(s, base, _body())
            assert (await _until(s, base, _body(), "done"))["offset"] == 0.02 and len(run.calls) == 2
        await runner.cleanup()

    asyncio.run(scenario())


def test_results_are_kept_across_a_restart_and_the_oldest_go(monkeypatch):
    path = os.path.dirname(scratch_path()) + "/subsync"
    st = subsync.SubsyncStore(path).load()
    a = st.put("q1", -1.0, 1.0, "srt", SRT)
    b = st.put("q2", 2.0, 1.0427, "ass", b"[Script Info]\n")
    again = subsync.SubsyncStore(path).load()
    assert again.recs["q1"]["key"] == a["key"] and again.recs["q2"]["scale"] == 1.0427
    monkeypatch.setattr(subsync, "SUBSYNC_KEEP", 2)
    again.put("q3", 0.0, 1.0, "srt", SRT)
    assert list(again.recs) == ["q2", "q3"] and not os.path.exists(again.file(a["key"], "srt"))
    assert os.path.exists(again.file(b["key"], "ass"))
    with open(os.path.join(path, "index.json"), "w") as f:  # a damaged index starts empty, not dead
        f.write("{nope")
    assert subsync.SubsyncStore(path).load().recs == {}


async def _join(ws, group, user):
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user, "nick": user[:3], "player": True}))
    return await _recv_type(ws, "joined")


def test_a_rooms_synced_subtitle_goes_to_everyone_and_to_a_page_that_joins_later():
    async def scenario():
        runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
        url = chat_ws(base)
        key = "k" * 24
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            assert (await _join(a, ROOM, "alice"))["subfiles"] == {}
            await _join(b, ROOM, "bob")
            await a.send(
                json.dumps({"type": "subfile", "item": ITEM, "sub": 3, "key": key, "fmt": "ass", "user": "mallory"})
            )
            got = await _recv_type(b, "subfile")
            assert got == {
                "type": "subfile",
                "item": ITEM,
                "sub": 3,
                "key": key,
                "fmt": "ass",
                "user": "alice",
                "nick": "ali",
            }
            assert (await _recv_type(a, "subfile"))["key"] == key  # the sender too
            for bad in ({"sub": "3"}, {"key": "short"}, {"fmt": "vtt"}, {"item": "x"}, {"sub": True}):
                await a.send(
                    json.dumps(dict({"type": "subfile", "item": ITEM, "sub": 3, "key": key, "fmt": "ass"}, **bad))
                )
            async with websockets.connect(url) as c:
                assert (await _join(c, ROOM, "carol"))["subfiles"] == {ITEM: {"sub": 3, "key": key, "fmt": "ass"}}
            await b.send(json.dumps({"type": "subfile", "item": ITEM, "key": None}))  # back to Jellyfin's
            got = await _recv_type(a, "subfile")
            assert got["key"] is None and got["sub"] is None and got["user"] == "bob"
            async with websockets.connect(url) as d:
                assert (await _join(d, ROOM, "dan"))["subfiles"] == {}
        async with websockets.connect(url) as e:  # a SyncPlay group has none
            assert (await _join(e, "0f8fad5b-d9cb-469f-a165-70867728950e", "erin"))["subfiles"] is None
            await e.send(json.dumps({"type": "subfile", "item": ITEM, "sub": 3, "key": key, "fmt": "ass"}))
            await e.send(json.dumps({"type": "clock", "c": 1.5}))
            assert (await _recv_type(e, "clock"))["type"] == "clock"  # (the subfile frame went nowhere)
        await runner.cleanup()

    asyncio.run(scenario())


def test_karaoke_frames_are_trimmed_from_the_srt_ffsubsync_reads():
    srt = (
        b"1\n00:00:12,380 --> 00:00:16,420\nI'm gonna go back\n\n"
        b"2\n00:01:30,000 --> 00:01:30,042\nk\n\n"  # one frame of OP karaoke
        b"3\n00:01:30,042 --> 00:01:30,083\nka\n\n"
        b"4\n00:00:17,590 --> 00:00:20,000\nThat's the only thing\n"
    )
    out = subsync.trim_srt(srt).decode()
    assert "I'm gonna go back" in out and "That's the only thing" in out and "\nk\n" not in out and "ka" not in out
    assert subsync.trim_srt(SRT) == SRT  # nothing to trim: as it came
    assert subsync.trim_srt(b"\xff\xfe junk") == b"\xff\xfe junk"
    assert (
        subsync.trim_srt(b"1\n00:00:01,000 --> 00:00:01,010\nx\n") == b"1\n00:00:01,000 --> 00:00:01,010\nx\n"
    )  # not all of it


def test_a_subtitle_track_comes_gzipped_from_jellyfin_with_the_viewers_token(monkeypatch):
    import gzip
    from aiohttp import web

    ASS = b"[Script Info]\n" + b"Dialogue: 0,0:01:30.00,0:01:30.04,OP-E,,0,0,0,,{\\clip(1,2,3,4)}k\n" * 5000
    seen = []

    async def stream(request):
        seen.append((request.match_info["sub"], request.headers.get("X-Emby-Token")))
        if request.headers.get("X-Emby-Token") != "tokenAlice-1234":
            return web.Response(status=401)
        if request.match_info["sub"] == "9":
            return web.Response(status=404)
        return web.Response(body=ASS, content_type="text/x-ssa")

    async def scenario():
        jf = web.Application()
        jf.router.add_get("/Videos/{item}/{msid}/Subtitles/{sub}/0/Stream.ass", stream)
        jf_runner, jf_base = await serve(jf)
        monkeypatch.setattr(identity, "JELLYFIN_URL", jf_base)
        runner, base = await serve(_app(FakeRun()))
        url = base + "/subs/%s/%s/4.ass" % (ITEM, MS)
        async with aiohttp.ClientSession(auto_decompress=False) as s:
            r = await s.get(url, headers={"X-WP-Token": "tokenAlice-1234", "Accept-Encoding": "gzip"})
            raw = await r.read()
            assert r.status == 200 and r.headers["Content-Encoding"] == "gzip" and gzip.decompress(raw) == ASS
            assert len(raw) < len(ASS) / 20 and "max-age" in r.headers["Cache-Control"]
            etag = r.headers["ETag"]
            r = await s.get(url, headers={"X-WP-Token": "tokenAlice-1234", "If-None-Match": etag})
            assert r.status == 304
            r = await s.get(
                url, headers={"X-WP-Token": "tokenAlice-1234", "Accept-Encoding": "identity"}
            )  # no gzip: plain
            assert r.status == 200 and "Content-Encoding" not in r.headers and await r.read() == ASS
            # Jellyfin decides who may read it; its answers come back as they are
            assert (await s.get(url, headers={"X-WP-Token": "tokenBob-12345"})).status == 401
            assert (
                await s.get(url.replace("/4.ass", "/9.ass"), headers={"X-WP-Token": "tokenAlice-1234"})
            ).status == 404
            assert (await s.get(url)).status == 401  # no token: not asked
            assert (
                await s.get(url, headers={"X-WP-Token": "tokenNobody-123"})
            ).status == 403  # not a viewer: not asked
            assert (await s.get(url.replace(".ass", ".srt"), headers={"X-WP-Token": "tokenAlice-1234"})).status == 404
            assert (
                await s.get(base + "/subs/notanid/%s/4.ass" % MS, headers={"X-WP-Token": "tokenAlice-1234"})
            ).status == 404
        assert seen[0] == ("4", "tokenAlice-1234") and len(seen) == 5
        await runner.cleanup()
        await jf_runner.cleanup()

    asyncio.run(scenario())
