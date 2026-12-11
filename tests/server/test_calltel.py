"""Call telemetry (calltel.py + its Hub hooks): sessions from the server's own membership view,
client stats/events over the chat socket (stamped, gated, rate-limited, never relayed), the
admin calls.json, and rebuilding recent sessions from telemetry.jsonl after a restart."""

import asyncio
import base64
import json
import websockets
from watchparty.call import calltel
from helpers import default_cfg, scratch_path, serve, http, join as _join, chat_ws
from watchparty.app import create_app
from watchparty import admin
from watchparty import settings


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


# ---- CallLog on its own ----


def test_session_opens_on_first_join_and_closes_when_empty():
    c = Clock()
    log = calltel.CallLog(None, now=c, started=0)
    log.joined("G", "Alice", cam=False, mic=True, count=1)
    c.t += 5
    log.joined("G", "Bob", cam=True, mic=True, count=2)
    c.t += 60
    log.left("G", "Alice", count=1)
    assert "G" in log.live and not log.done
    c.t += 10
    log.left("G", "Bob", count=0)
    assert "G" not in log.live and len(log.done) == 1
    s = log.view()["recent"][0]
    assert s["durationS"] == 75 and s["peak"] == 2 and s["joins"] == 2
    assert s["people"]["Bob"]["cam"] is True and s["people"]["Alice"]["cam"] is False
    assert s["afterRestart"] is False


def test_reconnect_and_drop_are_not_joins():
    c = Clock()
    log = calltel.CallLog(None, now=c, started=0)
    log.joined("G", "Alice", False, True, 1)
    log.reconnected("G", "Alice")
    log.joined("G", "Bob", False, True, 2)
    log.left("G", "Bob", count=1, dropped=True)
    s = log.view()["live"][0]
    assert s["joins"] == 2 and s["reconnects"] == 1 and s["drops"] == 1
    assert s["people"]["Bob"]["drops"] == 1


def test_session_right_after_startup_is_labelled():
    c = Clock(1000.0)
    log = calltel.CallLog(None, now=c, started=990.0)
    log.joined("G", "Alice", False, True, 1)
    assert log.view()["live"][0]["afterRestart"] is True


def test_sanitize_stats_whitelists_clamps_and_checks_enums():
    got = calltel.sanitize_stats(
        {
            "peer": "Bob\x00",
            "rttMs": 42.123,
            "lossPct": 300,
            "inKbps": -5,
            "cand": "relay",
            "candRemote": "evil",
            "chat": "float",
            "self": 1,
            "ip": "10.0.0.1",
            "rnd": "x" * 999,
        }
    )
    assert got == {"peer": "Bob", "rttMs": 42.12, "cand": "relay", "chat": "float", "self": True}
    assert calltel.sanitize_stats({"rttMs": 3}) is None  # needs a peer
    # the relay probe's numbers ride the same row (call-relayprobe.js); the LiveKit days' `mode` is gone
    relay = {
        "relayN": 1498,
        "relayP50": 34,
        "relayP95": 61,
        "relayP99": 240,
        "relayMax": 2210,
        "relayGapMs": 2260,
        "relayLate": 31,
        "relayLost": 2,
        "relayReopens": 1,
    }
    assert calltel.sanitize_stats(dict({"peer": "Bob", "mode": "sfu"}, **relay)) == dict({"peer": "Bob"}, **relay)
    assert calltel.sanitize_stats({"peer": "Bob", "relayP50": -1, "relayN": "many"}) == {"peer": "Bob"}
    assert calltel.sanitize_event({"ev": "nope"}) is None
    ev = calltel.sanitize_event({"ev": "join-fail", "err": "NotAllowedError" * 10, "method": "video", "x": 1})
    assert ev["ev"] == "join-fail" and len(ev["err"]) == 64 and "x" not in ev
    # the automatic rejoin after a reload, and the insecure-page join failure, both get through
    assert calltel.sanitize_event({"ev": "rejoin", "method": "video"}) == {"ev": "rejoin", "method": "video"}
    assert calltel.sanitize_event({"ev": "join-fail", "err": "InsecureContextError"})["err"] == "InsecureContextError"


