"""Telemetry endpoint + sink tests.

Style matches test_server.py: real AppRunner on port 0.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import tempfile
from collections.abc import Callable, Mapping
from pathlib import Path

import aiohttp
import pytest
from aiohttp import web
from helpers import checked_cfg, default_cfg, scratch_path, serve, start

from watchparty import app as srv
from watchparty import keys, settings, telemetry
from watchparty.app import create_app
from watchparty.telemetry import PlayerRow, append_telemetry, sanitize_telemetry

VALID = {
    "type": "stall",
    "ts": "2026-08-24T19:08:32Z",
    "user": "bob",
    "item": "Something's Rotten in Redmund",
    "src": "http://j/Videos/1/stream.mp4",
    "srcKind": "progressive",
    "pos": 2292.13,
    "aheadAtStall": 0.1,
    "ingestRate": 0.42,
    "durationMs": 8300,
    "recovered": True,
    "sinceSeekMs": None,
    "hint": "network-starved",
    "downlink": 1.4,
    "rtt": 210,
    "effectiveType": "4g",
}


# ---- sanitize_telemetry (pure) ----


def cleaned(data: object) -> PlayerRow:
    """What sanitize_telemetry keeps of a row it takes."""
    rec, err = sanitize_telemetry(data)
    assert rec is not None and err is None, err
    return rec


def test_sanitize_passes_known_fields_and_stamps_nothing() -> None:
    rec = cleaned(dict(VALID))
    assert rec["user"] == "bob" and rec["hint"] == "network-starved"
    assert rec["pos"] == 2292.13 and rec["recovered"] is True
    assert "sv_ts" not in rec and "ip" not in rec  # server stamps those, never the client


def test_each_row_type_keeps_the_fields_its_page_sends() -> None:
    # stall-telemetry.js (stall, sample), local-copy.js (copyshare, copy), room-player.js (play): each
    # row comes back as it was sent, so a field the server doesn't know yet is a failure here
    stall = dict(
        VALID,
        sinceLoadMs=1234,  # how long after the src started loading a stall began
        phase="startup",  # what ended it, time paused inside it, buffer shape
        endedBy="playing",
        pausedMs=2100,
        posMoved=0.4,
        framesDuring=12,
        aheadAtEnd=6.5,
        ranges=2,
        gapAhead=0.2,
        networkState=2,
        readyState=2,
    )
    del stall["sinceSeekMs"]  # (None: nothing to keep)
    copy = {k: v for k, v in COPY.items() if k != "junk"}
    copy["detail"] = "no data for 45 s"
    for row in (
        stall,
        dict(VALID, srcKind="pieces", hereS=340),  # a movie in pieces: the seconds on disk behind it
        dict(SAMPLE, probeConn="n", deviceId="dev-laptop", probeMs=98),  # which connection its probe rode
        COPYSHARE,
        dict(COPYSHARE, action="start", reason=None, peakS=327, startS=262),  # the bank depth (shareDepth)
        PLAY,
        dict(PLAY, ptsShift=3.63, action="far-seek", trigger="not-ready"),  # how late hls.js put the picture
        dict(PLAY, ptsShift=-1.4),
        copy,
        dict(copy, action="done", waitMs=9400, paced=True, proto="h2", cuts="23+19:body:11.3:hn;50+2:connect:0:oex"),
        dict(copy, action="done", how="convert", source="cache", serverCheck=True),  # saved on the server's word
    ):
        want = {k: v for k, v in row.items() if v is not None}
        rec, err = sanitize_telemetry(dict(row))
        assert err is None and rec == want, row


def test_each_row_type_caps_and_cleans_what_it_keeps() -> None:
    assert len(cleaned(dict(COPYSHARE, mode="x" * 50))["mode"]) == 8
    assert len(cleaned(dict(COPY))["detail"]) == 160 and "junk" not in cleaned(dict(COPY))
    assert len(cleaned(dict(COPY, cuts="1+1:body:0:;" * 400))["cuts"]) == 1500
    assert cleaned(dict(SAMPLE, probeConn="new one"))["probeConn"] == "ne"
    assert len(cleaned({"type": "sample", "deviceId": "x" * 400})["deviceId"]) == 256
    assert "ptsShift" not in cleaned(dict(PLAY, ptsShift="late"))
    rec = cleaned(dict(JSERROR, msg="m" * 500, stack="s" * 900, file="f" * 90))
    assert (len(rec["msg"]), len(rec["stack"]), len(rec["file"])) == (200, 600, 40)


def test_sanitize_rejects_non_object_and_bad_type() -> None:
    assert sanitize_telemetry([1, 2])[0] is None
    assert sanitize_telemetry({"type": "chat"})[0] is None
    assert sanitize_telemetry({})[0] is None


def test_sanitize_drops_unknown_keys_and_strips_ctrl() -> None:
    rec = cleaned({"type": "stall", "user": "a\nb\x00c", "evil": "x", "__proto__": "y"})
    assert rec["user"] == "abc"
    assert "evil" not in rec and "__proto__" not in rec


def test_sanitize_refuses_src_with_query_string() -> None:
    rec, err = sanitize_telemetry({"type": "stall", "src": "http://j/s.mp4?api_key=SECRET"})
    assert rec is None and err is not None and "query" in err


def test_sanitize_clamps_numbers_and_ignores_junk() -> None:
    rec = cleaned({"type": "stall", "pos": "12.5", "rtt": "junk", "durationMs": 1e12, "downlink": float("nan")})
    assert rec["pos"] == 12.5
    assert "rtt" not in rec and "durationMs" not in rec and "downlink" not in rec


def test_sanitize_truncates_long_strings() -> None:
    rec = cleaned({"type": "stall", "item": "x" * 500})
    assert len(rec["item"]) == 120


# ---- append_telemetry rotation ----


def test_append_rotates_once_at_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "telemetry.jsonl")
        monkeypatch.setattr(telemetry, "TELEMETRY_MAX_BYTES", 100)
        append_telemetry(path, {"a": "x" * 120})
        append_telemetry(path, {"b": 1})  # first is over cap -> rotates
        assert os.path.exists(path + ".1")
        with open(path, encoding="utf-8") as f:
            rows = [json.loads(line) for line in f]
        assert rows == [{"b": 1}]


# ---- endpoint ----


async def _start(telemetry_path: str) -> tuple[web.AppRunner, str]:
    app = create_app(
        default_cfg(), os.path.join(os.path.dirname(telemetry_path), "config.json"), "", telemetry_path=telemetry_path
    )
    return await serve(app)


def test_a_beacon_cut_off_mid_body_is_not_a_500(caplog: pytest.LogCaptureFixture) -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            host, port = base[len("http://") :].split(":")
            with caplog.at_level("INFO"):
                rd, wr = await asyncio.open_connection(host, int(port))
                wr.write(
                    b"POST /telemetry HTTP/1.1\r\nHost: x\r\nContent-Type: text/plain\r\n"
                    b"Content-Length: 900\r\n\r\n" + json.dumps(VALID).encode()[:40]
                )
                await wr.drain()
                wr.close()  # the tab closed while its beacon was in flight
                await asyncio.sleep(0.3)
                await runner.cleanup()
            assert not os.path.exists(path)

    asyncio.run(scenario())
    assert not [r for r in caplog.records if r.levelname == "ERROR"], "no traceback for a client that left"
    assert any('"POST /telemetry HTTP/1.1" 400' in r.getMessage() for r in caplog.records)


def test_access_log_leaves_out_passing_health_checks(caplog: pytest.LogCaptureFixture) -> None:
    async def scenario() -> None:
        runner = web.AppRunner(create_app(default_cfg(), scratch_path(), ""), access_log_class=srv.AccessLog)
        base = await start(runner)
        with caplog.at_level("INFO", logger="aiohttp.access"):
            async with aiohttp.ClientSession() as s:
                assert (await s.get(base + "/healthz")).status == 200
                assert (await s.get(base + "/config.json")).status == 200
                assert (await s.get(base + "/healthz/nope")).status == 404
            await runner.cleanup()

    asyncio.run(scenario())
    lines = [r.getMessage() for r in caplog.records if r.name == "aiohttp.access"]
    assert not any('"GET /healthz HTTP' in ln for ln in lines)
    assert any('"GET /config.json HTTP' in ln for ln in lines) and any("/healthz/nope" in ln for ln in lines)
    # each line says how long the request took, after the bytes: `200 1234 0.001234s "referer"`
    cfg_line = next(ln for ln in lines if '"GET /config.json HTTP' in ln)
    assert re.search(r'HTTP/1\.1" 200 \d+ \d+\.\d{6}s "', cfg_line), cfg_line


def test_access_log_has_the_viewers_address_not_the_proxys(caplog: pytest.LogCaptureFixture) -> None:
    peer = "127.0.0.1"
    cases = (
        ("/v4", "203.0.113.7", "203.0.113.7"),
        ("/v4-port", "203.0.113.7:5123", "203.0.113.7"),
        ("/v6", "2001:db8::7", "2001:db8::7"),
        ("/v6-port", "[2001:db8::7]:5123", "2001:db8::7"),
        ("/none", None, peer),
        # no address in it: whoever connected
        ("/word", "unknown", peer),
        ("/forged", '203.0.113.9 [now] "GET /admin', peer),
        ("/long", "a" * 70 + ' [now] "GET /admin', peer),
        ("/bracket", '[2001:db8::7] [now] "GET /admin', "2001:db8::7"),
        ("/zone", 'fe80::1%x" "GET', "fe80::1"),
    )

    async def scenario() -> None:
        cfg = checked_cfg({"clientIpHeader": "CF-Connecting-IP"})
        runner = web.AppRunner(create_app(cfg, scratch_path(), ""), access_log_class=srv.AccessLog)
        base = await start(runner)
        with caplog.at_level("INFO", logger="aiohttp.access"):
            async with aiohttp.ClientSession() as s:
                for path, value, _ in cases:
                    headers = {"X-Forwarded-For": "198.51.100.1"}  # (not the header that is set)
                    if value is not None:
                        headers["CF-Connecting-IP"] = value
                    assert (await s.get(base + path, headers=headers)).status == 404
            # not HTTP at all: aiohttp answers and logs it without the app having seen it
            host, port = base.rsplit("/", 1)[1].split(":")
            reader, writer = await asyncio.open_connection(host, int(port))
            writer.write(b"nonsense\r\n\r\n")
            assert b" 400 " in await reader.readline()
            writer.close()
            await runner.cleanup()

    asyncio.run(scenario())
    records = [r for r in caplog.records if r.name == "aiohttp.access"]
    lines = [r.getMessage() for r in records]
    got = {p: next(ln for ln in lines if '"GET %s HTTP' % p in ln).split(" ")[0] for p, _, _ in cases}
    assert got == {p: want for p, _, want in cases}
    assert any(" 400 " in ln and ln.startswith(peer + " ") for ln in lines), lines
    assert not [r for r in records if r.levelname == "ERROR"]


def test_post_accepts_beacon_content_type_and_writes_row() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                # sendBeacon(url, string) arrives as text/plain -- must be accepted
                r = await s.post(base + "/telemetry", data=json.dumps(VALID), headers={"Content-Type": "text/plain"})
                assert r.status == 204
                assert "Access-Control-Allow-Origin" not in r.headers  # only this server's own pages send it
            with open(path, encoding="utf-8") as f:
                row = json.loads(f.readline())
            assert row["user"] == "bob" and row["type"] == "stall"
            assert isinstance(row["sv_ts"], int) and "ip" in row
            await runner.cleanup()

    asyncio.run(scenario())


def test_post_rejects_junk_oversize_and_bad_type() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                assert (await s.post(base + "/telemetry", data=b"not json")).status == 400
                assert (await s.post(base + "/telemetry", data=json.dumps({"type": "nope"}))).status == 400
                big = json.dumps({"type": "stall", "item": "x" * 9000})
                assert (await s.post(base + "/telemetry", data=big)).status == 413
            assert not os.path.exists(path)  # nothing written for any of them
            await runner.cleanup()

    asyncio.run(scenario())


def test_rate_limit_429_after_burst(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            monkeypatch.setattr(telemetry, "TELEMETRY_RATE_PER_MIN", 3)
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                for _ in range(3):
                    assert (await s.post(base + "/telemetry", data=json.dumps(VALID))).status == 204
                assert (await s.post(base + "/telemetry", data=json.dumps(VALID))).status == 429
            with open(path, encoding="utf-8") as f:
                assert len(f.readlines()) == 3
            await runner.cleanup()

    asyncio.run(scenario())


def test_one_address_cannot_take_everyones_telemetry(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        monkeypatch.setattr(telemetry, "TELEMETRY_RATE_PER_ADDR", 2)
        with tempfile.TemporaryDirectory() as d:
            runner, base = await _start(os.path.join(d, "t.jsonl"))
            async with aiohttp.ClientSession() as s:

                async def post(ip: str) -> int:
                    hdr = {"X-Forwarded-For": ip}
                    return (await s.post(base + "/telemetry", data=json.dumps(VALID), headers=hdr)).status

                assert [await post("203.0.113.1") for _ in range(3)] == [204, 204, 429]
                assert await post("203.0.113.2") == 204
            await runner.cleanup()

    asyncio.run(scenario())


def test_unwritable_sink_still_204_and_warns_once(caplog: pytest.LogCaptureFixture) -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "nosuchdir", "t.jsonl")  # parent missing -> OSError
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                for _ in range(2):
                    assert (await s.post(base + "/telemetry", data=json.dumps(VALID))).status == 204
            warns = [r for r in caplog.records if "cannot write telemetry" in r.message]
            assert len(warns) == 1  # transition-warn, not per event (profiles pattern)
            await runner.cleanup()

    asyncio.run(scenario())


# ---- sample records (continuous delivery telemetry) ----

SAMPLE = {
    "type": "sample",
    "ts": "2026-08-26T20:22:00Z",
    "user": "bob",
    "item": "The Crimson Ticket",
    "src": "blob:https://j/x",
    "srcKind": "mse-hls",
    "pos": 1200.4,
    "ahead": 52.6,
    "rate": 20.83,
    "sinceLastMs": 20011,
    "paused": False,
    "seeked": True,
    "readyState": 4,
    "playbackRate": 1,
    "droppedFrames": 3,
    "totalFrames": 28000,
    "downlink": 10,
    "rtt": 100,
    "effectiveType": "4g",
}


def test_sanitize_startup_trace_keeps_valid_marks_only() -> None:
    rec = cleaned(
        {
            "type": "startup",
            "trigger": "NextItem",
            "reason": "done",
            "durationMs": 9120,
            "res": "pbinfo@310+95;seg@2040+310",
            "marks": {
                "pbinfo_s": 310.4,
                "ready_e": 8900,
                "vplay_u": 9120,
                "BadKey": 5,
                "neg": -1,
                "huge": 700000,
                "nan": float("nan"),
                "flag": True,
                "str": "12",
                "x" * 30: 1,
            },
        }
    )
    assert rec["type"] == "startup" and rec["trigger"] == "NextItem"
    assert rec["res"] == "pbinfo@310+95;seg@2040+310"
    assert rec["marks"] == {"pbinfo_s": 310, "ready_e": 8900, "vplay_u": 9120, "str": 12}


def test_sanitize_startup_caps_marks_and_ignores_marks_elsewhere() -> None:
    rec = cleaned({"type": "startup", "marks": {"m%d" % i: i for i in range(100)}})
    assert len(rec["marks"]) == telemetry._MARKS_MAX
    rec = cleaned({"type": "stall", "marks": {"a": 1}})
    assert "marks" not in rec
    rec = cleaned({"type": "startup", "marks": [1, 2]})
    assert "marks" not in rec


def test_absurd_numbers_are_dropped_not_a_500() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            body = '{"type":"sample","ahead":1' + "0" * 400 + ',"pos":12.5}'
            async with aiohttp.ClientSession() as s:
                r = await s.post(base + "/telemetry", data=body, headers={"Content-Type": "text/plain"})
                assert r.status == 204
            with open(path, encoding="utf-8") as f:
                row = json.loads(f.readline())
            assert "ahead" not in row and row["pos"] == 12.5
            await runner.cleanup()

    asyncio.run(scenario())
    rec = cleaned({"type": "startup", "marks": {"vplay": 10**400}})
    assert rec["marks"] == {}


def test_an_app_without_a_telemetry_path_writes_nothing() -> None:
    # Tests (and any embedder) used to fall back to the repo's own telemetry.jsonl.
    async def scenario() -> None:
        root = settings.TELEMETRY_PATH
        before = os.path.getsize(root) if os.path.exists(root) else None
        app = create_app(default_cfg(), os.path.join(tempfile.mkdtemp(), "config.json"), "")
        assert app[keys.TELEMETRY_PATH] is None
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(base + "/telemetry", data=json.dumps(VALID), headers={"Content-Type": "text/plain"})
            assert r.status == 204
        app[keys.HUB].calllog.joined("G", "Alice", False, True, 1)
        await runner.cleanup()
        after = os.path.getsize(root) if os.path.exists(root) else None
        assert after == before

    asyncio.run(scenario())


# ---- party copies downloading alongside a stream (local-copy.js shareReport) ----

COPYSHARE = {
    "type": "copyshare",
    "action": "stop",
    "reason": "low",
    "mode": "mid",
    "user": "bob",
    "item": "Show A S02E02 Pilot",
    "ahead": 238,
    "rateKbps": 1080,
    "pipeKbps": 3000,
    "contentKbps": 720,
    "mb": 61.5,
}


# one load of the room's player: what it played, why not a copy, how it went (room-player.js)
PLAY = {
    "type": "play",
    "ts": "2026-11-06T21:04:00Z",
    "user": "bob",
    "deviceId": "dev1",
    "item": "Show A S02E02 Pilot",
    "itemId": "85bf5a793047af6ad04258be4ff9ffb2",
    "pos": 12.5,
    "srcKind": "transcode",
    "reason": "downloading",
    "ahead": 18,
    "pct": 42,
    "trigger": "item",
    "durationMs": 1840,
    "action": "ok",
    "call": True,
}


def test_play_row_is_capped_and_cleaned() -> None:
    rec = cleaned(
        dict(
            PLAY,
            reason="x" * 50,
            itemId="a" * 50,
            trigger="t" * 50,
            action="b" * 50,
            srcKind="s" * 50,
            call="yes",
            pct="junk",
            evil="x",
        )
    )
    assert "evil" not in rec and "pct" not in rec
    assert [len(rec[k]) for k in ("reason", "itemId", "trigger", "action", "srcKind")] == [16, 32, 16, 12, 16]
    assert rec["call"] is True
    rec = cleaned(dict(PLAY, pct=1e9, durationMs=float("nan")))
    assert "pct" not in rec and "durationMs" not in rec
    rec = cleaned(dict(PLAY, pct=33.333, reason="a\nb"))
    assert rec["pct"] == 33.33 and rec["reason"] == "ab"


COPY = {
    "type": "copy",
    "action": "failed",
    "user": "bob",
    "item": "Show B — Chapter Two",
    "itemId": "8e95bf26be429df7b3a657c7c6f9f505",
    "how": "original",
    "source": "jellyfin",
    "reason": "stall",
    "detail": "no data for 45 s" + "x" * 300,
    "mb": 211.4,
    "fromMb": 96.5,
    "expectMb": 412.3,
    "durationMs": 905000,
    "rateKbps": 1015,
    "retries": 9,
    "stalls": 2,
    "auto": True,
    "hidden": True,
    "startHidden": False,
    "junk": "dropped",
}


def test_the_health_check_answers_ok() -> None:
    # (the pages time it, same-origin: their Resource Timing needs no Timing-Allow-Origin)
    async def scenario() -> None:
        runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/healthz?c=1")
            assert r.status == 200 and await r.text() == "ok" and "Timing-Allow-Origin" not in r.headers
        await runner.cleanup()

    asyncio.run(scenario())


def test_copy_tickets_are_redacted_from_the_log_and_the_log_file_keeps_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import logging

    f = srv._RedactSecrets()
    r = logging.LogRecord(
        "aiohttp.access", logging.INFO, "", 0, '"GET /copies/file?t=SECRETticket123&from=5 HTTP/1.1" 200', None, None
    )
    f.filter(r)
    assert "SECRETticket123" not in r.getMessage() and "t=[redacted]&from=5" in r.getMessage()
    for key in ("ApiKey", "api_key"):  # Jellyfin's token in an address, its new name and its old one
        r = logging.LogRecord("x", logging.INFO, "", 0, "GET /v?a=1&%s=SECRETtoken1&b=2" % key, None, None)
        f.filter(r)
        assert r.getMessage() == "GET /v?a=1&%s=[redacted]&b=2" % key
    r = logging.LogRecord("x", logging.INFO, "", 0, "GET /emotes.json?at=7", None, None)  # not a ticket
    f.filter(r)
    assert r.getMessage() == "GET /emotes.json?at=7"
    path = str(tmp_path / "new" / "watchparty.log")  # (a first start: its directory is not there yet)
    root = logging.getLogger()
    before = list(root.handlers)
    try:
        srv._log_to_file(path)
        logging.getLogger("watchparty").warning("kept across deploys")
        for h in root.handlers:
            h.flush()
        assert "kept across deploys" in open(path, encoding="utf-8").read()
    finally:
        for h in root.handlers[:]:
            if h not in before:
                root.removeHandler(h)
                h.close()
    srv._log_to_file("")  # off: no handler
    assert root.handlers == before


# ---- what the operator reads after a night: each row's `telemetry <type>` line (docs/telemetry.md) ----

COPYEVENT = {
    "type": "copyevent",
    "user": "bob",
    "item": "Show A — Episode Six",
    "itemId": "54db1488e88e0999677bfeb1f55797f8",
    "action": "deleted",
    "reason": "watched",
    "mb": 385.9,
    "store": "browser",
    "auto": True,
}
COPIES = {
    "type": "copies",
    "user": "bob",
    "deviceId": "TW96aWxsYS81LjAgKE1hY2ludG9zaDsg" * 5 + "MTc4MTgxNDU0MjUxNDU",
    "store": "browser",
    "reason": "start",
    "copies": 3,
    "complete": 2,
    "partials": 1,
    "stales": 0,
    "watchedN": 1,
    "rolls": 0,
    "mb": 1290.5,
    "budgetMb": 20000,
    "usedMb": 1300,
    "quotaMb": 250000,
    "persisted": False,
    "held": "S2E8 Part One:d:414:w;S2E9 Part Two:d:367;S2E10 Part Three:p:120",
    "junk": 1,
}
STORAGE = {
    "type": "storage",
    "user": "alice",
    "deviceId": "wproom-zh7vb93mkajs5v25iwjy",
    "store": "browser",
    "reason": "start",
    "quotaMb": 250000,
    "usedMb": 4600,
    "freeMb": 245400,
    "copiesMb": 4500,
    "budgetMb": 10737,
    "leftMb": 6237,
    "persisted": True,
    "junk": 1,
}
PAGE = {
    "type": "page",
    "user": "bob",
    "deviceId": "wproom-q7e8t2aqeey5u87exbir",
    "build": "000000000000",
    "store": "browser",
    "copiesOn": True,
    "streamOnly": False,
    "ua": "the client's word",
}
JSERROR = {
    "type": "jserror",
    "user": "alice",
    "file": "local-copy.js",
    "line": 1740,
    "col": 12,
    "count": 1,
    "msg": "TypeError: Cannot read properties of null (reading 'rec')",
    "stack": "at download (local-copy.js:1740:12)",
}
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/157.0.0.0 Safari/537.36"
CUTS = "23+19:body:11.3:hn;50+2:connect:0:oex;61+20:body:9.9:r"
GONE = object()

type Check = Callable[[str], bool]


def _starts(x: str) -> Check:
    return lambda line: line.startswith(x)


def _ends(x: str) -> Check:
    return lambda line: line.endswith(x)


def _lacks(x: str) -> Check:
    return lambda line: x not in line


def _is(x: str) -> Check:
    return lambda line: line == x


# (row, what its log line says: a string is in it, else a check; what the stored row holds: GONE = not there)
LOGGED: list[tuple[Mapping[str, object], list[str | Check], Mapping[str, object]]] = [
    (
        COPYSHARE,
        [
            "telemetry copyshare user=bob item=Show A S02E02 Pilot action=stop "
            "reason=low mode=mid ahead=238 rate=1080kbps mb=61.5"
        ],
        {"mb": 61.5},
    ),
    # a start says how deep the stream's bank got, and the start that let the download in
    (
        {k: v for k, v in COPYSHARE.items() if k != "reason"} | {"action": "start", "peakS": 327, "startS": 262},
        ["mb=61.5 peak=327s start=262s"],
        {},
    ),
    (
        {k: v for k, v in COPYSHARE.items() if k != "reason"} | {"action": "start", "peakS": 327},
        [_ends("mb=61.5 peak=327s")],
        {},
    ),
    (
        PLAY,
        [
            "telemetry play user=bob item=Show A S02E02 Pilot src=transcode "
            "reason=downloading trigger=item action=ok after=1840ms",
            _ends("action=ok after=1840ms"),
        ],
        {"itemId": PLAY["itemId"], "call": True},
    ),
    (dict(PLAY, early="media"), [" after=1840ms early=media"], {"early": "media"}),  # ready before the change
    (dict(PLAY, ptsShift=3.63), [" shift=3.63s"], {}),  # how late hls.js put a Jellyfin stream's picture
    (dict(PLAY, ptsShift=0), [" shift=0s"], {}),
    (
        dict(PLAY, action="failed", detail="fragLoadError 500 init"),  # what stopped a stream
        [_starts("telemetry play"), _ends("why='fragLoadError 500 init'")],
        {"detail": "fragLoadError 500 init"},
    ),
    (
        dict(PLAY, audioPick=2, sound=1, soundLang="jpn", sub=4),  # the sound asked for and heard
        [_ends(" asked=2 heard=1/jpn sub=4")],
        {"audioPick": 2, "sound": 1, "soundLang": "jpn", "sub": 4},
    ),
    (
        COPY,  # 2026-11-09: a party copy failing in a viewer's browser left no trace on the server
        [
            _starts("telemetry copy user=bob"),
            "action=failed reason=stall mb=211.4 from=96.5 of=412.3 after=905s",
            "retries=9 stalls=2 auto hidden why='no data for 45 s",
            _lacks("cuts="),
            _lacks("paced"),
            _lacks("waited="),
        ],
        {},
    ),
    (
        # 2026-11-10: 14 and 37 retries, and nothing on why any of them happened
        dict(COPY, action="done", reason=None, detail=None, retries=3, stalls=0, waitMs=9400, paced=True, cuts=CUTS),
        [_ends("retries=3 stalls=0 auto hidden waited=9s paced cuts=" + CUTS)],
        {},
    ),
    (
        # 2026-11-09: a hidden tab saves a copy read from the cache without waiting to be looked at
        dict(COPY, action="done", reason=None, detail=None, how="convert", source="cache", serverCheck=True),
        [_ends("retries=9 stalls=2 auto hidden server-check")],
        {},
    ),
    (
        {
            "type": "copy",
            "user": "bob",
            "item": "Show B — Chapter One",
            "action": "stopped",
            "reason": "stopped",
            "how": "original",
            "source": "jellyfin",
            "mb": 33.6,
            "stopBy": "stream",
        },
        [_starts("telemetry copy user=bob"), _ends(" stop-by=stream")],
        {"stopBy": "stream"},
    ),
    (
        COPYEVENT,
        [
            _is(
                "telemetry copyevent user=bob item=Show A — Episode Six action=deleted reason=watched mb=385.9 "
                "store=browser auto"
            )
        ],
        {"action": "deleted", "mb": 385.9, "store": "browser"},
    ),
    (
        dict(COPYEVENT, action="not-deleted", reason="hand", auto=False, detail="NotAllowedError"),
        ["action=not-deleted reason=hand", "why='NotAllowedError'"],
        {},
    ),
    (
        COPIES,  # what a browser holds, with its device (cut to its end)
        [
            "device=…0MjUxNDU ",
            "copies=3 complete=2 partial=1 stale=0 watched=1 rolls=0 mb=1290.5",
            "budget=20000MB used=1300MB quota=250000MB reason=start held=S2E8 Part One:d:414:w;",
        ],
        {"held": COPIES["held"], "junk": GONE},
    ),
    (
        dict(COPIES, deviceId="wproom-zh7vb93mkajs5v25iwjy"),
        ["device=wproom-zh7vb93mkajs5v25iwjy "],
        {},
    ),  # a room page's own id: whole
    (
        STORAGE,
        [
            _is(
                "telemetry storage user=alice device=wproom-zh7vb93mkajs5v25iwjy store=browser can=250000MB "
                "used=4600MB free=245400MB copies=4500MB limit=10737MB left=6237MB persisted reason=start"
            )
        ],
        {"quotaMb": 250000, "usedMb": 4600, "leftMb": 6237, "junk": GONE},
    ),
    (
        PAGE,  # the user agent is the server's word (the request's header), and an old build says so
        [
            _starts(
                "telemetry page user=bob reason=None device=wproom-q7e8t2aqeey5u87exbir build=000000000000 STALE(server "
            ),
            "store=browser copies ua=",
            "Chrome/157",
        ],
        {"ua": UA},
    ),
    (dict(SAMPLE, ua="x"), [], {"ua": GONE}),  # only a page row carries it
    (
        JSERROR,
        [_starts('telemetry jserror user=alice file=local-copy.js:1740:12 count=1 msg="TypeError')],
        {"line": 1740, "file": "local-copy.js"},
    ),
]


def test_each_row_is_stored_and_its_log_line_says_what_the_night_needs(caplog: pytest.LogCaptureFixture) -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                for row, said, kept in LOGGED:
                    caplog.clear()
                    with caplog.at_level("INFO", logger="watchparty"):
                        r = await s.post(base + "/telemetry", data=json.dumps(row), headers={"User-Agent": UA})
                        assert r.status == 204, await r.text()
                    with open(path, encoding="utf-8") as f:
                        stored = json.loads(f.readlines()[-1])
                    for k, v in kept.items():
                        assert stored.get(k, GONE) == v if v is not GONE else k not in stored, (row["type"], k)
                    lines = [m.getMessage() for m in caplog.records if m.getMessage().startswith("telemetry ")]
                    if said:
                        assert len(lines) == 1, (row, lines)
                        for want in said:
                            ok = want in lines[0] if isinstance(want, str) else want(lines[0])
                            assert ok, (want, lines[0])
            await runner.cleanup()

    asyncio.run(scenario())


# ---- the chat socket's round trip (hub.py pings each socket and times the pong) ----


def test_rtt_pong_matching_and_summary() -> None:
    lat = telemetry.rtt_new()
    p1 = telemetry.rtt_next_ping(lat, 100.0)
    assert telemetry.rtt_note_pong(lat, b"", 100.1) is None  # aiohttp heartbeat pong: not ours
    assert telemetry.rtt_note_pong(lat, p1, 100.040) == 40.0
    assert telemetry.rtt_note_pong(lat, p1, 100.5) is None  # answered once only
    for t0, dt in ((200.0, 0.050), (300.0, 0.030)):
        telemetry.rtt_note_pong(lat, telemetry.rtt_next_ping(lat, t0), t0 + dt)
    assert telemetry.rtt_summary(lat["rtts"]) == {"rttMs": 40.0, "jitterMs": 15.0, "lastMs": 30.0, "n": 3}
    assert telemetry.rtt_summary([]) is None
    one = telemetry.rtt_summary([12.0])
    assert one is not None and one["jitterMs"] is None


def test_rtt_forgets_unanswered_pings() -> None:
    lat = telemetry.rtt_new()
    old = telemetry.rtt_next_ping(lat, 0.0)
    telemetry.rtt_next_ping(lat, telemetry.WS_RTT_PENDING_MAX_S + 1.0)
    assert old not in lat["pending"] and len(lat["pending"]) == 1
