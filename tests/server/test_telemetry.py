"""Telemetry endpoint + sink tests. Style matches test_server.py: real AppRunner on port 0."""

import asyncio
import json
import re
import os
import tempfile

import aiohttp
from aiohttp import web

from watchparty import app as srv
from helpers import default_cfg, scratch_path, serve, start
from watchparty.telemetry import append_telemetry, sanitize_telemetry
from watchparty.app import create_app
from watchparty import settings
from watchparty import telemetry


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


def test_sanitize_passes_known_fields_and_stamps_nothing():
    rec, err = sanitize_telemetry(dict(VALID))
    assert err is None
    assert rec["user"] == "bob" and rec["hint"] == "network-starved"
    assert rec["pos"] == 2292.13 and rec["recovered"] is True
    assert "sv_ts" not in rec and "ip" not in rec  # server stamps those, never the client


def test_sanitize_keeps_since_load_ms():
    # stall-telemetry stamps how long after the src started loading a stall began
    rec, err = sanitize_telemetry(dict(VALID, sinceLoadMs=1234))
    assert err is None and rec["sinceLoadMs"] == 1234


def test_sanitize_keeps_stall_diagnostics():
    # stall-telemetry: phase, what ended it, time paused inside it, buffer shape
    extra = {
        "phase": "startup",
        "endedBy": "playing",
        "pausedMs": 2100,
        "posMoved": 0.4,
        "framesDuring": 12,
        "aheadAtEnd": 6.5,
        "ranges": 2,
        "gapAhead": 0.2,
        "networkState": 2,
        "readyState": 2,
    }
    rec, err = sanitize_telemetry(dict(VALID, **extra))
    assert err is None
    for k, v in extra.items():
        assert rec[k] == v, k
    # the SyncPlay group's state (jellyfin-web pages, until 2026-12-11): dropped
    rec, _ = sanitize_telemetry(dict(VALID, groupState="waiting", groupStates="waiting>playing"))
    assert "groupState" not in rec and "groupStates" not in rec


def test_sanitize_keeps_a_movie_in_pieces():
    # the party room: srcKind "pieces" and the seconds on disk behind it (hereS, call.js reads it too)
    rec, err = sanitize_telemetry(dict(VALID, srcKind="pieces", hereS=340))
    assert err is None
    assert rec["srcKind"] == "pieces" and rec["hereS"] == 340


def test_sanitize_rejects_non_object_and_bad_type():
    assert sanitize_telemetry([1, 2])[0] is None
    assert sanitize_telemetry({"type": "chat"})[0] is None
    assert sanitize_telemetry({})[0] is None


def test_sanitize_drops_unknown_keys_and_strips_ctrl():
    rec, _ = sanitize_telemetry({"type": "stall", "user": "a\nb\x00c", "evil": "x", "__proto__": "y"})
    assert rec["user"] == "abc"
    assert "evil" not in rec and "__proto__" not in rec


def test_sanitize_refuses_src_with_query_string():
    rec, err = sanitize_telemetry({"type": "stall", "src": "http://j/s.mp4?api_key=SECRET"})
    assert rec is None and "query" in err


def test_sanitize_clamps_numbers_and_ignores_junk():
    rec, _ = sanitize_telemetry(
        {"type": "stall", "pos": "12.5", "rtt": "junk", "durationMs": 1e12, "downlink": float("nan")}
    )
    assert rec["pos"] == 12.5
    assert "rtt" not in rec and "durationMs" not in rec and "downlink" not in rec


def test_sanitize_truncates_long_strings():
    rec, _ = sanitize_telemetry({"type": "stall", "item": "x" * 500})
    assert len(rec["item"]) == 120


# ---- append_telemetry rotation ----


def test_append_rotates_once_at_cap(monkeypatch):
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "telemetry.jsonl")
        monkeypatch.setattr(telemetry, "TELEMETRY_MAX_BYTES", 100)
        append_telemetry(path, {"a": "x" * 120})
        append_telemetry(path, {"b": 1})  # first is over cap -> rotates
        assert os.path.exists(path + ".1")
        with open(path) as f:
            rows = [json.loads(line) for line in f]
        assert rows == [{"b": 1}]


# ---- endpoint ----


async def _start(telemetry_path):
    app = create_app(
        default_cfg(), os.path.join(os.path.dirname(telemetry_path), "config.json"), "", telemetry_path=telemetry_path
    )
    return await serve(app)


