# local-copy.js (party copies) is loaded by the overlay from the watchparty origin like call.js;
# the server serves web/ from an allowlist and every browser test loads it some other way, so
# only this test notices a 404.
import asyncio
import aiohttp
from helpers import default_cfg, scratch_path, serve
from watchparty.app import create_app


def test_local_copy_js_is_served_like_the_other_overlay_assets():
    async def scenario():
        runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/local-copy.js")
            assert r.status == 200
            assert "no-cache" in r.headers.get("Cache-Control", "")
            assert r.headers.get("Access-Control-Allow-Origin") == "*"
            assert "__wpLcStarted" in await r.text()
        await runner.cleanup()

    asyncio.run(scenario())


# ---- /copies/slot: one conversion at a time ----
import json
from watchparty.media import copies
from watchparty.media import liveaudio

ITEM_A, ITEM_B = "85bf5a793047af6ad04258be4ff9ffb2", "38e9bc40b37a1fc0fd03cb49220692e3"
DL = {"device": "dev-alice-wpcopy", "session": "wpcopy1"}


def test_copy_slot_rules():
    s = copies.CopySlot(ttl=90)
    assert s.view(0) == {"busy": False}
    ok, lease, old = s.take("alice", "tokA", ITEM_A, "Dune", 5, DL, 100)
    assert ok and old is None and lease["user"] == "alice"
    ok, view, _ = s.take("bob", "tokB", ITEM_B, "Heat", 5, None, 130)
    assert not ok and view == {"busy": True, "user": "alice", "name": "Dune", "item": ITEM_A, "secs": 30}
    ok, view, _ = s.take("alice", "tokA", ITEM_B, "Heat", 5, None, 130)
    assert not ok, "one account can't run two conversions either"
    ok, again, old = s.take("alice", "tokA", ITEM_A, "Dune", 5, DL, 140)  # a reload / retry
    assert ok and old is lease and again["id"] != lease["id"]
    assert not s.renew(lease["id"], 150) and s.renew(again["id"], 150)  # the old booking is dead
    assert s.expire(150 + 89) is None and s.expire(150 + 90) is again  # lapses TTL after its renew
    assert s.view(300) == {"busy": False}
    ok, b, _ = s.take("bob", "tokB", ITEM_B, "Heat", 5, None, 300)
    assert ok and s.free("not-a-lease-id-at-all") is None and s.free(b["id"]) is b and s.lease is None


def _slot_app(identity=None, cfg=None):
    calls = []

    async def cleanup(token, device, session):
        calls.append((token, device, session))
        return 204

    async def whoami(token):
        return (
            {"tokenAlice-1234": "alice", "tokenBob-12345": "bob"}.get(token, "") if token != "tokenDown-1234" else None
        )

    app = create_app(cfg or default_cfg(), scratch_path(), "", identity_check=identity or whoami, copy_cleanup=cleanup)
    return app, calls


