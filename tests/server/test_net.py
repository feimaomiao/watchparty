"""The Tailscale wire sampler's pure parts and the chat socket's round trip (what was /live.json's
test file until the jellyfin-web dashboard widget went, 2026-12-11)."""

import asyncio
import json
import os
import tempfile

from watchparty.telemetry import parse_ts_peers, sanitize_telemetry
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


# ---- tailscale peers ----


def test_parse_ts_peers_direct_vs_relay():
    p = parse_ts_peers(TS1)
    assert p["laptop"]["direct"] is True and p["laptop"]["curAddr"] == "192.0.2.10:41641"
    assert p["laptop"]["ips"] == ["100.64.0.9", "fd7a::1"]
    assert p["desktop"]["direct"] is False and p["desktop"]["relay"] == "nyc"
    assert p["gone"]["online"] is False
    assert parse_ts_peers(json.dumps({})) == {}


def test_net_sample_once_baselines_then_writes_net_rows():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            state = {"prev": None, "prev_t": 0.0}
            texts = [TS1, TS2]

            async def fake_status():
                return texts.pop(0)

            assert await telemetry.net_sample_once(state, fake_status, path, now=1000.0) == 0  # baseline only
            assert await telemetry.net_sample_once(state, fake_status, path, now=1020.0) == 1
            with open(path) as f:
                row = json.loads(f.read().splitlines()[-1])
            assert row["type"] == "net" and row["sv_ts"] == 1020

    asyncio.run(scenario())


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
