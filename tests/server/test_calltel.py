"""Call telemetry: the call log on its own, and through the real server.

Call telemetry (calltel.py + its Hub hooks): sessions from the server's own membership view,
client stats/events over the chat socket (stamped, gated, rate-limited, never relayed), the
admin calls.json, and rebuilding recent sessions from telemetry.jsonl after a restart.
"""

from __future__ import annotations

import asyncio
import base64
import json
from collections.abc import Mapping
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, http, recv, scratch_path, serve
from helpers import join as _join

from watchparty import admin, keys, settings
from watchparty.app import create_app
from watchparty.call import calltel

if TYPE_CHECKING:
    from email.message import Message

    from websockets.asyncio.client import ClientConnection

    from watchparty.messages import ServerMessage


def clean_stats(data: object) -> calltel.StatsReport:
    """What sanitize_stats keeps of a report it takes."""
    got = calltel.sanitize_stats(data)
    assert got is not None, data
    return got


def clean_event(data: object) -> calltel.EventReport:
    """What sanitize_event keeps of a report it takes."""
    got = calltel.sanitize_event(data)
    assert got is not None, data
    return got


class Clock:
    def __init__(self, t: float = 1000.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


# ---- CallLog on its own ----


def test_session_opens_on_first_join_and_closes_when_empty() -> None:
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


def test_reconnect_and_drop_are_not_joins() -> None:
    c = Clock()
    log = calltel.CallLog(None, now=c, started=0)
    log.joined("G", "Alice", False, True, 1)
    log.reconnected("G", "Alice")
    log.joined("G", "Bob", False, True, 2)
    log.left("G", "Bob", count=1, dropped=True)
    s = log.view()["live"][0]
    assert s["joins"] == 2 and s["reconnects"] == 1 and s["drops"] == 1
    assert s["people"]["Bob"]["drops"] == 1


def test_session_right_after_startup_is_labelled() -> None:
    c = Clock(1000.0)
    log = calltel.CallLog(None, now=c, started=990.0)
    log.joined("G", "Alice", False, True, 1)
    assert log.view()["live"][0]["afterRestart"] is True


def test_sanitize_stats_whitelists_clamps_and_checks_enums() -> None:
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
    # the relay probe's numbers ride the same row (call-relayprobe.js)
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
    assert calltel.sanitize_stats(dict({"peer": "Bob"}, **relay)) == dict({"peer": "Bob"}, **relay)
    assert calltel.sanitize_stats({"peer": "Bob", "relayP50": -1, "relayN": "many"}) == {"peer": "Bob"}
    assert calltel.sanitize_event({"ev": "nope"}) is None
    ev = clean_event({"ev": "join-fail", "err": "NotAllowedError" * 10, "method": "video", "x": 1})
    assert ev["ev"] == "join-fail" and len(ev["err"]) == 64 and "x" not in ev
    # the automatic rejoin after a reload, and the insecure-page join failure, both get through
    assert calltel.sanitize_event({"ev": "rejoin", "method": "video"}) == {"ev": "rejoin", "method": "video"}
    assert clean_event({"ev": "join-fail", "err": "InsecureContextError"})["err"] == "InsecureContextError"


def test_the_video_fields_a_call_reports_pass_the_sanitizer() -> None:
    # which limit holds a link's video tier (1080p is tier 4), the viewer's priority, the camera
    # watchdog, the pure-call stage, the capture height, 1080p on a free link (10-31), the codec and
    # the room's duck (11-06); a photo event, never any image data
    good = {
        "peer": "Bob",
        "tierV": 4,
        "adaptV": 3,
        "peerDownV": 1,
        "peerP": 0,
        "dispV": 2,
        "tiles": 1,
        "prio": "cams",
        "video": "pure",
        "pure": True,
        "capH": 1080,
        "free": True,
        "codec": "vp9",
        "duckPct": 37,
    }
    assert calltel.sanitize_stats(dict(good)) == good
    bad = {"peer": "Bob", "tierV": 5, "peerP": -1, "prio": "popcorn", "duckPct": 101, "codec": "<script>"}
    assert calltel.sanitize_stats(bad) == {"peer": "Bob"}
    ev = calltel.sanitize_event({"ev": "tile-heal", "detail": "offscreen,stuck view=everyone/float"})
    assert ev == {"ev": "tile-heal", "detail": "offscreen,stuck view=everyone/float"}
    e = calltel.sanitize_event({"ev": "photo", "detail": "taken 1920x1080", "data": "AAAA"})
    assert e == {"ev": "photo", "detail": "taken 1920x1080"}


def test_stats_rate_limited_per_socket_and_peer() -> None:
    c = Clock()
    log = calltel.CallLog(None, now=c)
    assert log.client_stats(1, "G", "Alice", {"peer": "Bob", "rttMs": 20})
    assert log.client_stats(1, "G", "Alice", {"peer": "Bob", "rttMs": 21}) is None
    assert log.client_stats(1, "G", "Alice", {"peer": "Cara", "rttMs": 21})  # another pair
    c.t += calltel.STATS_MIN_S
    assert log.client_stats(1, "G", "Alice", {"peer": "Bob", "rttMs": 22})


def test_events_rate_limited_per_socket() -> None:
    log = calltel.CallLog(None, now=Clock())
    ok = [log.client_event(7, "G", "Alice", {"ev": "error", "err": "x"}) for _ in range(calltel.EVENTS_PER_MIN + 5)]
    assert sum(1 for r in ok if r) == calltel.EVENTS_PER_MIN


def test_pure_switches_and_quality_settings_are_rows_and_log_lines(caplog: pytest.LogCaptureFixture) -> None:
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
    log.client_event(1, "G", "Alice", {"ev": "still", "detail": "Bob 7.0 s, sound too"})
    row = log.client_stats(1, "G", "Alice", {"peer": "Bob", "capUpV": 2, "capDownV": 4})
    assert row is not None
    assert (row["capUpV"], row["capDownV"]) == (2, 4)
    with open(path, encoding="utf-8") as f:
        rows = [json.loads(ln) for ln in f]
    pure = [r for r in rows if r["type"] == "call" and r["ev"] == "pure"]
    assert [(r["user"], r["on"], r["paused"], r["why"]) for r in pure] == [("Alice", True, True, "switched")]
    assert [r["ev"] for r in rows if r["type"] == "callevent"] == ["pure-link", "caps", "join-ok", "pop", "still"]
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("call ")]
    assert lines == [
        "call pure on group=G user=Alice why=switched paused",
        "call pure-link group=G user=Alice with Bob: send=med/my-setting ask=full/none cam=720 in=540",
        "call caps group=G user=Alice up=med/64k down=med/64k was up=full/64k down=full/64k",
        "call pop group=G user=Alice closed how=tab pure=on cams=stage:1 self=stage hidden=0",
        "call still group=G user=Alice Bob 7.0 s, sound too",
    ]
    b = calltel.CallLog(path, now=Clock(500.0))  # a pure row doesn't disturb the rebuilt session
    b.load_tail()
    assert b.view()["recent"][0]["people"].keys() == {"Alice"}