def test_sanitize_stats_tier_breakdown_priority_and_tile_heal():
    # which limit holds a link's video tier, the viewer's priority, and the camera watchdog
    got = calltel.sanitize_stats(
        {"peer": "Bob", "tierV": 1, "adaptV": 3, "peerDownV": 1, "peerP": 0, "dispV": 2, "tiles": 1, "prio": "cams"}
    )
    assert got == {
        "peer": "Bob",
        "tierV": 1,
        "adaptV": 3,
        "peerDownV": 1,
        "peerP": 0,
        "dispV": 2,
        "tiles": 1,
        "prio": "cams",
    }
    bad = calltel.sanitize_stats({"peer": "Bob", "tierV": 9, "peerP": -1, "prio": "popcorn"})
    assert bad == {"peer": "Bob"}
    ev = calltel.sanitize_event({"ev": "tile-heal", "detail": "offscreen,stuck view=everyone/float"})
    assert ev == {"ev": "tile-heal", "detail": "offscreen,stuck view=everyone/float"}


def test_stats_rate_limited_per_socket_and_peer():
    c = Clock()
    log = calltel.CallLog(None, now=c)
    assert log.client_stats(1, "G", "Alice", {"peer": "Bob", "rttMs": 20})
    assert log.client_stats(1, "G", "Alice", {"peer": "Bob", "rttMs": 21}) is None
    assert log.client_stats(1, "G", "Alice", {"peer": "Cara", "rttMs": 21})  # another pair
    c.t += calltel.STATS_MIN_S
    assert log.client_stats(1, "G", "Alice", {"peer": "Bob", "rttMs": 22})


def test_events_rate_limited_per_socket():
    log = calltel.CallLog(None, now=Clock())
    ok = [log.client_event(7, "G", "Alice", {"ev": "error", "err": "x"}) for _ in range(calltel.EVENTS_PER_MIN + 5)]
    assert sum(1 for r in ok if r) == calltel.EVENTS_PER_MIN


def test_pure_switches_and_quality_settings_are_rows_and_log_lines(caplog):
    caplog.set_level("INFO", logger="watchparty")
    path = scratch_path("telemetry.jsonl")
    log = calltel.CallLog(path, now=Clock(100.0))
    log.joined("G", "Alice", True, True, 1)
    log.pure("G", "Alice", True, paused=True)
    log.client_event(
        1, "G", "Alice", {"ev": "pure-link", "detail": "with Bob: send=med/my-setting ask=full/none cam=720 in=540"}
    )
    log.client_event(1, "G", "Alice", {"ev": "caps", "detail": "up=med/64k down=med/64k was up=full/64k down=full/64k"})
    log.client_event(1, "G", "Alice", {"ev": "join-ok"})
    log.client_event(
        1, "G", "Alice", {"ev": "pop", "detail": "closed how=tab pure=on cams=stage:1 self=stage hidden=0"}
    )
    row = log.client_stats(1, "G", "Alice", {"peer": "Bob", "capUpV": 2, "capDownV": 4})
    assert (row["capUpV"], row["capDownV"]) == (2, 4)
    with open(path, encoding="utf-8") as f:
        rows = [json.loads(ln) for ln in f]
    pure = [r for r in rows if r["type"] == "call" and r["ev"] == "pure"]
    assert [(r["user"], r["on"], r["paused"], r["why"]) for r in pure] == [("Alice", True, True, "switched")]
    assert [r["ev"] for r in rows if r["type"] == "callevent"] == ["pure-link", "caps", "join-ok", "pop"]
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("call ")]
    assert lines == [
        "call pure on group=G user=Alice why=switched paused",
        "call pure-link group=G user=Alice with Bob: send=med/my-setting ask=full/none cam=720 in=540",
        "call caps group=G user=Alice up=med/64k down=med/64k was up=full/64k down=full/64k",
        "call pop group=G user=Alice closed how=tab pure=on cams=stage:1 self=stage hidden=0",
    ]
    b = calltel.CallLog(path, now=Clock(500.0))  # a pure row doesn't disturb the rebuilt session
    b.load_tail()
    assert b.view()["recent"][0]["people"].keys() == {"Alice"}


