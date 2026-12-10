"""/live.json + the live view it serves. Style matches test_telemetry.py: pure helpers
first, then a real AppRunner on port 0 with an injected Jellyfin admin-token verifier."""

import asyncio
import json
import os
import tempfile

import aiohttp

from helpers import default_cfg, serve
from watchparty.app import create_app
from watchparty.telemetry import live_active, live_note, live_snapshot, parse_ts_peers, peer_rates, sanitize_telemetry
from watchparty.chat import hub
from watchparty import telemetry


SAMPLE = {
    "type": "sample",
    "ts": "2026-09-04T05:50:49Z",
    "user": "alice",
    "deviceId": "dev-laptop",
    "item": "Red Listed",
    "src": "blob:https://j/x",
    "srcKind": "mse-hls",
    "pos": 1782.8,
    "ahead": 308.21,
    "rate": 21.87,
    "paused": False,
    "seeked": True,
    "readyState": 4,
    "probeMs": 98,
    "droppedFrames": 24,
    "totalFrames": 8449,
}
STALL = {
    "type": "stall",
    "ts": "2026-09-04T05:51:00Z",
    "user": "alice",
    "deviceId": "dev-laptop",
    "aheadAtStall": 0.06,
    "ingestRate": 0.6,
    "durationMs": 4200,
    "recovered": True,
    "hint": "network-starved",
}


def _peer(host, ips, tx, rx, cur, relay="sfo", online=True, active=True):
    return {
        "HostName": host,
        "TailscaleIPs": ips,
        "TxBytes": tx,
        "RxBytes": rx,
        "CurAddr": cur,
        "Relay": relay,
        "Online": online,
        "Active": active,
    }


TS1 = json.dumps(
    {
        "Peer": {
            "k1": _peer("laptop", ["100.64.0.9", "fd7a::1"], 1000, 500, "192.0.2.10:41641"),
            "k2": _peer("desktop", ["100.1.1.1"], 0, 0, "", relay="nyc"),
            "k3": _peer("gone", ["100.2.2.2"], 50, 50, "", online=False, active=False),
        }
    }
)
TS2 = json.dumps(
    {
        "Peer": {
            "k1": _peer("laptop", ["100.64.0.9", "fd7a::1"], 1000 + 13_000_000, 500 + 70_000, "192.0.2.10:41641"),
            "k2": _peer("desktop", ["100.1.1.1"], 0, 0, "", relay="nyc"),
            "k3": _peer("gone", ["100.2.2.2"], 10, 50, "", online=False, active=False),
        }
    }
)  # tx reset


# ---- sanitizer additions ----


def test_sanitize_keeps_device_id_and_probe():
    rec, err = sanitize_telemetry(dict(SAMPLE))
    assert err is None
    assert rec["deviceId"] == "dev-laptop" and rec["probeMs"] == 98
    rec, _ = sanitize_telemetry({"type": "sample", "deviceId": "x" * 400})
    assert len(rec["deviceId"]) == 256


# ---- live view (pure) ----


def _rec(d, sv_ts, ip="100.64.0.9"):
    rec, _ = sanitize_telemetry(dict(d))
    rec["sv_ts"] = sv_ts
    rec["ip"] = ip
    return rec


def test_live_note_and_snapshot_fold_samples_and_stalls():
    live = {"clients": {}, "peers": {}}
    live_note(live, _rec(SAMPLE, 1000), now=1000)
    live_note(live, _rec(STALL, 1010), now=1010)
    snap = live_snapshot(live, now=1020)
    assert len(snap["clients"]) == 1
    row = snap["clients"][0]
    assert row["key"] == "d:dev-laptop" and row["user"] == "alice"
    assert row["deviceId"] == "dev-laptop" and row["ip"] == "100.64.0.9"
    assert row["ahead"] == 308.21 and row["rate"] == 21.87 and row["probeMs"] == 98
    assert row["ageS"] == 20.0 and row["stalls"] == 1
    assert row["lastStall"]["hint"] == "network-starved" and row["lastStall"]["ageS"] == 10.0
    assert row["item"] == "Red Listed"
    assert snap["now"] == 1020 and snap["peers"] == {}


