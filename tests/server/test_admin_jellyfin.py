"""/admin for Jellyfin administrators (admin.py): their own Jellyfin name and password open it, so
no password of ours has to be set. Jellyfin is asked once while the sign-in stays in use, a
Jellyfin that can't be asked is not a wrong sign-in, and wrong ones lock the address as wrong
passwords do."""

import asyncio
import base64
import json

from helpers import default_cfg, http, scratch_path, serve

from watchparty import admin
from watchparty.app import create_app


def _jellyfin(users, asked=None):
    """A fake Jellyfin sign-in: {(name, password): True (an administrator) / False (a viewer) / None
    (can't be asked) / an Exception to raise}; anyone else's is a wrong sign-in."""

    async def login(name, word):
        if asked is not None:
            asked.append(name)
        verdict = users.get((name, word), False)
        if isinstance(verdict, Exception):
            raise verdict
        return verdict

    return login


def _as(name, word):
    return {"Authorization": "Basic " + base64.b64encode((name + ":" + word).encode()).decode()}


async def _start(users, admin_pw="", asked=None):
    app = create_app(default_cfg(), scratch_path(), admin_pw, admin_login=_jellyfin(users, asked))
    runner, base = await serve(app)
    loop = asyncio.get_running_loop()

    def get(headers=None, path="/admin"):
        return loop.run_in_executor(None, lambda: http(base + path, headers=headers or {}))

    return app, runner, base, get


USERS = {("alice", "hunter2"): True, ("viewer", "pw"): False}


def test_a_jellyfin_administrator_opens_admin_with_their_own_sign_in():
    async def scenario():
        app, runner, base, get = await _start(USERS)
        st, h, body = await get()
        assert st == 401 and "Jellyfin administrator's name and password" in h["WWW-Authenticate"]
        assert "admin password" not in h["WWW-Authenticate"]  # none is set
        st, _, body = await get(_as("alice", "hunter2"))
        assert st == 200 and "<form" in body.lower()
        assert (await get(_as("alice", "hunter3")))[0] == 401  # a wrong password
        assert (await get(_as("viewer", "pw")))[0] == 401  # a real user, not an administrator
        assert (await get(_as("", "hunter2")))[0] == 401  # no name: nobody to ask about
        # the same sign-in saves settings and reads the page's JSON
        loop = asyncio.get_running_loop()
        hdr = dict(_as("alice", "hunter2"), **{"Content-Type": "application/json"})
        payload = json.dumps({"instanceName": "Friday"}).encode()
        st, _, _ = await loop.run_in_executor(None, lambda: http(base + "/admin", payload, hdr, "POST"))
        assert st == 200 and app["config"]["instanceName"] == "Friday"
        assert (await get(_as("alice", "hunter2"), "/admin/calls.json"))[0] == 200
        assert (await get(_as("viewer", "pw"), "/admin/calls.json"))[0] == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_without_jellyfin_sign_in_and_without_a_password_admin_is_off():
    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "")  # (WATCHPARTY_JELLYFIN_AUTH=off, no password)
        runner, base = await serve(app)
        loop = asyncio.get_running_loop()
        st, _, body = await loop.run_in_executor(None, lambda: http(base + "/admin", headers=_as("alice", "hunter2")))
        assert st == 503 and "WATCHPARTY_ADMIN_PASSWORD" in body
        await runner.cleanup()

    asyncio.run(scenario())