def test_load_tail_rebuilds_sessions_and_marks_a_cut_one():
    path = scratch_path("telemetry.jsonl")
    c = Clock(100.0)
    a = calltel.CallLog(path, now=c, started=0)
    a.joined("G", "Alice", False, True, 1)
    c.t += 30
    a.left("G", "Alice", count=0)  # a finished call
    c.t += 100
    a.joined("H", "Bob", True, True, 1)
    c.t += 20  # still running when the "restart" hits
    a.client_event(1, "H", "Bob", {"ev": "cam-fail", "err": "NotReadableError"})
    b = calltel.CallLog(path, now=Clock(500.0))
    b.load_tail()
    rec = b.view()["recent"]
    assert [s["group"] for s in rec] == ["H", "G"]
    assert rec[1]["durationS"] == 30 and rec[1]["cut"] is False
    assert rec[0]["cut"] is True and rec[0]["people"]["Bob"]["cam"] is True
    assert b.view()["events"][0]["ev"] == "cam-fail"


# ---- through the real server ----


async def _start(pw="pw"):
    app = create_app(default_cfg(), scratch_path(), pw, telemetry_path=scratch_path("telemetry.jsonl"))
    runner, base = await serve(app)
    return runner, base, chat_ws(base), app


async def _call_join(ws, cid):
    await ws.send(json.dumps({"type": "call-join", "id": cid}))
    while json.loads(await asyncio.wait_for(ws.recv(), 2))["type"] != "call-ok":
        pass


async def _drain_until(ws, text):
    out = []
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), 2))
        if m["type"] == "msg" and m["text"] == text:
            return out
        out.append(m)


def test_stats_and_events_over_the_socket_are_stored_never_relayed():
    async def scenario():
        runner, base, url, app = await _start()
        log = app["hub"].calllog
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            # an event before any call (a failed join) is accepted
            await a.send(
                json.dumps(
                    {"type": "call-event", "data": {"ev": "join-fail", "err": "NotAllowedError", "method": "video"}}
                )
            )
            # stats need call membership: dropped while Alice isn't in the call
            await a.send(json.dumps({"type": "call-stats", "data": {"peer": "Bob", "rttMs": 30}}))
            await _call_join(a, "call-aaaa1111")
            await _call_join(b, "call-bbbb2222")
            await a.send(
                json.dumps(
                    {"type": "call-stats", "data": {"peer": "Bob", "rttMs": 31, "user": "Mallory", "inKbps": 800}}
                )
            )
            # a peer who isn't in this call (made up, or Alice herself) is no pair: dropped
            for fake in ("Zed", "Alice", ""):
                await a.send(json.dumps({"type": "call-stats", "data": {"peer": fake, "rttMs": 5}}))
            await a.send(json.dumps({"type": "call-stats", "data": "junk"}))
            await a.send(json.dumps({"type": "msg", "text": "marker"}))
            seen_by_b = await _drain_until(b, "marker")
            assert not [m for m in seen_by_b if m["type"] in ("call-stats", "call-event")]
            assert not [m for m in seen_by_b if "rttMs" in json.dumps(m)]
            await asyncio.sleep(0.1)
            assert len(log.stats) == 1
            row = log.stats[0]
            assert (
                row["user"] == "Alice" and row["peer"] == "Bob" and row["rttMs"] == 31 and row["group"] == "room:group0"
            )
            assert set(log.latest) == {("room:group0", "Alice", "Bob")}
            assert list(log.events)[0]["ev"] == "join-fail" and list(log.events)[0]["user"] == "Alice"
        await runner.cleanup()

    asyncio.run(scenario())