def test_copy_slot_endpoints_book_refuse_renew_free_and_lapse():
    async def scenario():
        app, calls = _slot_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:

            async def post(body):
                # what the overlay sends: a text/plain string body (no preflight)
                r = await s.post(
                    base + "/copies/slot", data=json.dumps(body), headers={"Content-Type": "text/plain;charset=UTF-8"}
                )
                assert r.headers.get("Access-Control-Allow-Origin") == "*"
                return r.status, await r.json()

            async def get():
                r = await s.get(base + "/copies/slot")
                assert r.headers.get("Access-Control-Allow-Origin") == "*"
                return await r.json()

            assert await get() == {"busy": False}
            st, j = await post(
                {"op": "take", "token": "tokenAlice-1234", "item": ITEM_A, "name": "Dune", "size": 4e10, "dl": DL}
            )
            assert st == 200 and j["ok"] and j["ttl"] == 90
            lease = j["lease"]
            g = await get()
            assert g["busy"] and g["user"] == "alice" and g["name"] == "Dune" and "token" not in json.dumps(g)
            st, j = await post({"op": "take", "token": "tokenBob-12345", "item": ITEM_B, "name": "Heat", "dl": DL})
            assert st == 409 and j["busy"]["user"] == "alice" and j["busy"]["name"] == "Dune"
            assert (await post({"op": "take", "token": "nobody-123456", "item": ITEM_B}))[0] == 403  # Jellyfin: no user
            assert (await post({"op": "take", "token": "tokenDown-1234", "item": ITEM_B}))[
                0
            ] == 503  # Jellyfin unreachable
            assert (await post({"op": "take", "token": "tokenBob-12345", "item": "not-an-id"}))[0] == 400
            assert (await post({"op": "steal"}))[0] == 400
            assert (await post({"op": "renew", "lease": lease}))[0] == 200
            assert (await post({"op": "renew", "lease": "x" * 24}))[0] == 404
            # freeing stops the encoding (a second stop after the overlay's own is harmless)
            st, j = await post({"op": "free", "lease": lease})
            assert st == 200 and j["ok"] and (await get()) == {"busy": False}
            await asyncio.sleep(0.05)
            assert calls == [("tokenAlice-1234", "dev-alice-wpcopy", "wpcopy1")]
            # bob books; his tab closes (no renew): the booking lapses and the server stops his encoding
            st, j = await post(
                {
                    "op": "take",
                    "token": "tokenBob-12345",
                    "item": ITEM_B,
                    "name": "Heat",
                    "dl": {"device": "dev-bob-wpcopy", "session": "s2"},
                }
            )
            assert st == 200
            app["copy_slot"].lease["expires"] = 0
            assert (await get()) == {"busy": False}
            await asyncio.sleep(0.05)
            assert calls[-1] == ("tokenBob-12345", "dev-bob-wpcopy", "s2")
            # a booking without download ids (nothing to stop) frees cleanly too
            st, j = await post(
                {"op": "take", "token": "tokenBob-12345", "item": ITEM_B, "dl": {"device": "bad id!", "session": "s"}}
            )
            assert st == 200 and app["copy_slot"].lease["dl"] is None
            assert (await post({"op": "free", "lease": j["lease"]}))[1]["ok"] and len(calls) == 2
        await runner.cleanup()

    asyncio.run(scenario())


def test_copy_slot_off_with_party_copies_off():
    async def scenario():
        cfg = default_cfg()
        cfg["partyCopies"] = False
        app, _ = _slot_app(cfg=cfg)
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/copies/slot", data=json.dumps({"op": "take", "token": "tokenAlice-1234", "item": ITEM_A})
            )
            assert r.status == 403
            assert (await (await s.get(base + "/copies/slot")).json()) == {"busy": False, "off": True}
        await runner.cleanup()

    asyncio.run(scenario())


def test_copy_slot_without_jellyfin_auth_trusts_the_name():
    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "", identity_check=None)
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/copies/slot", data=json.dumps({"op": "take", "user": "carol", "item": ITEM_A, "name": "Dune"})
            )
            assert r.status == 200
            assert (await (await s.get(base + "/copies/slot")).json())["user"] == "carol"
        await runner.cleanup()

    asyncio.run(scenario())


# ---- party-copy notices (ntfy) ----