def test_a_beacon_cut_off_mid_body_is_not_a_500(caplog):
    async def scenario():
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


def test_access_log_leaves_out_passing_health_checks(caplog):
    async def scenario():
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


def test_post_accepts_beacon_content_type_and_writes_row():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                # sendBeacon(url, string) arrives as text/plain -- must be accepted
                r = await s.post(base + "/telemetry", data=json.dumps(VALID), headers={"Content-Type": "text/plain"})
                assert r.status == 204
                assert "Access-Control-Allow-Origin" not in r.headers  # only this server's own pages send it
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
                assert (await s.post(base + "/telemetry", data=json.dumps({"type": "nope"}))).status == 400
                big = json.dumps({"type": "stall", "item": "x" * 9000})
                assert (await s.post(base + "/telemetry", data=big)).status == 413
            assert not os.path.exists(path)  # nothing written for any of them
            await runner.cleanup()

    asyncio.run(scenario())


def test_rate_limit_429_after_burst(monkeypatch):
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            monkeypatch.setattr(telemetry, "TELEMETRY_RATE_PER_MIN", 3)
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            async with aiohttp.ClientSession() as s:
                for _ in range(3):
                    assert (await s.post(base + "/telemetry", data=json.dumps(VALID))).status == 204
                assert (await s.post(base + "/telemetry", data=json.dumps(VALID))).status == 429
            with open(path) as f:
                assert len(f.readlines()) == 3
            await runner.cleanup()

    asyncio.run(scenario())


def test_unwritable_sink_still_204_and_warns_once(caplog):
    async def scenario():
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


def test_the_script_is_served_no_cache():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            runner, base = await _start(os.path.join(d, "t.jsonl"))
            async with aiohttp.ClientSession() as s:
                r = await s.get(base + "/stall-telemetry.js")
                assert r.status == 200 and "no-cache" in r.headers.get("Cache-Control", "")
                body = await r.text()
                assert "bufferAhead" in body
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


def test_sanitize_accepts_sample_type_with_delivery_fields():
    rec, err = sanitize_telemetry(dict(SAMPLE))
    assert err is None
    assert rec["type"] == "sample"
    assert rec["ahead"] == 52.6 and rec["rate"] == 20.83 and rec["sinceLastMs"] == 20011
    assert rec["paused"] is False and rec["seeked"] is True
    assert rec["readyState"] == 4 and rec["droppedFrames"] == 3 and rec["totalFrames"] == 28000


def test_sanitize_rejects_server_only_net_type_from_clients():
    rec, err = sanitize_telemetry({"type": "net", "peer": "desktop", "txB": 1})
    assert rec is None and err == "bad type"


# ---- net sampler (server-side wire truth) pure parts ----

TS_STATUS = json.dumps(
    {
        "Peer": {
            "k1": {"HostName": "desktop", "TxBytes": 1000000, "RxBytes": 5000},
            "k2": {"HostName": "laptop", "TxBytes": 200, "RxBytes": 100},
            "k3": {"HostName": "idle", "TxBytes": 0, "RxBytes": 0},
        }
    }
)


def _counters(peers):
    return {name: (p["tx"], p["rx"]) for name, p in peers.items()}


def test_parse_ts_peers_maps_hostname_to_counters():
    got = _counters(telemetry.parse_ts_peers(TS_STATUS))
    assert got == {"desktop": (1000000, 5000), "laptop": (200, 100), "idle": (0, 0)}


def test_parse_ts_peers_tolerates_empty_and_missing_fields():
    assert telemetry.parse_ts_peers(json.dumps({})) == {}
    got = telemetry.parse_ts_peers(json.dumps({"Peer": {"k": {"HostName": "x"}}}))
    assert _counters(got) == {"x": (0, 0)}


def _c(tx, rx):
    return {"tx": tx, "rx": rx}


def test_net_deltas_rates_floor_reset_and_baseline():
    prev = {"desktop": _c(1000, 100), "laptop": _c(5000, 0), "reset": _c(9000, 0)}
    cur = {"desktop": _c(2049000, 4196), "laptop": _c(5100, 50), "reset": _c(500, 0), "newpeer": _c(777777, 0)}
    recs = telemetry.net_deltas(prev, cur, 20.0, floor_bytes=65536)
    # laptop under floor; reset went backwards (tailscaled restart); newpeer no baseline
    assert [r["peer"] for r in recs] == ["desktop"]
    r = recs[0]
    assert r["type"] == "net"
    assert r["txB"] == 2048000 and r["rxB"] == 4096
    assert r["txBps"] == 102400 and r["rxBps"] == 204.8 and r["dtS"] == 20