def test_call_rows_rotate_with_the_player_rows_and_a_failing_write_is_flagged(monkeypatch: pytest.MonkeyPatch) -> None:
    """Call rows go through the one writer, and a write that fails is shown.

    One telemetry.jsonl, one writer (telemetry.append_telemetry): its rotation size, read at each
    write; an unwritable file shows on the admin page until a write works again.
    """
    import os

    from watchparty import telemetry

    path = scratch_path("telemetry.jsonl")
    with open(path, "w", encoding="utf-8") as f:
        f.write("x" * 2000 + "\n")
    monkeypatch.setattr(telemetry, "TELEMETRY_MAX_BYTES", 1000)
    log = calltel.CallLog(path, now=Clock(100.0))
    log.joined("G", "Alice", False, True, 1)
    assert os.path.getsize(path + ".1") > 2000  # the old file moved aside, at the player's size
    with open(path, encoding="utf-8") as f:
        rows = [json.loads(ln) for ln in f]
    assert [r["ev"] for r in rows] == ["start", "join"] and "Alice" in json.dumps(rows[1])

    def broken(path: str | None, rec: Mapping[str, object]) -> None:
        raise OSError("read-only")

    monkeypatch.setattr(telemetry, "append_telemetry", broken)
    log.joined("G", "Bob", False, True, 2)
    assert log.warned and log.view()["writeFailing"] is True
    monkeypatch.undo()
    log.left("G", "Bob", count=1)
    assert not log.warned