def test_server_sessions_through_real_calls():
    async def scenario():
        runner, base, url, app = await _start()
        log = app["hub"].calllog
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group0", "Alice")
            await _join(b, "room:group0", "Bob")
            await _call_join(a, "call-aaaa1111")
            await _call_join(b, "call-bbbb2222")
            await asyncio.sleep(0.05)
            live = log.view()["live"]
            assert len(live) == 1 and live[0]["joins"] == 2
            await a.send(json.dumps({"type": "call-leave"}))
            await b.send(json.dumps({"type": "call-leave"}))
            await asyncio.sleep(0.1)
            v = log.view()
            assert not v["live"] and len(v["recent"]) == 1 and v["recent"][0]["peak"] == 2
        await runner.cleanup()

    asyncio.run(scenario())


def test_admin_calls_json_needs_auth_and_carries_rosters():
    async def scenario():
        runner, base, url, app = await _start(pw="s3cret")
        loop = asyncio.get_running_loop()
        st, _, _ = await loop.run_in_executor(None, http, base + "/admin/calls.json")
        assert st == 401
        async with websockets.connect(url) as a:
            await a.send(json.dumps({"type": "hello", "groupId": "room:group0", "user": "Alice"}))
            while json.loads(await asyncio.wait_for(a.recv(), 2))["type"] != "joined":
                pass
            await a.send(json.dumps({"type": "nick", "nick": "<script>alert(1)</script>"}))
            await asyncio.sleep(0.05)
            await _call_join(a, "call-aaaa1111")
            auth = {"Authorization": "Basic " + base64.b64encode(b"admin:s3cret").decode()}
            st, hdrs, body = await loop.run_in_executor(None, lambda: http(base + "/admin/calls.json", headers=auth))
            assert st == 200 and "no-store" in hdrs.get("Cache-Control", "")
            j = json.loads(body)
            assert j["live"][0]["roster"][0]["user"] == "Alice"
            assert j["live"][0]["roster"][0]["nick"] == "<script>alert(1)</script>"  # data; the page uses textContent
        await runner.cleanup()

    asyncio.run(scenario())


def test_http_telemetry_refuses_call_types():
    async def scenario():
        runner, base, url, app = await _start()
        loop = asyncio.get_running_loop()
        for t in ("call", "callstats", "callevent"):
            st, _, _ = await loop.run_in_executor(
                None,
                lambda t=t: http(
                    base + "/telemetry",
                    data=json.dumps({"type": t, "user": "x"}).encode(),
                    headers={"Content-Type": "application/json"},
                ),
            )
            assert st == 400, t
        await runner.cleanup()

    asyncio.run(scenario())


def test_admin_page_has_the_calls_section_and_renders_data_as_text():
    from watchparty import app as w
    from watchparty import config as c

    html = admin.render_admin(c.validate_config({})[0], w.emotesmod.EmoteCache())
    section = html.split("<h2>Calls</h2>")[1].split("</section>")[0]  # (the rest of the Dashboard page)
    assert "/calls.json" in section and "textContent" in section
    assert "innerHTML" not in section and "insertAdjacentHTML" not in section


def test_voice_isolation_files_are_served():
    import os

    async def scenario():
        runner, base, url, app = await _start()
        loop = asyncio.get_running_loop()
        import urllib.request

        for name in ("rnnoise-worklet.js", "rnnoise.wasm", "rnnoise_simd.wasm"):
            r = await loop.run_in_executor(None, lambda name=name: urllib.request.urlopen(base + "/" + name))
            assert r.status == 200, name
            assert "no-cache" in r.headers.get("Cache-Control", ""), name
        body = await loop.run_in_executor(None, lambda: urllib.request.urlopen(base + "/rnnoise_simd.wasm").read())
        here = os.path.join(os.path.dirname(__file__), "..", "..", "web", "rnnoise_simd.wasm")
        assert body == open(here, "rb").read() and body[:4] == b"\0asm"
        await runner.cleanup()

    asyncio.run(scenario())