def test_live_key_falls_back_to_user_ip_without_device_id():
    live = {"clients": {}, "peers": {}}
    old = dict(SAMPLE)
    del old["deviceId"]
    live_note(live, _rec(old, 1000, ip="100.9.9.9"), now=1000)
    live_note(live, _rec(SAMPLE, 1000), now=1000)
    keys = sorted(live["clients"])
    assert keys == ["d:dev-laptop", "u:alice|100.9.9.9"]
    rows = live_snapshot(live, now=1001)["clients"]
    assert [r["key"] for r in rows] == keys  # sorted by (user, key): stable order for the UI


def test_live_snapshot_expires_idle_clients_and_old_stalls():
    live = {"clients": {}, "peers": {}}
    live_note(live, _rec(STALL, 100), now=100)  # stall at t=100
    live_note(live, _rec(SAMPLE, 1000), now=1000)
    row = live_snapshot(live, now=1000 + telemetry.LIVE_STALL_WINDOW_S - 1)["clients"][0]
    assert row["stalls"] == 0 and row["lastStall"] is not None  # counted out, last kept
    assert live_snapshot(live, now=1000 + telemetry.LIVE_CLIENT_TTL_S + 1)["clients"] == []
    assert live["clients"] == {}  # actually dropped, not just hidden


def test_live_active_window():
    live = {"clients": {}, "peers": {}}
    assert live_active(live, now=0) is False
    live_note(live, _rec(SAMPLE, 1000), now=1000)
    assert live_active(live, now=1000 + telemetry.LIVE_ACTIVE_S) is True
    assert live_active(live, now=1000 + telemetry.LIVE_ACTIVE_S + 1) is False


def test_live_note_ignores_server_generated_types():
    live = {"clients": {}, "peers": {}}
    live_note(live, {"type": "net", "peer": "x"}, now=1)
    assert live["clients"] == {}


# ---- tailscale peers -> per-IP rates + path ----


def test_parse_ts_peers_direct_vs_relay():
    p = parse_ts_peers(TS1)
    assert p["laptop"]["direct"] is True and p["laptop"]["curAddr"] == "192.0.2.10:41641"
    assert p["laptop"]["ips"] == ["100.64.0.9", "fd7a::1"]
    assert p["desktop"]["direct"] is False and p["desktop"]["relay"] == "nyc"
    assert p["gone"]["online"] is False
    assert parse_ts_peers(json.dumps({})) == {}


def test_peer_rates_keys_every_ip_zero_rates_kept_reset_skipped():
    prev, cur = parse_ts_peers(TS1), parse_ts_peers(TS2)
    out = peer_rates(prev, cur, 20.0, now=2000)
    assert out["100.64.0.9"] is out["fd7a::1"]  # both tailnet IPs -> same row
    assert out["100.64.0.9"]["txBps"] == 650000.0 and out["100.64.0.9"]["rxBps"] == 3500.0
    assert out["100.64.0.9"]["direct"] is True and out["100.64.0.9"]["ts"] == 2000
    assert out["100.1.1.1"]["txBps"] == 0 and out["100.1.1.1"]["relay"] == "nyc"  # no floor
    assert "100.2.2.2" not in out  # counter went backwards
    assert peer_rates(prev, cur, 0, now=1) == {}


def test_net_sample_once_refreshes_live_peers_after_baseline():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            state, live = {"prev": None, "prev_t": 0.0}, {"clients": {}, "peers": {}}
            texts = [TS1, TS2]

            async def fake_status():
                return texts.pop(0)

            await telemetry.net_sample_once(state, fake_status, path, now=1000.0, live=live)
            assert live["peers"] == {}  # baseline pass only
            n = await telemetry.net_sample_once(state, fake_status, path, now=1020.0, live=live)
            assert n == 1  # the JSONL "net" row still written
            assert live["peers"]["100.64.0.9"]["txBps"] == 650000.0
            snap = live_snapshot(live, now=1030.0)
            assert snap["peers"]["100.64.0.9"]["ageS"] == 10.0
            assert "ts" not in snap["peers"]["100.64.0.9"]

    asyncio.run(scenario())


# ---- endpoint ----

VERDICT = {"admintok-0000": True, "usertok-00000": False, "downtok-00000": None}


async def _start(telemetry_path, calls):
    async def admin_check(token):
        calls.append(token)
        return VERDICT.get(token, False)

    app = create_app(
        default_cfg(),
        os.path.join(os.path.dirname(telemetry_path), "config.json"),
        "",
        telemetry_path=telemetry_path,
        admin_check=admin_check,
    )
    return await serve(app)