def test_net_deltas_zero_dt_emits_nothing():
    assert telemetry.net_deltas({"a": _c(0, 0)}, {"a": _c(10**7, 0)}, 0) == []


def test_net_sample_once_baselines_then_emits_with_sv_ts():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            outs = [
                json.dumps({"Peer": {"k": {"HostName": "desktop", "TxBytes": 0, "RxBytes": 0}}}),
                json.dumps({"Peer": {"k": {"HostName": "desktop", "TxBytes": 2097152, "RxBytes": 0}}}),
                json.dumps({"Peer": {"k": {"HostName": "desktop", "TxBytes": 4194304, "RxBytes": 0}}}),
            ]
            calls = {"n": 0}

            async def fake_status():
                out = outs[calls["n"]]
                calls["n"] += 1
                return out

            state = {"prev": None, "prev_t": 0.0}
            n1 = await telemetry.net_sample_once(state, fake_status, path, now=1000.0)
            n2 = await telemetry.net_sample_once(state, fake_status, path, now=1020.0)
            # a stale baseline (idle gap since prev) must re-baseline, not emit a giant delta
            n3 = await telemetry.net_sample_once(
                state, fake_status, path, now=1020.0 + telemetry.NET_BASELINE_MAX_S + 1
            )
            assert (n1, n2, n3) == (0, 1, 0)
            with open(path) as f:
                rows = [json.loads(line) for line in f]
            assert len(rows) == 1
            assert rows[0]["peer"] == "desktop" and rows[0]["txB"] == 2097152
            assert rows[0]["txBps"] == 104857.6 and isinstance(rows[0]["sv_ts"], int)

    asyncio.run(scenario())


def test_parse_proof_name_extracts_port_and_token():
    assert telemetry.parse_proof_name("sameuserproof-60764-b39bb189982ed1730538") == (60764, "b39bb189982ed1730538")
    assert telemetry.parse_proof_name("sameuserproof-abc-x") is None
    assert telemetry.parse_proof_name("sameuserproof-60764-") is None
    assert telemetry.parse_proof_name("otherfile-60764-tok") is None


def test_proof_path_falls_back_to_python_glob_without_zsh(monkeypatch):
    # In the container there is no /bin/zsh; a bind-mounted proof must still be found.
    async def no_zsh(*a, **k):
        raise FileNotFoundError("/bin/zsh")

    with tempfile.TemporaryDirectory() as d:
        open(os.path.join(d, "sameuserproof-49169-tok123"), "w").close()
        monkeypatch.setattr(telemetry, "TS_PROOF_GLOB", os.path.join(d, "sameuserproof-*"))
        monkeypatch.setattr(asyncio, "create_subprocess_exec", no_zsh)
        got = asyncio.run(telemetry._zsh_proof_path())
        assert os.path.basename(got) == "sameuserproof-49169-tok123"
        monkeypatch.setattr(telemetry, "TS_PROOF_GLOB", os.path.join(d, "nothing-*"))
        assert asyncio.run(telemetry._zsh_proof_path()) is None


def test_net_sampler_is_a_setting_read_each_pass(monkeypatch):
    # config netSampler (/admin -> Advanced, off by default): off, a pass runs and asks nothing (and drops
    # its baseline, so turning it on again doesn't emit a giant delta); on, it asks Tailscale
    asked = []

    async def status():
        asked.append(1)
        return "{}"

    monkeypatch.setattr(telemetry, "_run_tailscale_status", status)
    room = type("Room", (), {"clients": {"someone"}})()
    app = {
        "config": {"netSampler": False},
        "hub": type("Hub", (), {"rooms": {"room:r1": room}})(),
        "telemetry_path": "",
    }
    state = {"prev": {"peer": (1, 1)}, "prev_t": 0.0}
    asyncio.run(telemetry._net_pass(app, state))
    assert asked == [] and state["prev"] is None
    app["config"]["netSampler"] = True
    asyncio.run(telemetry._net_pass(app, state))
    assert asked == [1]
    room.clients = set()  # (nobody in a room: nothing asked either)
    asyncio.run(telemetry._net_pass(app, state))
    assert asked == [1]