def test_copy_notice_texts():
    lease = {"user": "alice", "name": "Dune", "size": 5.69e8, "since": 0}
    assert copies.copy_notice("taken", lease, 0) == (
        "alice started a party copy",
        "Dune (about 569 MB)",
        2,
        ["arrow_down"],
    )
    assert copies.copy_notice("taken", lease, 0, again=True)[0] == "alice is converting a party copy again"
    assert copies.copy_notice("taken", dict(lease, auto=True), 0)[:2] == (
        "alice is downloading the next episode",
        "Dune (about 569 MB)",
    )
    t, m, p, _ = copies.copy_notice("lapsed", lease, 180)
    assert t == "alice's party copy stopped checking in" and "after 3 min" in m and p == 3
    assert copies.copy_notice("freed", lease, 610, outcome="done", size=4.2e9)[:2] == (
        "alice's party copy is ready",
        "Dune (4.2 GB in 10 min)",
    )
    assert copies.copy_notice("freed", lease, 40, outcome="stopped")[:3] == (
        "alice stopped a party copy",
        "Dune, after 40 s",
        2,
    )
    assert (
        copies.copy_notice("freed", lease, 40, outcome="failed", detail="out of storage space.")[1]
        == "Dune: out of storage space., after 40 s"
    )
    assert copies.copy_notice("freed", lease, 40)[0] == "alice finished or stopped a party copy"  # an older overlay
    assert copies.copy_notice("replaced", lease, 40) is None


def test_copy_slot_notices_follow_the_booking():
    async def scenario():
        sent = []

        async def notify(title, message, priority, tags):
            sent.append(title)

        app = create_app(default_cfg(), scratch_path(), "", identity_check=_who, copy_cleanup=_nop, copy_notify=notify)
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:

            async def post(body):
                r = await s.post(base + "/copies/slot", data=json.dumps(body))
                return r.status, await r.json()

            take = {"op": "take", "token": "tokenAlice-1234", "item": ITEM_A, "name": "Dune", "size": 5e8, "dl": DL}
            _, j = await post(dict(take, item=ITEM_B, auto=True))  # the overlay's next-episode download
            assert app["copy_slot"].lease["auto"] is True
            await post({"op": "free", "lease": j["lease"], "outcome": "done"})
            _, j = await post(dict(take, auto="yes"))  # only a JSON true counts
            assert app["copy_slot"].lease["auto"] is False
            await post({"op": "free", "lease": j["lease"], "outcome": "stopped"})
            app["copy_ended"].clear()
            _, j = await post(take)
            assert (await post({"op": "renew", "lease": j["lease"]}))[0] == 200
            await post({"op": "free", "lease": j["lease"], "outcome": "done", "bytes": 4.9e8})
            _, j = await post(take)  # the same copy again, soon after
            _, j = await post(take)  # a reload while booked: replaced
            await post({"op": "free", "lease": j["lease"], "outcome": "explode", "why": "x"})  # unknown -> no outcome
            _, j = await post(take)
            app["copy_slot"].lease["expires"] = 0
            await s.get(base + "/copies/slot")  # lapses it
            await asyncio.sleep(0.05)
            assert sent == [
                "alice is downloading the next episode",
                "alice's party copy is ready",
                "alice started a party copy",
                "alice stopped a party copy",
                "alice started a party copy",
                "alice's party copy is ready",
                "alice is converting a party copy again",
                "alice is converting a party copy again",
                "alice finished or stopped a party copy",
                "alice is converting a party copy again",
                "alice's party copy stopped checking in",
            ]
        await runner.cleanup()

    asyncio.run(scenario())


def test_copy_slot_log_says_why_a_copy_failed(caplog):
    # 2026-11-08: the log said only outcome=failed; the why ('probe') was in the push notice alone
    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "", identity_check=_who, copy_cleanup=_nop)
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:

            async def post(body):
                r = await s.post(base + "/copies/slot", data=json.dumps(body))
                return await r.json()

            take = {"op": "take", "token": "tokenAlice-1234", "item": ITEM_A, "name": "Dune", "size": 5e8, "dl": DL}
            with caplog.at_level("INFO", logger="watchparty"):
                j = await post(take)
                await post(
                    {
                        "op": "free",
                        "lease": j["lease"],
                        "outcome": "failed",
                        "why": "couldn't check it (no answer in 30 s).",
                    }
                )
                j = await post(dict(take, item=ITEM_B))
                await post({"op": "free", "lease": j["lease"], "outcome": "done"})
        await runner.cleanup()

    asyncio.run(scenario())
    freed = [r.getMessage() for r in caplog.records if r.getMessage().startswith("copy slot freed")]
    assert len(freed) == 2
    assert freed[0].endswith('outcome=failed why="couldn\'t check it (no answer in 30 s)."')
    assert freed[1].endswith("outcome=done")


