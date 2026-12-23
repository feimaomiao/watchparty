"""GIF search on KLIPY (room/gifsearch.py): who is handed the host's key and who isn't, what the rooms
hear when it changes, and that it is written nowhere but config.json. Every key here is made up, and
KLIPY is never called."""

import asyncio
import contextlib
import json
import logging
import os
import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, recv_type, scratch_path, start, until_mark
from test_settings import _basic
from watchparty import config as cfgmod
from watchparty.app import AccessLog, create_app

KEY, KEY2 = "MADEUPkey-one_111", "MADEUPkey-two_222"
TOKENS = {"tok-alice-0001": "alice", "tok-bob-00002": "bob", "tok-carol-0003": "carol"}
ALICE, BOB, CAROL = TOKENS


class Server:
    """The app with sign-in on, asking `jellyfin` ({token: name}; None: it can't be asked) who a token is."""

    def __init__(self, base, app, s):
        self.base, self.app, self.s = base, app, s
        self.jellyfin: dict | None = dict(TOKENS)

    async def whoami(self, token):
        return None if self.jellyfin is None else self.jellyfin.get(token, "")

    async def ask(self, token, rid="group1", **headers):
        h = {"X-Jellyfin-Token": token, **headers} if token else headers
        r = await self.s.post(self.base + "/rooms/%s/gif-search" % rid, headers=h)
        return r.status, (await r.json() if r.status == 200 else await r.text())

    async def save(self, **settings):
        r = await self.s.post(self.base + "/admin", json=settings, headers=_basic("pw"))
        return r.status, await r.text()

    @contextlib.asynccontextmanager
    async def page(self, token, rid="group1"):
        """A room page's socket, and its `joined`."""
        async with websockets.connect(chat_ws(self.base)) as ws:
            await ws.send(json.dumps({"type": "hello", "groupId": "room:" + rid, "token": token}))
            yield ws, await recv_type(ws, "joined")


def run(scenario, key=KEY, signed_in=True, **kw):
    async def main():
        cfg = dict(default_cfg(), klipyKey=key)
        kw.setdefault("config", scratch_path())
        path = kw.pop("config")
        async with aiohttp.ClientSession() as s:
            srv = Server("", None, s)
            srv.app = create_app(cfg, path, "pw", identity_check=srv.whoami if signed_in else None, **kw)
            runner = web.AppRunner(srv.app, access_log_class=AccessLog)
            srv.base = await start(runner)
            try:
                await scenario(srv)
            finally:
                await runner.cleanup()

    asyncio.run(main())


def test_someone_in_the_room_gets_the_key_and_the_pages_only_its_id():
    async def scenario(srv):
        async with srv.page(ALICE) as (_, j):
            r = await srv.s.post(srv.base + "/rooms/group1/gif-search", headers={"X-Jellyfin-Token": ALICE})
            assert r.status == 200 and r.headers["Cache-Control"] == "no-store"
            assert await r.json() == {"key": KEY, "id": j["gifSearch"]}
            assert j["gifSearch"] and KEY not in json.dumps(j)

    run(scenario)


def test_nobody_else_gets_it():
    async def scenario(srv):
        async with srv.page(ALICE) as (a, _):
            for token, headers in (("", {}), ("", {"X-Watchparty-User": "alice"}), ("tok-nobody-09", {})):
                assert (await srv.ask(token, **headers))[0] == 401
            assert (await srv.ask(BOB))[0] == 403  # signed in, and not in the room
            assert (await srv.ask(ALICE, rid="group2"))[0] == 404  # no such room
            async with srv.page(BOB, "group2"):
                assert (await srv.ask(BOB, rid="group2"))[0] == 200
                assert (await srv.ask(BOB))[0] == 403  # in another room only
                assert (await srv.ask(ALICE, rid="group2"))[0] == 403
            async with srv.page(BOB) as (b, _):
                assert (await srv.ask(BOB))[0] == 200
                # invite-only now: he may not join, even while his socket is still being closed
                srv.app["hub"].rooms["room:group1"].party.meta.update(access="list", allowed=[], by="alice")
                assert (await srv.ask(BOB))[0] == 403 and not b.close_code
                assert (await srv.ask(ALICE))[0] == 200
            await until_mark(a)

    run(scenario)