def test_live_json_gating_401_403_503_200_and_cors():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            calls = []
            runner, base = await _start(os.path.join(d, "t.jsonl"), calls)
            async with aiohttp.ClientSession() as s:
                r = await s.get(base + "/live.json")
                assert r.status == 401 and r.headers["Access-Control-Allow-Origin"] == "*"
                r = await s.get(base + "/live.json", headers={"X-Emby-Token": "bad token!"})
                assert r.status == 401 and calls == []  # malformed never reaches Jellyfin
                r = await s.get(base + "/live.json", headers={"X-Emby-Token": "usertok-00000"})
                assert r.status == 403
                r = await s.get(base + "/live.json", headers={"X-Emby-Token": "downtok-00000"})
                assert r.status == 503
                # a sample arrives, then the admin reads it back with its server stamps
                r = await s.post(
                    base + "/telemetry", data=json.dumps(SAMPLE), headers={"X-Forwarded-For": "100.64.0.9"}
                )
                assert r.status == 204
                r = await s.get(base + "/live.json", headers={"X-Emby-Token": "admintok-0000"})
                assert r.status == 200
                assert r.headers["Cache-Control"] == "no-store"
                body = await r.json()
                assert len(body["clients"]) == 1
                row = body["clients"][0]
                assert row["deviceId"] == "dev-laptop" and row["ip"] == "100.64.0.9"
                assert row["ahead"] == 308.21 and row["probeMs"] == 98 and row["ageS"] < 5
                # preflight for the custom header
                r = await s.options(base + "/live.json")
                assert r.status == 204
                assert r.headers["Access-Control-Allow-Headers"] == "X-Emby-Token"
            await runner.cleanup()

    asyncio.run(scenario())


def test_live_json_caches_admin_verdict_per_token():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            calls = []
            runner, base = await _start(os.path.join(d, "t.jsonl"), calls)
            async with aiohttp.ClientSession() as s:
                for _ in range(3):
                    r = await s.get(base + "/live.json", headers={"X-Emby-Token": "admintok-0000"})
                    assert r.status == 200
                assert calls == ["admintok-0000"]  # one Jellyfin round trip, not three
                for _ in range(2):
                    r = await s.get(base + "/live.json", headers={"X-Emby-Token": "downtok-00000"})
                    assert r.status == 503
                assert calls.count("downtok-00000") == 2  # "unreachable" is never cached
            await runner.cleanup()

    asyncio.run(scenario())


def test_dash_live_js_served_no_cache():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            runner, base = await _start(os.path.join(d, "t.jsonl"), [])
            async with aiohttp.ClientSession() as s:
                r = await s.get(base + "/dash-live.js")
                assert r.status == 200 and r.headers["Cache-Control"] == "no-cache"
                text = await r.text()
                assert "wp-dash-live" in text and "/live.json" in text
            await runner.cleanup()

    asyncio.run(scenario())


def test_live_view_survives_unwritable_sink():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            runner, base = await _start(os.path.join(d, "no-such-dir", "t.jsonl"), [])
            async with aiohttp.ClientSession() as s:
                r = await s.post(base + "/telemetry", data=json.dumps(SAMPLE))
                assert r.status == 204  # dropped from the file, logged
                r = await s.get(base + "/live.json", headers={"X-Emby-Token": "admintok-0000"})
                assert len((await r.json())["clients"]) == 1  # ...but the dashboard still sees it
            await runner.cleanup()

    asyncio.run(scenario())


# ---- abr-lite decisions in the live view ----

ABR_DOWN = {
    "type": "abr",
    "action": "down",
    "reason": "tte",
    "user": "alice",
    "deviceId": "dev-laptop",
    "fromKbps": 120000,
    "toKbps": 720,
    "pipeKbps": 995,
}


def test_live_note_folds_abr_decisions_and_snapshot_exposes_them():
    live = {"clients": {}, "peers": {}}
    s, _ = sanitize_telemetry(dict(SAMPLE))
    s["sv_ts"] = 1000
    live_note(live, s, now=1000)
    a, _ = sanitize_telemetry(dict(ABR_DOWN))
    a["sv_ts"] = 1010
    live_note(live, a, now=1010)
    snap = live_snapshot(live, now=1015)
    row = snap["clients"][0]
    assert row["abr"] == {
        "ageS": 5.0,
        "action": "down",
        "reason": "tte",
        "fromKbps": 120000,
        "toKbps": 720,
        "pipeKbps": 995,
    }
    assert row["ahead"] == 308.21  # the sample row is untouched by the abr fold