def test_copy_slot_works_when_ntfy_is_down():
    async def scenario():
        async def notify(*a):
            raise OSError("ntfy down")

        app = create_app(default_cfg(), scratch_path(), "", identity_check=_who, copy_cleanup=_nop, copy_notify=notify)
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/copies/slot", data=json.dumps({"op": "take", "token": "tokenAlice-1234", "item": ITEM_A})
            )
            assert r.status == 200
            lease = (await r.json())["lease"]
            r = await s.post(base + "/copies/slot", data=json.dumps({"op": "free", "lease": lease, "outcome": "done"}))
            assert r.status == 200 and (await r.json())["ok"]
            await asyncio.sleep(0.05)
        await runner.cleanup()

    asyncio.run(scenario())


def test_no_notices_without_ntfy_configured():
    assert create_app(default_cfg(), scratch_path(), "")["copy_notify"] is None


async def _who(token):
    return {"tokenAlice-1234": "alice"}.get(token, "")


async def _nop(*a):
    return 204


def test_ntfy_publish_wire_format(monkeypatch):
    from aiohttp import web

    async def scenario():
        got = []

        async def root(request):
            got.append((request.path, request.headers.get("Authorization"), await request.json()))
            return web.json_response({"id": "x"})

        app = web.Application()
        app.add_routes([web.post("/", root)])
        runner, base = await serve(app)
        monkeypatch.setattr(copies, "NTFY_URL", base)
        monkeypatch.setattr(copies, "NTFY_TOKEN", "tk_secret")
        monkeypatch.setattr(copies, "NTFY_TOPIC", "server-watchparty")
        assert await copies.ntfy_publish("alice started a party copy", "Dune", 2, ["arrow_down"]) == 200
        monkeypatch.setattr(copies, "NTFY_URL", "http://127.0.0.1:9")  # nothing listens: no raise
        assert await copies.ntfy_publish("t", "m", 3, []) is None
        await runner.cleanup()
        assert got == [
            (
                "/",
                "Bearer tk_secret",
                {
                    "topic": "server-watchparty",
                    "title": "alice started a party copy",
                    "message": "Dune",
                    "priority": 2,
                    "tags": ["arrow_down"],
                },
            )
        ]

    asyncio.run(scenario())


# ---- /copies/audio: another audio track, live, beside a copy ----
import os
import sys

FAKE_FFMPEG = [sys.executable, os.path.join(os.path.dirname(__file__), "fake_ffmpeg.py")]


def _live_app(live_cmd=FAKE_FFMPEG, cfg=None):
    return create_app(
        cfg or default_cfg(), scratch_path(), "", identity_check=_who_live, copy_cleanup=_nop, audio_cmd=live_cmd
    )


async def _who_live(token):
    return None if token == "tokenDown-1234" else {"tokenAlice-1234": "alice", "tokenBob-12345": "bob"}.get(token, "")


def test_live_audio_is_off_without_ffmpeg():
    async def scenario():
        runner, base = await serve(_live_app(live_cmd=None))
        async with aiohttp.ClientSession() as s:
            assert (await (await s.get(base + "/config.json")).json())["liveAudio"] is False
            r = await s.post(
                base + "/copies/audio/ticket", data=json.dumps({"token": "tokenAlice-1234", "item": ITEM_A})
            )
            assert r.status == 403
        await runner.cleanup()

    asyncio.run(scenario())