def test_jellyfin_is_asked_once_while_the_sign_in_stays_in_use(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        asked = []
        app, runner, _, get = await _start(USERS, asked=asked)
        me = _as("alice", "hunter2")
        for _ in range(3):
            assert (await get(me))[0] == 200
            clock[0] += admin.ADMIN_LOGIN_IDLE_S - 1  # each use keeps it
        assert asked == ["alice"]
        clock[0] += 2  # ...and unused for longer than that, Jellyfin is asked again
        assert (await get(me))[0] == 200 and asked == ["alice", "alice"]
        # in use the whole time, it is still asked again after ADMIN_LOGIN_MAX_S
        for _ in range(int(admin.ADMIN_LOGIN_MAX_S // 600) + 1):
            clock[0] += 600
            assert (await get(me))[0] == 200
        assert asked == ["alice"] * 3
        # what is kept is a keyed hash, never the name or the password
        kept = json.dumps(list(app["admin_logins"]["ok"]))
        assert "alice" not in kept and "hunter2" not in kept
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_role_or_password_changed_in_jellyfin_shows_at_the_next_ask(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        users = dict(USERS)
        _, runner, _, get = await _start(users)
        assert (await get(_as("alice", "hunter2")))[0] == 200
        users[("alice", "hunter2")] = False  # no longer an administrator
        assert (await get(_as("alice", "hunter2")))[0] == 200  # (still in use: not asked yet)
        clock[0] += admin.ADMIN_LOGIN_IDLE_S + 1
        assert (await get(_as("alice", "hunter2")))[0] == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_one_page_load_is_one_question_to_jellyfin():
    async def scenario():
        asked, gate = [], asyncio.Event()

        async def slow(name, word):
            asked.append(name)
            await gate.wait()
            return True

        app = create_app(default_cfg(), scratch_path(), "", admin_login=slow)
        runner, base = await serve(app)
        loop = asyncio.get_running_loop()
        me = _as("alice", "hunter2")
        both = [
            loop.run_in_executor(None, lambda p=p: http(base + p, headers=me)) for p in ("/admin", "/admin/calls.json")
        ]
        while len(app["admin_logins"]["pending"]) < 1:
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.1)  # (both requests are waiting on the one check)
        gate.set()
        assert [r[0] for r in await asyncio.gather(*both)] == [200, 200]
        assert asked == ["alice"] and app["admin_logins"]["pending"] == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_password_works_beside_jellyfin_and_is_never_sent_to_it():
    async def scenario():
        asked = []
        _, runner, _, get = await _start(USERS, admin_pw="s3cret", asked=asked)
        st, h, _ = await get()
        assert st == 401 and "or the admin password" in h["WWW-Authenticate"]
        assert (await get(_as("admin", "s3cret")))[0] == 200
        assert (await get(_as("", "s3cret")))[0] == 200  # (any name, as before)
        assert asked == []
        assert (await get(_as("alice", "hunter2")))[0] == 200 and asked == ["alice"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_jellyfin_that_cannot_be_asked_is_not_a_wrong_sign_in():
    async def scenario():
        users = {("alice", "hunter2"): None, ("boom", "x"): OSError("down")}
        app, runner, _, get = await _start(users, admin_pw="s3cret")
        for _ in range(admin.ADMIN_FREE_TRIES + 3):
            st, h, body = await get(_as("alice", "hunter2"))
            assert st == 503 and h["Retry-After"] == "5" and "Jellyfin can't be reached" in body
        assert (await get(_as("boom", "x")))[0] == 503
        assert app["admin_fails"]["by"] == {}  # nothing counted, nobody locked
        assert (await get(_as("admin", "s3cret")))[0] == 200  # the password doesn't need Jellyfin
        users[("alice", "hunter2")] = True  # Jellyfin is back
        assert (await get(_as("alice", "hunter2")))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_wrong_jellyfin_sign_ins_lock_the_address_like_wrong_passwords(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        asked = []
        _, runner, _, get = await _start(USERS, asked=asked)
        for _ in range(admin.ADMIN_FREE_TRIES + 1):
            assert (await get(_as("alice", "guess")))[0] == 401
        n = len(asked)
        st, h, _ = await get(_as("alice", "hunter2"))
        assert st == 429 and h["Retry-After"] == "1"  # even the right one, until the lock ends
        assert len(asked) == n  # and a locked address's tries never reach Jellyfin
        clock[0] += 1.01
        assert (await get(_as("alice", "hunter2")))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())