def test_where_tailscale_is_comes_from_the_settings(monkeypatch):
    keep = (telemetry.TAILSCALE_BIN, telemetry.TS_PROOF_GLOB, telemetry.TS_LOCALAPI_HOST)
    try:
        telemetry.set_tailscale({}, container=False)  # natively: the macOS app's places
        assert telemetry.TS_LOCALAPI_HOST == "127.0.0.1" and "io.tailscale.ipn.macos" in telemetry.TS_PROOF_GLOB
        assert not telemetry.TS_PROOF_GLOB.startswith("~")
        telemetry.set_tailscale({"tailscaleBin": "", "tailscaleProofGlob": ""}, container=True)
        assert (telemetry.TS_PROOF_GLOB, telemetry.TS_LOCALAPI_HOST) == (
            "/tailscale/sameuserproof-*",
            "host.docker.internal",
        )
        telemetry.set_tailscale(
            {"tailscaleBin": "/usr/bin/tailscale", "tailscaleProofGlob": "/x/proof-*", "tailscaleApiHost": "10.0.0.2"},
            container=True,
        )
        assert (telemetry.TAILSCALE_BIN, telemetry.TS_PROOF_GLOB, telemetry.TS_LOCALAPI_HOST) == (
            "/usr/bin/tailscale",
            "/x/proof-*",
            "10.0.0.2",
        )
    finally:
        telemetry.TAILSCALE_BIN, telemetry.TS_PROOF_GLOB, telemetry.TS_LOCALAPI_HOST = keep


def test_the_jellyfin_pages_row_types_are_refused():
    # abr-lite.js's quality decisions and the overlay's SyncPlay rejoins went with the jellyfin-web pages
    for row in ({"type": "abr", "action": "down", "fromKbps": 120000}, {"type": "syncplay", "action": "synced"}):
        rec, err = sanitize_telemetry(row)
        assert rec is None and err
    rec, _ = sanitize_telemetry({"type": "copyshare", "syncplay": True, "restoreAuto": False, "tte": 3})
    assert rec == {"type": "copyshare"}