def test_live_audio_ticket_then_one_track_from_the_original():
    async def scenario():
        app = _live_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            assert (await (await s.get(base + "/config.json")).json())["liveAudio"] is True

            async def ticket(token, item=ITEM_A):
                r = await s.post(
                    base + "/copies/audio/ticket",
                    data=json.dumps({"token": token, "item": item}),
                    headers={"Content-Type": "text/plain;charset=UTF-8"},
                )
                assert r.headers.get("Access-Control-Allow-Origin") == "*"
                return r.status, await r.json()

            assert (await ticket("nobody-123456"))[0] == 403  # Jellyfin: no such sign-in
            assert (await ticket("tokenDown-1234"))[0] == 503  # Jellyfin unreachable
            assert (await ticket("tokenAlice-1234", "not-an-id"))[0] == 400
            st, j = await ticket("tokenAlice-1234")
            assert st == 200 and j["ok"] and j["ttl"] > 3600
            t = j["ticket"]
            assert (await s.get(base + "/copies/audio?t=" + "x" * 24 + "&a=1&start=0")).status == 403
            assert (await s.get(base + "/copies/audio?t=%s&a=99&start=0" % t)).status == 400
            assert (await s.get(base + "/copies/audio?t=%s&a=1&start=-4" % t)).status == 400
            r = await s.get(base + "/copies/audio?t=%s&a=1&start=12.5" % t)
            assert r.status == 200 and r.headers["Content-Type"] == "audio/aac"
            args = json.loads(await r.content.readline())
            assert args[args.index("-map") + 1] == "0:a:1" and args[args.index("-ss") + 1] == "12.500"
            assert args[args.index("-headers") + 1] == "X-Emby-Token: tokenAlice-1234\r\n"
            src = args[args.index("-i") + 1]
            assert src.endswith("/Items/%s/Download" % ITEM_A) and "tokenAlice" not in src  # the token is a header
            assert "-readrate_initial_burst" in args and args[args.index("-readrate") + 1] == "1.25"
            assert args[-3:] == ["-f", "adts", "pipe:1"]
            assert len(await r.content.read(8192)) > 0
            # a seek: a new request on the same ticket ends the stream before
            r2 = await s.get(base + "/copies/audio?t=%s&a=1&start=300" % t)
            assert json.loads(await r2.content.readline())[args.index("-ss") + 1] == "300.000"
            await asyncio.wait_for(r.content.read(), 5)
            assert r.content.at_eof(), "the first stream ended when the second began"
            proc = app["audio_tickets"][t]["proc"]
            assert proc is not None and proc.returncode is None
            r2.close()
            await asyncio.sleep(0.3)
            assert proc.returncode is not None, "the viewer left: ffmpeg is gone"
        await runner.cleanup()

    asyncio.run(scenario())


def test_live_audio_answers_busy_when_ffmpeg_wont_start(monkeypatch):
    async def scenario():
        app = _live_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/copies/audio/ticket", data=json.dumps({"token": "tokenAlice-1234", "item": ITEM_A})
            )
            t = (await r.json())["ticket"]
            real = liveaudio.audio_cmd
            monkeypatch.setattr(liveaudio, "audio_cmd", lambda *a, **k: ["/nonexistent/ffmpeg"])  # gone since startup
            r = await s.get(base + "/copies/audio?t=%s&a=0&start=0" % t)
            assert r.status == 503 and r.headers.get("Access-Control-Allow-Origin") == "*"
            assert app["audio_tickets"][t]["proc"] is None
            monkeypatch.setattr(liveaudio, "audio_cmd", real)  # the ticket still works once ffmpeg does
            r = await s.get(base + "/copies/audio?t=%s&a=0&start=0" % t)
            assert r.status == 200 and json.loads(await r.content.readline())
            r.close()
        await runner.cleanup()

    asyncio.run(scenario())