def test_precompressed_siblings_are_served_to_gzip_clients_only(tmp_path, monkeypatch):
    """The Docker image gzips the served web files (Dockerfile); aiohttp must hand the .gz to a
    client that accepts gzip, keep our headers, and serve the plain file to anyone else."""
    import gzip
    import os
    import shutil
    import urllib.request

    src = os.path.join(os.path.dirname(__file__), "..", "..", "web", "call.js")
    shutil.copy(src, tmp_path / "call.js")
    raw = open(src, "rb").read()
    (tmp_path / "call.js.gz").write_bytes(gzip.compress(raw, 9))
    monkeypatch.setattr(settings, "WEB_DIR", str(tmp_path))

    async def scenario():
        runner, base, url, app = await _start()
        loop = asyncio.get_running_loop()

        def get(enc):
            req = urllib.request.Request(base + "/call.js", headers={"Accept-Encoding": enc} if enc else {})
            r = urllib.request.urlopen(req)
            return r.headers, r.read()

        h, body = await loop.run_in_executor(None, lambda: get("gzip, deflate"))
        assert h.get("Content-Encoding") == "gzip" and len(body) < len(raw) / 2
        assert gzip.decompress(body) == raw
        assert "no-cache" in h.get("Cache-Control", "") and "javascript" in h.get("Content-Type", "")
        h2, body2 = await loop.run_in_executor(None, lambda: get(None))
        assert h2.get("Content-Encoding") in (None, "identity") and body2 == raw
        await runner.cleanup()

    asyncio.run(scenario())


def test_pure_call_and_photo_fields_pass_the_sanitizer():
    # spec 2026-10-10: 1080p is tier 4, the pure-call stage reports video "pure", the capture height
    # and a photo event (never any image data) go through
    s = calltel.sanitize_stats(
        {
            "peer": "bob",
            "tierV": 4,
            "adaptV": 4,
            "peerDownV": 4,
            "dispV": 4,
            "video": "pure",
            "pure": True,
            "capH": 1080,
        }
    )
    assert (s["tierV"], s["adaptV"], s["peerDownV"], s["dispV"]) == (4, 4, 4, 4)
    assert (s["video"], s["pure"], s["capH"]) == ("pure", True, 1080)
    assert calltel.sanitize_stats({"peer": "bob", "free": True})["free"] is True  # 1080p on a free link (10-31)
    assert calltel.sanitize_stats({"peer": "bob", "codec": "vp9"})["codec"] == "vp9"
    assert calltel.sanitize_stats({"peer": "bob", "duckPct": 37})["duckPct"] == 37  # the room's duck (11-06)
    assert "duckPct" not in calltel.sanitize_stats({"peer": "bob", "duckPct": 101})
    assert "codec" not in calltel.sanitize_stats({"peer": "bob", "codec": "<script>"})
    assert "tierV" not in calltel.sanitize_stats({"peer": "bob", "tierV": 5})
    e = calltel.sanitize_event({"ev": "photo", "detail": "taken 1920x1080", "data": "AAAA"})
    assert e == {"ev": "photo", "detail": "taken 1920x1080"}


def test_lip_sync_skew_is_signed_and_its_heal_is_an_event():
    # 2026-10-12: avSkewMs is the one signed stat (+ = voice ahead of the picture)
    s = calltel.sanitize_stats({"peer": "bob", "avSkewMs": -412})
    assert s["avSkewMs"] == -412
    assert calltel.sanitize_stats({"peer": "bob", "avSkewMs": 87.6})["avSkewMs"] == 87.6
    for bad in (60001, -60001, True, "x", float("nan"), 10**400):
        assert "avSkewMs" not in calltel.sanitize_stats({"peer": "bob", "avSkewMs": bad})
    # every other number stays non-negative
    assert "rttMs" not in calltel.sanitize_stats({"peer": "bob", "rttMs": -5})
    assert calltel.sanitize_event({"ev": "av-heal", "detail": "skew -912 ms"}) == {
        "ev": "av-heal",
        "detail": "skew -912 ms",
    }


def test_absurd_numbers_in_stats_are_dropped_not_raised():
    clean = calltel.sanitize_stats({"peer": "Bob", "rttMs": 10**400, "inKbps": 300})
    assert clean == {"peer": "Bob", "inKbps": 300}