def test_jellyfin_is_asked_afresh_each_time():
    async def scenario(srv):
        async with srv.page(BOB), srv.page(ALICE):
            assert (await srv.ask(BOB))[0] == 200
            del srv.jellyfin[BOB]  # the host disables his account
            assert (await srv.app["hub"].ident.whoami(BOB)) == "bob"  # (the other routes still know him)
            assert (await srv.ask(BOB))[0] == 401
            srv.jellyfin = None
            assert (await srv.ask(ALICE))[0] == 503

    run(scenario)


def test_an_answer_from_before_he_was_disabled_does_not_count():
    async def scenario(srv):
        async with srv.page(BOB):
            ident, asked, arrives = srv.app["hub"].ident, asyncio.Event(), asyncio.Event()
            whoami = ident.check

            async def on_its_way(token):
                name = await whoami(token)
                asked.set()
                await arrives.wait()
                return name

            ident.forget()
            ident.check = on_its_way
            earlier = asyncio.create_task(ident.whoami(BOB))
            await asked.wait()
            ident.check = whoami
            del srv.jellyfin[BOB]
            assert (await asyncio.wait_for(srv.ask(BOB), 2))[0] == 401
            arrives.set()
            assert await earlier == "bob"

    run(scenario)


def test_what_changed_while_jellyfin_was_asked_counts():
    async def scenario(srv):
        async with srv.page(ALICE) as (a, j):
            whoami, saves = srv.app["hub"].ident.check, [{"klipyKey": KEY2}, {"klipyKey": ""}]

            async def slow(token):
                assert (await srv.save(**saves.pop(0)))[0] == 200
                return await whoami(token)

            srv.app["hub"].ident.check = slow
            status, got = await srv.ask(ALICE)
            assert status == 200 and got == {"key": KEY2, "id": (await recv_type(a, "gif-search"))["id"]}
            assert got["id"] != j["gifSearch"]
            assert (await srv.ask(ALICE))[0] == 404

    run(scenario)


def test_changing_or_clearing_the_key_tells_every_room():
    async def scenario(srv):
        async with srv.page(ALICE) as (a, j), srv.page(BOB, "group2") as (b, j2):
            ids = [j["gifSearch"]]
            assert j2["gifSearch"] == ids[0]
            for key in (KEY2, KEY):  # (the first one again: a new id all the same)
                assert (await srv.save(klipyKey=key))[0] == 200
                heard = [await recv_type(ws, "gif-search") for ws in (a, b)]
                assert heard[0] == heard[1] == {"type": "gif-search", "id": heard[0]["id"]}
                ids.append(heard[0]["id"])
                assert (await srv.ask(ALICE))[1] == {"key": key, "id": ids[-1]}
            assert len(set(ids)) == 3
            async with srv.page(CAROL) as (_, j3):
                assert j3["gifSearch"] == ids[-1]
            # a save that leaves it alone says nothing
            await until_mark(a)
            assert (await srv.save(instanceName="Friday"))[0] == 200
            assert "gif-search" not in [f["type"] for f in await until_mark(a)]
            assert (await srv.save(klipyKey=""))[0] == 200
            for ws in (a, b):
                assert await recv_type(ws, "gif-search") == {"type": "gif-search", "id": None}
            assert (await srv.ask(ALICE))[0] == 404
            async with srv.page(CAROL) as (_, j3):
                assert j3["gifSearch"] is None

    run(scenario)


@pytest.mark.parametrize("key, signed_in", [("", True), (KEY, False)])
def test_no_key_or_no_sign_in_is_no_search(key, signed_in):
    async def scenario(srv):
        async with websockets.connect(chat_ws(srv.base)) as ws:
            await ws.send(json.dumps({"type": "hello", "groupId": "room:group1", "user": "alice", "token": ALICE}))
            assert (await recv_type(ws, "joined"))["gifSearch"] is None
            status, says = await srv.ask(ALICE, **{"X-Watchparty-User": "alice"})
            assert status == 404 and KEY not in says

    run(scenario, key, signed_in)