def test_live_audio_caps_tracks_and_ends_them_on_shutdown(monkeypatch):
    monkeypatch.setattr(liveaudio, "AUDIO_MAX", 1)

    async def scenario():
        app = _live_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            tk = []
            for tok in ("tokenAlice-1234", "tokenBob-12345"):
                r = await s.post(base + "/copies/audio/ticket", data=json.dumps({"token": tok, "item": ITEM_A}))
                tk.append((await r.json())["ticket"])
            r1 = await s.get(base + "/copies/audio?t=%s&a=0&start=0" % tk[0])
            await r1.content.readline()
            assert (await s.get(base + "/copies/audio?t=%s&a=0&start=0" % tk[1])).status == 503
            proc = app["audio_tickets"][tk[0]]["proc"]
            await runner.cleanup()
            await asyncio.sleep(0.2)
            assert proc.returncode is not None

    asyncio.run(scenario())


def test_live_audio_logs_why_a_track_never_sounded(monkeypatch, caplog):
    monkeypatch.setenv("FAKE_FFMPEG_MODE", "fail")

    async def scenario():
        app = _live_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/copies/audio/ticket", data=json.dumps({"token": "tokenAlice-1234", "item": ITEM_A})
            )
            t = (await r.json())["ticket"]
            with caplog.at_level("WARNING", logger="watchparty"):
                r = await s.get(base + "/copies/audio?t=%s&a=1&start=9.2" % t)
                assert r.status == 200 and await r.read() == b""
            assert app["audio_tickets"][t]["proc"] is None
        await runner.cleanup()

    asyncio.run(scenario())
    msg = [r.getMessage() for r in caplog.records if "no sound" in r.getMessage()]
    assert len(msg) == 1 and "user=alice" in msg[0] and "ffmpeg exited 1" in msg[0]
    assert "matches no streams. | To ignore this" in msg[0]  # ffmpeg's own words, one line
    assert "tokenAlice" not in msg[0]


def test_live_audio_ends_a_silent_ffmpeg_and_one_whose_listener_left(monkeypatch, caplog):
    monkeypatch.setenv("FAKE_FFMPEG_MODE", "silent")
    monkeypatch.setattr(liveaudio, "AUDIO_FIRST_S", 0.6)
    monkeypatch.setattr(liveaudio, "AUDIO_POLL_S", 0.2)

    async def scenario():
        app = _live_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/copies/audio/ticket", data=json.dumps({"token": "tokenAlice-1234", "item": ITEM_A})
            )
            t = (await r.json())["ticket"]
            with caplog.at_level("WARNING", logger="watchparty"):
                r = await s.get(base + "/copies/audio?t=%s&a=0&start=0" % t)
                proc = app["audio_tickets"][t]["proc"]
                assert await asyncio.wait_for(r.read(), 5) == b""  # given up, not held open
                await asyncio.sleep(0.1)
                assert proc.returncode is not None and app["audio_tickets"][t]["proc"] is None
                # the listener leaves before any sound: noticed without a write
                r = await s.get(base + "/copies/audio?t=%s&a=0&start=0" % t)
                proc = app["audio_tickets"][t]["proc"]
                r.close()
                for _ in range(20):
                    await asyncio.sleep(0.05)
                    if proc.returncode is not None:
                        break
                assert proc.returncode is not None
        await runner.cleanup()

    asyncio.run(scenario())
    msgs = [r.getMessage() for r in caplog.records if "no sound" in r.getMessage()]
    assert any("no sound after" in m for m in msgs) and any("the listener left" in m for m in msgs)


def test_live_audio_off_with_party_copies_off():
    async def scenario():
        cfg = default_cfg()
        cfg["partyCopies"] = False
        runner, base = await serve(_live_app(cfg=cfg))
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                base + "/copies/audio/ticket", data=json.dumps({"token": "tokenAlice-1234", "item": ITEM_A})
            )
            assert r.status == 403
        await runner.cleanup()

    asyncio.run(scenario())