def test_sanitize_startup_trace_keeps_valid_marks_only():
    rec, err = sanitize_telemetry(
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
    assert err is None
    assert rec["type"] == "startup" and rec["trigger"] == "NextItem"
    assert rec["res"] == "pbinfo@310+95;seg@2040+310"
    assert rec["marks"] == {"pbinfo_s": 310, "ready_e": 8900, "vplay_u": 9120, "str": 12}


def test_sanitize_startup_caps_marks_and_ignores_marks_elsewhere():
    rec, _ = sanitize_telemetry({"type": "startup", "marks": {"m%d" % i: i for i in range(100)}})
    assert len(rec["marks"]) == telemetry._MARKS_MAX
    rec, _ = sanitize_telemetry({"type": "stall", "marks": {"a": 1}})
    assert "marks" not in rec
    rec, _ = sanitize_telemetry({"type": "startup", "marks": [1, 2]})
    assert "marks" not in rec


def test_absurd_numbers_are_dropped_not_a_500():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            body = '{"type":"sample","ahead":1' + "0" * 400 + ',"pos":12.5}'
            async with aiohttp.ClientSession() as s:
                r = await s.post(base + "/telemetry", data=body, headers={"Content-Type": "text/plain"})
                assert r.status == 204
            with open(path) as f:
                row = json.loads(f.readline())
            assert "ahead" not in row and row["pos"] == 12.5
            await runner.cleanup()

    asyncio.run(scenario())
    rec, err = sanitize_telemetry({"type": "startup", "marks": {"vplay": 10**400}})
    assert err is None and rec["marks"] == {}


def test_an_app_without_a_telemetry_path_writes_nothing():
    # Tests (and any embedder) used to fall back to the repo's own telemetry.jsonl.
    async def scenario():
        root = settings.TELEMETRY_PATH
        before = os.path.getsize(root) if os.path.exists(root) else None
        app = create_app(default_cfg(), os.path.join(tempfile.mkdtemp(), "config.json"), "")
        assert app["telemetry_path"] is None
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(base + "/telemetry", data=json.dumps(VALID), headers={"Content-Type": "text/plain"})
            assert r.status == 204
        app["hub"].calllog.joined("G", "Alice", False, True, 1)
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


def test_sanitize_accepts_copyshare_record():
    rec, err = sanitize_telemetry(dict(COPYSHARE))
    assert err is None
    assert rec == COPYSHARE
    rec, _ = sanitize_telemetry(dict(COPYSHARE, mode="x" * 50))
    assert len(rec["mode"]) == 8


def test_copyshare_is_stored_and_logged(caplog):
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    r = await s.post(base + "/telemetry", data=json.dumps(COPYSHARE))
                    assert r.status == 204
            with open(path) as f:
                row = json.loads(f.readline())
            assert row["type"] == "copyshare" and row["mb"] == 61.5
            assert any(
                "telemetry copyshare user=bob item=Show A S02E02 Pilot action=stop "
                "reason=low mode=mid ahead=238 rate=1080kbps mb=61.5" in rec.getMessage()
                for rec in caplog.records
            )
            await runner.cleanup()

    asyncio.run(scenario())


def test_copyshare_start_logs_the_bank_depth(caplog):
    """A start says how deep the stream's bank got and the start that let the download in (shareDepth)."""
    start = dict(COPYSHARE, action="start", reason=None, peakS=327, startS=262)
    del start["reason"]
    rec, err = sanitize_telemetry(dict(start))
    assert err is None and rec["peakS"] == 327 and rec["startS"] == 262

    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            runner, base = await _start(os.path.join(d, "t.jsonl"))
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    r = await s.post(base + "/telemetry", data=json.dumps(start))
                    assert r.status == 204
            assert any("mb=61.5 peak=327s start=262s" in r.getMessage() for r in caplog.records)
            caplog.clear()
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    r = await s.post(base + "/telemetry", data=json.dumps(dict(start, startS=None)))
                    assert r.status == 204
            line = next(r.getMessage() for r in caplog.records if "telemetry copyshare" in r.getMessage())
            assert line.endswith("mb=61.5 peak=327s"), line
            await runner.cleanup()

    asyncio.run(scenario())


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


def test_sanitize_accepts_play_record():
    rec, err = sanitize_telemetry(dict(PLAY))
    assert err is None
    assert rec == PLAY


def test_play_row_is_capped_and_cleaned():
    rec, err = sanitize_telemetry(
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
    assert err is None and "evil" not in rec and "pct" not in rec
    assert [len(rec[k]) for k in ("reason", "itemId", "trigger", "action", "srcKind")] == [16, 32, 16, 12, 16]
    assert rec["call"] is True
    rec, _ = sanitize_telemetry(dict(PLAY, pct=1e9, durationMs=float("nan")))
    assert "pct" not in rec and "durationMs" not in rec
    rec, _ = sanitize_telemetry(dict(PLAY, pct=33.333, reason="a\nb"))
    assert rec["pct"] == 33.33 and rec["reason"] == "ab"


def test_play_row_keeps_the_stream_shift_and_logs_it(caplog):
    # how late hls.js put a Jellyfin stream's picture (room.js farSeek), and the reloads it leads to
    rec, err = sanitize_telemetry(dict(PLAY, ptsShift=3.63, action="far-seek", trigger="not-ready"))
    assert err is None and rec["ptsShift"] == 3.63 and rec["action"] == "far-seek" and rec["trigger"] == "not-ready"
    rec, _ = sanitize_telemetry(dict(PLAY, ptsShift=-1.4))
    assert rec["ptsShift"] == -1.4
    rec, _ = sanitize_telemetry(dict(PLAY, ptsShift="late"))
    assert "ptsShift" not in rec

    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            app = create_app(default_cfg(), os.path.join(d, "config.json"), "", telemetry_path=os.path.join(d, "t"))
            runner, base = await serve(app)
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    for shift in (3.63, 0):
                        r = await s.post(base + "/telemetry", data=json.dumps(dict(PLAY, ptsShift=shift)))
                        assert r.status == 204
            lines = [r.getMessage() for r in caplog.records if "telemetry play" in r.getMessage()]
            assert [" shift=3.63s" in x for x in lines] == [True, False] and " shift=0s" in lines[1]
            await runner.cleanup()

    asyncio.run(scenario())


def test_every_play_reason_fits_the_cap():
    reasons = (
        "not-ready burned-subs other-audio off streaming-only play-off not-listed queued deleted-here gave-up "
        "downloading partial stale unreadable as-is slot-busy slot-error no-cache not-converted roll-busy "
        "error past-converted pieces-failed copy-failed source-changed"
    ).split()
    for r in reasons:
        rec, _ = sanitize_telemetry(dict(PLAY, reason=r))
        assert rec["reason"] == r


def test_play_row_is_stored_and_logged(caplog):
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            app = create_app(default_cfg(), os.path.join(d, "config.json"), "", telemetry_path=path)
            runner, base = await serve(app)
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    r = await s.post(base + "/telemetry", data=json.dumps(PLAY))
                    assert r.status == 204
            with open(path) as f:
                row = json.loads(f.readline())
            assert row["type"] == "play" and row["itemId"] == PLAY["itemId"] and row["call"] is True
            assert any(
                "telemetry play user=bob item=Show A S02E02 Pilot src=transcode "
                "reason=downloading trigger=item action=ok after=1840ms" in rec.getMessage()
                for rec in caplog.records
            )
            await runner.cleanup()

    asyncio.run(scenario())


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


def test_a_copy_row_is_kept_and_logged_with_why(caplog):
    # 2026-11-09: a party copy failing in a viewer's browser left no trace on the server
    rec, err = sanitize_telemetry(dict(COPY))
    assert err is None and "junk" not in rec
    assert (rec["how"], rec["source"], rec["fromMb"], rec["expectMb"], rec["retries"], rec["stalls"], rec["auto"]) == (
        "original",
        "jellyfin",
        96.5,
        412.3,
        9,
        2,
        True,
    )
    assert len(rec["detail"]) == 160

    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            app = create_app(
                default_cfg(), os.path.join(d, "config.json"), "", telemetry_path=os.path.join(d, "t.jsonl")
            )
            runner, base = await serve(app)
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    r = await s.post(base + "/telemetry", data=json.dumps(COPY))
                    assert r.status == 204
            await runner.cleanup()

    asyncio.run(scenario())
    line = [r.getMessage() for r in caplog.records if r.getMessage().startswith("telemetry copy")][0]
    assert "user=bob" in line and "action=failed reason=stall mb=211.4 from=96.5 of=412.3 after=905s" in line
    assert "retries=9 stalls=2 auto hidden why='no data for 45 s" in line


def test_a_copy_row_says_what_ended_each_attempt(caplog):
    # 2026-11-10: 14 and 37 retries, and nothing on why any of them happened
    cut = dict(
        COPY,
        action="done",
        reason=None,
        detail=None,
        retries=3,
        stalls=0,
        waitMs=9400,
        paced=True,
        proto="h2",
        cuts="23+19:body:11.3:hn;50+2:connect:0:oex;61+20:body:9.9:r",
    )
    rec, err = sanitize_telemetry(dict(cut))
    assert err is None
    assert (rec["cuts"], rec["proto"], rec["waitMs"], rec["paced"]) == (cut["cuts"], "h2", 9400, True)
    assert len(sanitize_telemetry(dict(cut, cuts="1+1:body:0:;" * 400))[0]["cuts"]) == 1500
    assert "cuts" not in sanitize_telemetry(dict(COPY))[0] and "paced" not in sanitize_telemetry(dict(COPY))[0]

    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            app = create_app(
                default_cfg(), os.path.join(d, "config.json"), "", telemetry_path=os.path.join(d, "t.jsonl")
            )
            runner, base = await serve(app)
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    assert (await s.post(base + "/telemetry", data=json.dumps(cut))).status == 204
                    assert (await s.post(base + "/telemetry", data=json.dumps(COPY))).status == 204
            await runner.cleanup()

    asyncio.run(scenario())
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("telemetry copy")]
    assert lines[0].endswith("retries=3 stalls=0 auto hidden waited=9s paced cuts=" + cut["cuts"])
    assert "cuts=" not in lines[1] and "paced" not in lines[1] and "waited=" not in lines[1]


def test_a_sample_says_which_connection_its_probe_rode():
    assert sanitize_telemetry(dict(SAMPLE, probeConn="n"))[0]["probeConn"] == "n"
    assert sanitize_telemetry(dict(SAMPLE, probeConn="new one"))[0]["probeConn"] == "ne"
    assert "probeConn" not in sanitize_telemetry(dict(SAMPLE))[0]


def test_the_health_check_answers_ok():
    # (the pages time it, same-origin: their Resource Timing needs no Timing-Allow-Origin)
    async def scenario():
        runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/healthz?c=1")
            assert r.status == 200 and await r.text() == "ok" and "Timing-Allow-Origin" not in r.headers
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_copy_saved_on_the_servers_word_says_so(caplog):
    # 2026-11-09: a hidden tab saves a copy read from the cache without waiting to be looked at
    done = dict(COPY, action="done", reason=None, detail=None, how="convert", source="cache", serverCheck=True)
    rec, err = sanitize_telemetry(dict(done))
    assert err is None and rec["serverCheck"] is True
    assert "serverCheck" not in sanitize_telemetry(dict(COPY))[0]

    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            app = create_app(
                default_cfg(), os.path.join(d, "config.json"), "", telemetry_path=os.path.join(d, "t.jsonl")
            )
            runner, base = await serve(app)
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    assert (await s.post(base + "/telemetry", data=json.dumps(done))).status == 204
            await runner.cleanup()

    asyncio.run(scenario())
    line = [r.getMessage() for r in caplog.records if r.getMessage().startswith("telemetry copy")][0]
    assert line.endswith("retries=9 stalls=2 auto hidden server-check")


def test_copy_tickets_are_redacted_from_the_log_and_the_log_file_keeps_it(tmp_path, monkeypatch):
    import logging

    f = srv._RedactSecrets()
    r = logging.LogRecord(
        "aiohttp.access", logging.INFO, "", 0, '"GET /copies/file?t=SECRETticket123&from=5 HTTP/1.1" 200', None, None
    )
    f.filter(r)
    assert "SECRETticket123" not in r.getMessage() and "t=[redacted]&from=5" in r.getMessage()
    r = logging.LogRecord("x", logging.INFO, "", 0, "GET /emotes.json?at=7", None, None)  # not a ticket
    f.filter(r)
    assert r.getMessage() == "GET /emotes.json?at=7"
    path = str(tmp_path / "watchparty.log")
    root = logging.getLogger()
    before = list(root.handlers)
    try:
        srv._log_to_file(path)
        logging.getLogger("watchparty").warning("kept across deploys")
        for h in root.handlers:
            h.flush()
        assert "kept across deploys" in open(path).read()
    finally:
        for h in root.handlers[:]:
            if h not in before:
                root.removeHandler(h)
                h.close()
    srv._log_to_file("")  # off: no handler
    assert root.handlers == before


# ---- 2026-11-11: what the 11-10 night couldn't answer (deletes, what a browser holds, which
# browser, why a download stopped, which sound played, script errors) ----


def _post_rows(caplog, rows, headers=None):
    """POST each row; -> (stored rows, log messages)."""

    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            runner, base = await _start(path)
            with caplog.at_level("INFO", logger="watchparty"):
                async with aiohttp.ClientSession() as s:
                    for row in rows:
                        r = await s.post(base + "/telemetry", data=json.dumps(row), headers=headers or {})
                        assert r.status == 204, await r.text()
            with open(path) as f:
                stored = [json.loads(ln) for ln in f]
            await runner.cleanup()
            return stored, [rec.getMessage() for rec in caplog.records]

    return asyncio.run(scenario())


def test_a_deleted_copy_is_kept_and_logged(caplog):
    row = {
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
    stored, msgs = _post_rows(
        caplog, [row, dict(row, action="not-deleted", reason="hand", auto=False, detail="NotAllowedError")]
    )
    assert stored[0]["action"] == "deleted" and stored[0]["mb"] == 385.9 and stored[0]["store"] == "browser"
    assert (
        "telemetry copyevent user=bob item=Show A — Episode Six action=deleted reason=watched mb=385.9 "
        "store=browser auto" in msgs
    )
    assert any("action=not-deleted reason=hand" in m and "why='NotAllowedError'" in m for m in msgs)


def test_what_a_browser_holds_is_logged_with_its_device(caplog):
    dev = "TW96aWxsYS81LjAgKE1hY2ludG9zaDsg" * 5 + "MTc4MTgxNDU0MjUxNDU"
    row = {
        "type": "copies",
        "user": "bob",
        "deviceId": dev,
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
    stored, msgs = _post_rows(caplog, [row])
    assert stored[0]["held"].startswith("S2E8 Part One:d:414:w") and "junk" not in stored[0]
    line = [m for m in msgs if m.startswith("telemetry copies")][0]
    assert "device=…0MjUxNDU " in line and "copies=3 complete=2 partial=1 stale=0 watched=1 rolls=0 mb=1290.5" in line
    assert "budget=20000MB used=1300MB quota=250000MB reason=start held=S2E8 Part One:d:414:w;" in line
    stored, msgs = _post_rows(caplog, [dict(row, deviceId="wproom-zh7vb93mkajs5v25iwjy")])
    assert any("device=wproom-zh7vb93mkajs5v25iwjy " in m for m in msgs)  # a room page's own id: whole


def test_the_storage_a_browser_can_use_and_has_used_is_logged(caplog):
    row = {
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
    stored, msgs = _post_rows(caplog, [row])
    assert (stored[0]["quotaMb"], stored[0]["usedMb"], stored[0]["leftMb"]) == (
        250000,
        4600,
        6237,
    ) and "junk" not in stored[0]
    assert (
        "telemetry storage user=alice device=wproom-zh7vb93mkajs5v25iwjy store=browser can=250000MB used=4600MB "
        "free=245400MB copies=4500MB limit=10737MB left=6237MB persisted reason=start" in msgs
    )


def test_a_page_row_gets_the_servers_user_agent_and_says_when_its_build_is_old(caplog):
    ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/157.0.0.0 Safari/537.36"
    row = {
        "type": "page",
        "user": "bob",
        "deviceId": "wproom-q7e8t2aqeey5u87exbir",
        "build": "000000000000",
        "store": "browser",
        "copiesOn": True,
        "streamOnly": False,
        "ua": "the client's word",
    }
    stored, msgs = _post_rows(caplog, [row, dict(row, type="sample", ua="x")], headers={"User-Agent": ua})
    assert stored[0]["ua"] == ua and "ua" not in stored[1]  # only the server says it, and only here
    line = [m for m in msgs if m.startswith("telemetry page")][0]
    assert line.startswith(
        "telemetry page user=bob reason=None device=wproom-q7e8t2aqeey5u87exbir build=000000000000 STALE(server "
    )
    assert "store=browser copies ua=" in line and "Chrome/157" in line


def test_a_script_error_is_kept_and_logged(caplog):
    row = {
        "type": "jserror",
        "user": "alice",
        "file": "local-copy.js",
        "line": 1740,
        "col": 12,
        "count": 1,
        "msg": "TypeError: Cannot read properties of null (reading 'rec')",
        "stack": "at download (local-copy.js:1740:12)",
    }
    stored, msgs = _post_rows(caplog, [row, dict(row, msg="m" * 500, stack="s" * 900, file="f" * 90)])
    assert stored[0]["line"] == 1740 and stored[0]["file"] == "local-copy.js"
    assert (len(stored[1]["msg"]), len(stored[1]["stack"]), len(stored[1]["file"])) == (200, 600, 40)
    assert any(
        m.startswith('telemetry jserror user=alice file=local-copy.js:1740:12 count=1 msg="TypeError') for m in msgs
    )


def test_a_play_row_says_what_stopped_a_stream(caplog):
    stored, msgs = _post_rows(caplog, [dict(PLAY, action="failed", detail="fragLoadError 500 init")])
    assert stored[0]["detail"] == "fragLoadError 500 init"
    assert any(m.startswith("telemetry play") and m.endswith("why='fragLoadError 500 init'") for m in msgs)


def test_a_play_row_says_the_sound_asked_for_and_heard(caplog):
    stored, msgs = _post_rows(
        caplog, [dict(PLAY, audioPick=2, sound=1, soundLang="jpn", sub=4), dict(PLAY, trigger="join")]
    )
    assert (stored[0]["audioPick"], stored[0]["sound"], stored[0]["soundLang"], stored[0]["sub"]) == (2, 1, "jpn", 4)
    lines = [m for m in msgs if m.startswith("telemetry play")]
    assert lines[0].endswith(" asked=2 heard=1/jpn sub=4") and lines[1].endswith("action=ok after=1840ms")


def test_a_copy_row_says_what_stopped_it(caplog):
    row = {
        "type": "copy",
        "user": "bob",
        "item": "Show B — Chapter One",
        "action": "stopped",
        "reason": "stopped",
        "how": "original",
        "source": "jellyfin",
        "mb": 33.6,
        "stopBy": "stream",
    }
    stored, msgs = _post_rows(caplog, [row])
    assert stored[0]["stopBy"] == "stream"
    assert any(m.startswith("telemetry copy user=bob") and m.endswith(" stop-by=stream") for m in msgs)