def test_turning_the_sign_in_on_brings_the_search():
    async def scenario(srv):
        srv.app["config"]["jellyfinAuth"] = False
        async with websockets.connect(chat_ws(srv.base)) as ws:
            await ws.send(json.dumps({"type": "hello", "groupId": "room:group1", "user": "alice"}))
            await recv_type(ws, "joined")
            assert (await srv.save(jellyfinAuth=True))[0] == 200
            assert (await recv_type(ws, "gif-search"))["id"]

    run(scenario, signed_in=False)


def test_the_log_says_who_got_which_key_once(caplog):
    caplog.set_level(logging.INFO)

    def given():
        return [r.getMessage().split("given ")[1] for r in caplog.records if "key given" in r.getMessage()]

    async def scenario(srv):
        async with srv.page(ALICE) as (_, j), srv.page(BOB):
            for token in (ALICE, ALICE, BOB, ALICE):
                assert (await srv.ask(token))[0] == 200
            assert given() == ["user=%s key-id=%s" % (u, j["gifSearch"]) for u in ("alice", "bob")]
            await srv.save(klipyKey=KEY2)
            _, got = await srv.ask(ALICE)
            assert given()[2:] == ["user=alice key-id=%s" % got["id"]]

    run(scenario)


def test_the_key_is_written_nowhere_but_the_settings_file(caplog):
    caplog.set_level(logging.DEBUG)
    config = scratch_path()
    folder = os.path.dirname(config)
    at = lambda name: os.path.join(folder, name)
    said = []

    async def scenario(srv):
        assert (await srv.save(klipyKey=KEY))[0] == 200
        async with srv.page(ALICE) as (a, j):
            assert (await srv.ask(ALICE))[1]["key"] == KEY
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            said.append(json.dumps([j, await recv_type(a, "msg")]))
            for path, headers in (
                ("/config.json", {}),
                ("/rooms.json", {"X-Jellyfin-Token": ALICE}),
                ("/profile", {"X-Jellyfin-Token": ALICE}),
                ("/admin", _basic("pw")),
            ):
                r = await srv.s.get(srv.base + path, headers=headers)
                assert r.status == 200
                said.append(await r.text())
            assert 'id="klipyKey"' in said[-1] and 'data-kept="1"' in said[-1]
            status, says = await srv.save(klipyKey=KEY + " and more")
            assert status == 400 and says.startswith('{"error": "klipyKey')
            said.append(says)
            said.append((await srv.save(instanceName="Friday"))[1])
            row = {"type": "startup", "trigger": "room-item", "res": "pbinfo@1+2"}
            assert (await srv.s.post(srv.base + "/telemetry", json=row)).status == 204
            await srv.save(klipyKey=KEY2)
            said.append(json.dumps(await recv_type(a, "gif-search")))

    run(
        scenario,
        "",
        config=config,
        history_path=at("history.json"),
        profiles_path=at("profiles.json"),
        telemetry_path=at("telemetry.jsonl"),
    )
    with open(config, encoding="utf-8") as f:
        cfg = json.load(f)
    assert cfg["klipyKey"] == KEY2
    # a hand edit that fails its check costs the search, and isn't quoted either
    with open(at("edited.json"), "w", encoding="utf-8") as f:
        json.dump(dict(cfg, klipyKey=KEY + "\n"), f)
    assert cfgmod.load_config(at("edited.json"))["klipyKey"] == ""
    os.remove(at("edited.json"))
    files = sorted(os.listdir(folder))
    assert files == ["config.json", "history.json", "profiles.json", "telemetry.jsonl"]
    for name in files[1:]:
        with open(at(name), encoding="utf-8") as f:
            said.append(f.read())
    assert "/gif-search" in caplog.text and "klipyKey" in caplog.text  # (the access log and the bad edit)
    said.append(caplog.text)
    assert [s for s in said if "MADEUPkey" in s] == []