# ---- /copies/prefs: Streaming only outside party rooms, per Jellyfin account ----
def test_streaming_only_follows_the_account_not_the_browser():
    async def scenario():
        app, _ = _slot_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:

            async def post(body):
                r = await s.post(
                    base + "/copies/prefs", data=json.dumps(body), headers={"Content-Type": "text/plain;charset=UTF-8"}
                )
                return r.status, await r.json()

            assert await post({"token": "tokenAlice-1234"}) == (200, {"ok": True, "streamOnly": False, "set": False})
            # the name a body claims is ignored: who it is is whose token it is
            assert (await post({"token": "tokenAlice-1234", "user": "bob", "streamOnly": True}))[1][
                "streamOnly"
            ] is True
            assert await post({"token": "tokenAlice-1234"}) == (
                200,
                {"ok": True, "streamOnly": True, "set": True},
            )  # another browser
            assert (await post({"token": "tokenBob-12345"}))[1] == {"ok": True, "streamOnly": False, "set": False}
            assert app["hub"].profiles.stream_only("alice") is True and app["hub"].profiles.stream_only("bob") is None
            assert (await post({"token": "nope-nope-nope"}))[0] == 403
            assert (await post({"token": "tokenDown-1234"}))[0] == 503
            assert (await post({"token": "tokenAlice-1234", "streamOnly": "yes"}))[1][
                "streamOnly"
            ] is True  # not a bool: a read
            r = await s.options(base + "/copies/prefs")
            assert r.status == 204 and r.headers.get("Access-Control-Allow-Origin") == "*"
        await runner.cleanup()

    asyncio.run(scenario())


# ---- /copies/rooms: what the party rooms are on (a watched copy of one stays) ----
def test_copies_rooms_lists_the_items_of_the_rooms_the_viewer_may_join():
    async def scenario():
        app, _ = _slot_app()
        runner, base = await serve(app)
        hub = app["hub"]
        on, idle, private = (
            hub.parties.create("alice", "On", [])[0],
            hub.parties.create("alice", "Idle", [])[0],
            hub.parties.create("alice", "Mine", [], access="list", allowed=["alice"])[0],
        )
        hub.rooms["room:" + on].party.timeline.load(1, set(), ("alice", ""), "a" * 32)
        hub.rooms["room:" + private].party.timeline.load(1, set(), ("alice", ""), "b" * 32)
        async with aiohttp.ClientSession() as s:

            async def post(body):
                r = await s.post(
                    base + "/copies/rooms", data=json.dumps(body), headers={"Content-Type": "text/plain;charset=UTF-8"}
                )
                return r.status, await r.json()

            assert await post({"token": "tokenAlice-1234"}) == (200, {"ok": True, "items": ["a" * 32, "b" * 32]})
            assert await post({"token": "tokenBob-12345"}) == (
                200,
                {"ok": True, "items": ["a" * 32]},
            )  # not invited to Mine
            assert (await post({"token": "nope-nope-nope"}))[0] == 403
            assert (await post({"token": "tokenDown-1234"}))[0] == 503
            r = await s.options(base + "/copies/rooms")
            assert r.status == 204 and r.headers.get("Access-Control-Allow-Origin") == "*"
        assert idle
        await runner.cleanup()

    asyncio.run(scenario())


def test_one_account_cant_take_every_live_audio_ticket(monkeypatch):
    # 256 tickets lasting 6 h, server-wide: one account asking in a loop turned live audio off for everyone
    monkeypatch.setattr(liveaudio, "AUDIO_TICKETS_PER_USER", 3)

    async def scenario():
        app = _live_app()
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:

            async def take(tok):
                r = await s.post(base + "/copies/audio/ticket", data=json.dumps({"token": tok, "item": ITEM_A}))
                return (await r.json())["ticket"]

            alice = [await take("tokenAlice-1234") for _ in range(5)]
            mine = [k for k, t in app["audio_tickets"].items() if t["user"] == "alice"]
            assert mine == alice[-3:]  # her own oldest went, newest first kept
            bob = await take("tokenBob-12345")
            assert bob in app["audio_tickets"]  # and nobody else's
        await runner.cleanup()

    asyncio.run(scenario())
