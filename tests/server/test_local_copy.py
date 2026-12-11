# local-copy.js (party copies) is loaded by the overlay from the watchparty origin like call.js;
# the server serves web/ from an allowlist and every browser test loads it some other way, so
# only this test notices a 404.
import asyncio
import aiohttp
from helpers import default_cfg, scratch_path, serve
from watchparty.app import create_app


def test_local_copy_js_is_served_like_the_other_assets():
    async def scenario():
        runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/local-copy.js")
            assert r.status == 200
            assert "no-cache" in r.headers.get("Cache-Control", "")
            assert "Access-Control-Allow-Origin" not in r.headers  # same-origin only (no Jellyfin page fetches it)
            assert "__wpLcStarted" in await r.text()
        await runner.cleanup()

    asyncio.run(scenario())


# ---- /copies/slot: one conversion at a time ----
import json
from watchparty.media import copies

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
                # what local-copy.js sends: a text/plain string body
                r = await s.post(
                    base + "/copies/slot", data=json.dumps(body), headers={"Content-Type": "text/plain;charset=UTF-8"}
                )
                assert r.headers.get("Cache-Control") == "no-store"
                return r.status, await r.json()

            async def get():
                r = await s.get(base + "/copies/slot")
                assert r.headers.get("Cache-Control") == "no-store"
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
    # the default sends to the ntfy server /admin names, read at each notice: none named, none sent
    app = create_app(default_cfg(), scratch_path(), "")
    assert app["copy_notify"] is copies.ntfy_publish and not app["config"]["ntfyUrl"]
    lease = {"user": "alice", "name": "Dune", "since": 0, "auto": False}
    copies._copy_notify(app, "taken", lease, 5)
    assert not app["copy_tasks"]


async def _who(token):
    return {"tokenAlice-1234": "alice"}.get(token, "")


async def _nop(*a):
    return 204


def test_ntfy_publish_wire_format():
    from aiohttp import web

    async def scenario():
        got = []

        async def root(request):
            got.append((request.path, request.headers.get("Authorization"), await request.json()))
            return web.json_response({"id": "x"})

        app = web.Application()
        app.add_routes([web.post("/", root)])
        runner, base = await serve(app)
        cfg = dict(default_cfg(), ntfyUrl=base, ntfyToken="tk_secret", ntfyTopic="server-watchparty")
        assert await copies.ntfy_publish(cfg, "alice started a party copy", "Dune", 2, ["arrow_down"]) == 200
        cfg["ntfyUrl"] = "http://127.0.0.1:9"  # nothing listens: no raise
        assert await copies.ntfy_publish(cfg, "t", "m", 3, []) is None
        assert await copies.ntfy_publish(default_cfg(), "t", "m", 3, []) is None  # (none set: nothing sent)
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
        assert idle
        await runner.cleanup()

    asyncio.run(scenario())