def test_load_tail_rebuilds_sessions_and_marks_a_cut_one() -> None:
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


async def _start(pw: str = "pw") -> tuple[web.AppRunner, str, str, web.Application]:
    app = create_app(default_cfg(), scratch_path(), pw, telemetry_path=scratch_path("telemetry.jsonl"))
    runner, base = await serve(app)
    return runner, base, chat_ws(base), app


async def _call_join(ws: ClientConnection, cid: str) -> None:
    await ws.send(json.dumps({"type": "call-join", "id": cid}))
    while json.loads(await asyncio.wait_for(ws.recv(), 2))["type"] != "call-ok":
        pass


async def _drain_until(ws: ClientConnection, text: str) -> list[ServerMessage]:
    out: list[ServerMessage] = []
    while True:
        m = await recv(ws)
        if m["type"] == "msg" and m["text"] == text:
            return out
        out.append(m)


def test_stats_and_events_over_the_socket_are_stored_never_relayed() -> None:
    async def scenario() -> None:
        runner, base, url, app = await _start()
        log = app[keys.HUB].calllog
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


def test_server_sessions_through_real_calls() -> None:
    async def scenario() -> None:
        runner, base, url, app = await _start()
        log = app[keys.HUB].calllog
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


def test_admin_calls_json_needs_auth_and_carries_rosters() -> None:
    async def scenario() -> None:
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


def test_http_telemetry_refuses_call_types() -> None:
    async def scenario() -> None:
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


def test_admin_page_has_the_calls_section_and_renders_data_as_text() -> None:
    from watchparty import app as w

    html = admin.render_admin(default_cfg(), w.emotesmod.EmoteCache())
    section = html.split("<h2>Calls</h2>")[1].split("</section>")[0]  # (the rest of the Dashboard page)
    assert "/calls.json" in section and "textContent" in section
    assert "innerHTML" not in section and "insertAdjacentHTML" not in section


def test_precompressed_siblings_are_served_to_gzip_clients_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A client that accepts gzip gets the .gz beside a web file, anyone else the plain file.

    The Docker image gzips the served web files (Dockerfile); aiohttp must hand the .gz to a
    client that accepts gzip, keep our headers, and serve the plain file to anyone else.
    """
    import gzip
    import os
    import shutil
    import urllib.request

    src = os.path.join(os.path.dirname(__file__), "..", "..", "web", "call.js")
    shutil.copy(src, tmp_path / "call.js")
    raw = open(src, "rb").read()
    (tmp_path / "call.js.gz").write_bytes(gzip.compress(raw, 9))
    monkeypatch.setattr(settings, "WEB_DIR", str(tmp_path))

    async def scenario() -> None:
        runner, base, url, app = await _start()
        loop = asyncio.get_running_loop()

        def get(enc: str | None) -> tuple[Message, bytes]:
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


def test_lip_sync_skew_is_signed_and_its_heal_is_an_event() -> None:
    # 2026-10-12: avSkewMs is the one signed stat (+ = voice ahead of the picture)
    s = clean_stats({"peer": "bob", "avSkewMs": -412})
    assert s["avSkewMs"] == -412
    assert clean_stats({"peer": "bob", "avSkewMs": 87.6})["avSkewMs"] == 87.6
    for bad in (60001, -60001, True, "x", float("nan"), 10**400):
        assert "avSkewMs" not in clean_stats({"peer": "bob", "avSkewMs": bad})
    # every other number stays non-negative
    assert "rttMs" not in clean_stats({"peer": "bob", "rttMs": -5})
    assert calltel.sanitize_event({"ev": "av-heal", "detail": "skew -912 ms"}) == {
        "ev": "av-heal",
        "detail": "skew -912 ms",
    }


def test_absurd_numbers_in_stats_are_dropped_not_raised() -> None:
    clean = calltel.sanitize_stats({"peer": "Bob", "rttMs": 10**400, "inKbps": 300})
    assert clean == {"peer": "Bob", "inKbps": 300}