def test_live_note_ignores_abr_hold_records_for_the_widget():
    live = {"clients": {}, "peers": {}}
    h, _ = sanitize_telemetry({"type": "abr", "action": "hold", "deviceId": "d1", "holdS": 11.2})
    h["sv_ts"] = 5
    live_note(live, h, now=5)
    assert live["clients"]["d:d1"]["abr"] is None
    assert "abr" not in live_snapshot(live, now=6)["clients"][0]


# ---- chat-socket round trip ----


def test_rtt_pong_matching_and_summary():
    lat = telemetry.rtt_new()
    p1 = telemetry.rtt_next_ping(lat, 100.0)
    assert telemetry.rtt_note_pong(lat, b"", 100.1) is None  # aiohttp heartbeat pong: not ours
    assert telemetry.rtt_note_pong(lat, p1, 100.040) == 40.0
    assert telemetry.rtt_note_pong(lat, p1, 100.5) is None  # answered once only
    for t0, dt in ((200.0, 0.050), (300.0, 0.030)):
        telemetry.rtt_note_pong(lat, telemetry.rtt_next_ping(lat, t0), t0 + dt)
    assert telemetry.rtt_summary(lat["rtts"]) == {"rttMs": 40.0, "jitterMs": 15.0, "lastMs": 30.0, "n": 3}
    assert telemetry.rtt_summary([]) is None
    assert telemetry.rtt_summary([12.0])["jitterMs"] is None


def test_rtt_forgets_unanswered_pings():
    lat = telemetry.rtt_new()
    old = telemetry.rtt_next_ping(lat, 0.0)
    telemetry.rtt_next_ping(lat, telemetry.WS_RTT_PENDING_MAX_S + 1.0)
    assert old not in lat["pending"] and len(lat["pending"]) == 1


def test_live_json_carries_chat_rtt_and_sampler_flag(monkeypatch):
    # A real chat socket: aiohttp's client answers the server's pings like a browser does,
    # so the pong must come back through Hub.handle into /live.json.
    monkeypatch.setattr(hub, "WS_RTT_PING_S", 0.2)
    monkeypatch.setattr(telemetry, "NET_SAMPLER", False)

    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            runner, base = await _start(os.path.join(d, "t.jsonl"), [])
            async with aiohttp.ClientSession() as s:
                ws = await s.ws_connect(base + "/ws", headers={"X-Forwarded-For": "100.9.9.9"})
                await ws.send_str(json.dumps({"type": "hello", "groupId": "G", "user": "alice"}))
                assert json.loads((await ws.receive()).data)["type"] == "joined"
                reader = asyncio.ensure_future(ws.receive())  # client only auto-pongs while reading
                await asyncio.sleep(1.6)
                r = await s.get(base + "/live.json", headers={"X-Emby-Token": "admintok-0000"})
                body = await r.json()
                assert body["wireSampler"] is False
                assert len(body["chat"]) == 1
                row = body["chat"][0]
                assert row["user"] == "alice" and row["ip"] == "100.9.9.9"
                assert row["n"] >= 2 and 0 <= row["rttMs"] < 500
                reader.cancel()
                await ws.close()
            await runner.cleanup()

    asyncio.run(scenario())


def test_the_live_view_stays_bounded_without_anyone_reading_it():
    # /telemetry is unauthenticated; only live_snapshot (admin-gated) used to expire clients.
    live = {"clients": {}, "peers": {}}
    for i in range(3000):
        live_note(live, dict(SAMPLE, deviceId="dev-%d" % i), now=1000.0 + i * 0.01)
    assert len(live["clients"]) <= telemetry.LIVE_CLIENTS_MAX
    assert "d:dev-2999" in live["clients"]  # the newest are the ones kept
    # idle ones go first, before any fresh one
    live = {"clients": {}, "peers": {}}
    live_note(live, dict(SAMPLE, deviceId="old"), now=0.0)
    for i in range(telemetry.LIVE_CLIENTS_MAX):
        live_note(live, dict(SAMPLE, deviceId="dev-%d" % i), now=10000.0)
    assert "d:old" not in live["clients"] and len(live["clients"]) == telemetry.LIVE_CLIENTS_MAX
