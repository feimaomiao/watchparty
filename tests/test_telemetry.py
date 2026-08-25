"""Telemetry endpoint + sink tests. Style matches test_server.py: real AppRunner on port 0."""
import asyncio, json, os, tempfile

import aiohttp
from aiohttp import web

import config as cfgmod
import watchparty_server as srv
from watchparty_server import (append_telemetry, create_app, sanitize_telemetry)


VALID = {"type": "stall", "ts": "2026-08-24T19:08:32Z", "user": "bob",
         "item": "Something's Rotten in Redmund", "src": "http://j/Videos/1/stream.mp4",
         "srcKind": "progressive", "pos": 2292.13, "aheadAtStall": 0.1,
         "ingestRate": 0.42, "durationMs": 8300, "recovered": True,
         "sinceSeekMs": None, "hint": "network-starved", "downlink": 1.4, "rtt": 210,
         "effectiveType": "4g"}


# ---- sanitize_telemetry (pure) ----

def test_sanitize_passes_known_fields_and_stamps_nothing():
    rec, err = sanitize_telemetry(dict(VALID))
    assert err is None
    assert rec["user"] == "bob" and rec["hint"] == "network-starved"
    assert rec["pos"] == 2292.13 and rec["recovered"] is True
    assert "sv_ts" not in rec and "ip" not in rec   # server stamps those, never the client


def test_sanitize_rejects_non_object_and_bad_type():
    assert sanitize_telemetry([1, 2])[0] is None
    assert sanitize_telemetry({"type": "chat"})[0] is None
    assert sanitize_telemetry({})[0] is None


def test_sanitize_drops_unknown_keys_and_strips_ctrl():
    rec, _ = sanitize_telemetry({"type": "stall", "user": "a\nb\x00c", "evil": "x",
                                 "__proto__": "y"})
    assert rec["user"] == "abc"
    assert "evil" not in rec and "__proto__" not in rec


def test_sanitize_refuses_src_with_query_string():
    rec, err = sanitize_telemetry({"type": "stall", "src": "http://j/s.mp4?api_key=SECRET"})
    assert rec is None and "query" in err


def test_sanitize_clamps_numbers_and_ignores_junk():
    rec, _ = sanitize_telemetry({"type": "stall", "pos": "12.5", "rtt": "junk",
                                 "durationMs": 1e12, "downlink": float("nan")})
    assert rec["pos"] == 12.5
    assert "rtt" not in rec and "durationMs" not in rec and "downlink" not in rec


def test_sanitize_truncates_long_strings():
    rec, _ = sanitize_telemetry({"type": "stall", "item": "x" * 500})
    assert len(rec["item"]) == 120


# ---- append_telemetry rotation ----

def test_append_rotates_once_at_cap(monkeypatch):
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "telemetry.jsonl")
        monkeypatch.setattr(srv, "TELEMETRY_MAX_BYTES", 100)
        append_telemetry(path, {"a": "x" * 120})
        append_telemetry(path, {"b": 1})          # first is over cap -> rotates
        assert os.path.exists(path + ".1")
        with open(path) as f:
            rows = [json.loads(line) for line in f]
        assert rows == [{"b": 1}]


# ---- endpoint ----

async def _start(telemetry_path):
    cfg = cfgmod.validate_config({})[0]
    app = create_app(cfg, os.path.join(os.path.dirname(telemetry_path), "config.json"),
                     "", telemetry_path=telemetry_path)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = runner.addresses[0][1]
    return runner, f"http://127.0.0.1:{port}"


def test_post_accepts_beacon_content_type_and_writes_row():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                # sendBeacon(url, string) arrives as text/plain -- must be accepted
                r = await s.post(base + "/telemetry", data=json.dumps(VALID),
                                 headers={"Content-Type": "text/plain"})
                assert r.status == 204
                assert r.headers["Access-Control-Allow-Origin"] == "*"
            with open(path) as f:
                row = json.loads(f.readline())
            assert row["user"] == "bob" and row["type"] == "stall"
            assert isinstance(row["sv_ts"], int) and "ip" in row
            await runner.cleanup()
    asyncio.run(scenario())


def test_post_rejects_junk_oversize_and_bad_type():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                assert (await s.post(base + "/telemetry", data=b"not json")).status == 400
                assert (await s.post(base + "/telemetry",
                                     data=json.dumps({"type": "nope"}))).status == 400
                big = json.dumps({"type": "stall", "item": "x" * 9000})
                assert (await s.post(base + "/telemetry", data=big)).status == 413
            assert not os.path.exists(path)   # nothing written for any of them
            await runner.cleanup()
    asyncio.run(scenario())


def test_rate_limit_429_after_burst(monkeypatch):
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            monkeypatch.setattr(srv, "TELEMETRY_RATE_PER_MIN", 3)
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                for _ in range(3):
                    assert (await s.post(base + "/telemetry",
                                         data=json.dumps(VALID))).status == 204
                assert (await s.post(base + "/telemetry",
                                     data=json.dumps(VALID))).status == 429
            with open(path) as f:
                assert len(f.readlines()) == 3
            await runner.cleanup()
    asyncio.run(scenario())


def test_unwritable_sink_still_204_and_warns_once(caplog):
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "nosuchdir", "t.jsonl")   # parent missing -> OSError
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                for _ in range(2):
                    assert (await s.post(base + "/telemetry",
                                         data=json.dumps(VALID))).status == 204
            warns = [r for r in caplog.records if "cannot write telemetry" in r.message]
            assert len(warns) == 1   # transition-warn, not per event (profiles pattern)
            await runner.cleanup()
    asyncio.run(scenario())


def test_asset_and_options_routes():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            runner, base = await _start(os.path.join(d, "t.jsonl"))
            async with aiohttp.ClientSession() as s:
                r = await s.get(base + "/stall-telemetry.js")
                assert r.status == 200 and "no-cache" in r.headers.get("Cache-Control", "")
                body = await r.text()
                assert "bufferAhead" in body
                o = await s.options(base + "/telemetry")
                assert o.status == 204
                assert o.headers["Access-Control-Allow-Origin"] == "*"
            await runner.cleanup()
    asyncio.run(scenario())
