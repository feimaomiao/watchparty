"""/admin is for Jellyfin's administrators, and nobody else (admin.py). A browser gets in with the
Jellyfin sign-in it already has on this site, or a name and password typed into the sign-in page:
either opens a session (a cookie), and no browser password prompt ever shows. A script sends the name
and password as HTTP Basic. Jellyfin is asked once while a sign-in stays in use, a Jellyfin that
can't be asked is not a wrong sign-in, wrong ones lock the address, and the shared password counts
only where there is no Jellyfin to ask."""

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


def _tokens(verdicts, asked=None):
    """A fake "whose token is this": {token: True (an administrator's) / False / None (can't be asked)}."""

    async def check(token):
        if asked is not None:
            asked.append(token)
        return verdicts.get(token, False)

    return check


USERS = {("alice", "hunter2"): True, ("viewer", "pw"): False}
ADMIN_TOKEN, VIEWER_TOKEN, DOWN_TOKEN = "tok-admin-0001", "tok-viewer-001", "tok-down-00001"
TOKENS = {ADMIN_TOKEN: True, VIEWER_TOKEN: False, DOWN_TOKEN: None}


async def _start(users, admin_pw="", asked=None, tokens=None, cfg=None):
    app = create_app(
        cfg or default_cfg(),
        scratch_path(),
        admin_pw,
        admin_login=_jellyfin(users, asked),
        admin_check=_tokens(TOKENS if tokens is None else tokens),
    )
    runner, base = await serve(app)
    loop = asyncio.get_running_loop()

    def get(headers=None, path="/admin"):
        return loop.run_in_executor(None, lambda: http(base + path, headers=headers or {}))

    return app, runner, base, get


def _session(base, token=None, body=None, cookie=None, method="POST", headers=None, raw=None):
    """POST (or DELETE) /admin/session as the pages do: (status, headers, body, the cookie it set)."""
    hdr = dict({"Content-Type": "application/json"}, **(headers or {}))
    if token:
        hdr["X-Jellyfin-Token"] = token
    if cookie:
        hdr["Cookie"] = cookie
    data = raw if raw is not None else json.dumps(body or {}).encode()

    def go():
        st, h, text = http(base + "/admin/session", data, hdr, method)
        return st, h, text, (h.get("Set-Cookie") or "")

    return asyncio.get_running_loop().run_in_executor(None, go)


def _cookie(set_cookie):
    """'wp_admin=<id>; HttpOnly; ...' -> the Cookie header a browser sends back."""
    return set_cookie.split(";")[0]


def test_a_jellyfin_administrator_opens_admin_with_their_own_sign_in():
    async def scenario():
        app, runner, base, get = await _start(USERS)
        st, h, body = await get()
        assert st == 401 and 'id="signin"' in body  # (the sign-in page: see the tests below)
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


def test_the_shared_password_opens_nothing_where_jellyfin_is_asked():
    async def scenario():
        asked = []
        _, runner, base, get = await _start(USERS, admin_pw="s3cret", asked=asked)
        st, _, body = await get()
        assert st == 401 and 'data-mode="jellyfin"' in body
        assert (await get(_as("", "s3cret")))[0] == 401  # (no name: nobody to ask about)
        assert asked == []
        assert (await get(_as("admin", "s3cret")))[0] == 401  # a name with it: one more wrong Jellyfin sign-in
        assert (await _session(base, body={"password": "s3cret"}))[0] == 401  # nor typed into the page
        assert (await _session(base, body={"name": "admin", "password": "s3cret"}))[0] == 401
        assert (await get(_as("alice", "hunter2")))[0] == 200  # Jellyfin's administrators, and nobody else
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_jellyfin_that_cannot_be_asked_is_not_a_wrong_sign_in():
    async def scenario():
        users = {("alice", "hunter2"): None, ("boom", "x"): OSError("down"), ("mira", "pw"): True}
        app, runner, base, get = await _start(users, admin_pw="s3cret")
        st, _, _, held = await _session(base, body={"name": "mira", "password": "pw"})
        assert st == 200
        for _ in range(admin.ADMIN_FREE_TRIES + 3):
            st, h, body = await get(_as("alice", "hunter2"), "/admin/calls.json")
            assert st == 503 and h["Retry-After"] == "5" and "Jellyfin can't be reached" in body
        st, h, body = await get(_as("alice", "hunter2"))  # /admin itself: the sign-in page, under that status
        assert st == 503 and h["Retry-After"] == "5" and 'id="signin"' in body
        assert (await get(_as("boom", "x")))[0] == 503
        st, h, body, _ = await _session(base, body={"name": "alice", "password": "hunter2"})  # the page's form too
        assert st == 503 and h["Retry-After"] == "5" and "Jellyfin can't be reached" in json.loads(body)["error"]
        assert app["admin_fails"]["by"] == {}  # nothing counted, nobody locked
        # no other way in while it is down (the shared password is not one), but who is in stays in
        assert (await get(_as("admin", "s3cret")))[0] == 401
        assert (await get({"Cookie": _cookie(held)}))[0] == 200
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


# ---- the browser's way in: a session (a cookie), opened without a browser prompt ----


def test_with_no_sign_in_admin_is_the_sign_in_page_and_never_a_browser_prompt():
    async def scenario():
        cfg = default_cfg()
        cfg["jellyfinPublicUrl"] = "https://jf.secret.example"
        _, runner, _, get = await _start(USERS, cfg=cfg)
        st, h, body = await get()
        assert st == 401 and h["WWW-Authenticate"] is None  # (a challenge would raise the browser's own prompt)
        assert 'id="signin"' in body and 'data-mode="jellyfin"' in body and 'type="password"' in body
        assert h["Cache-Control"] == "no-store" and "frame-ancestors" in h["Content-Security-Policy"]
        # nothing of the settings is on it
        assert "adminForm" not in body and "jf.secret.example" not in body
        # the page's JSON and a wrong Basic sign-in: a 401 too, and no challenge either
        for hdr, path in (
            ({}, "/admin/calls.json"),
            (_as("alice", "nope"), "/admin"),
            (_as("alice", "nope"), "/admin/calls.json"),
        ):
            st, h, body = await get(hdr, path)
            assert st == 401 and h["WWW-Authenticate"] is None and "jf.secret.example" not in body
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_jellyfin_sign_in_this_browser_has_opens_a_session():
    async def scenario():
        app, runner, base, get = await _start(USERS)
        loop = asyncio.get_running_loop()
        st, _, body, set_cookie = await _session(base, token=ADMIN_TOKEN)
        assert st == 200 and json.loads(body) == {"ok": True}
        # the cookie: not for scripts, not for other sites' requests, gone with the browser
        low = set_cookie.lower()
        assert set_cookie.startswith("wp_admin=") and "httponly" in low and "samesite=strict" in low
        assert "path=/admin" in low and "secure" not in low and "max-age" not in low and "expires" not in low
        me = {"Cookie": _cookie(set_cookie)}
        st, h, body = await get(me)
        assert st == 200 and "adminForm" in body and h["Cache-Control"] == "no-store"
        assert "__wpAdminFetch" in body  # (the page's requests renew a session that ran out)
        assert (await get(me, "/admin/calls.json"))[0] == 200
        assert (await get(me, "/admin/session"))[0] == 200 and (await get({}, "/admin/session"))[0] == 401
        hdr = dict(me, **{"Content-Type": "application/json"})
        payload = json.dumps({"instanceName": "Friday"}).encode()
        st, _, _ = await loop.run_in_executor(None, lambda: http(base + "/admin", payload, hdr, "POST"))
        assert st == 200 and app["config"]["instanceName"] == "Friday"
        # what the server keeps is a hash: neither the token nor the session's id
        kept = json.dumps(app["admin_sessions"])
        assert ADMIN_TOKEN not in kept and _cookie(set_cookie).split("=", 1)[1] not in kept
        # a cookie that names no session is nobody's
        assert (await get({"Cookie": "wp_admin=" + "x" * 43}))[0] == 401
        assert (await get({"Cookie": "wp_admin=" + "x" * 4000}))[0] == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_viewers_token_opens_nothing_and_is_never_counted_as_a_wrong_sign_in():
    async def scenario():
        asked = []
        app = create_app(
            default_cfg(), scratch_path(), "", admin_login=_jellyfin(USERS), admin_check=_tokens(TOKENS, asked)
        )
        runner, base = await serve(app)
        for _ in range(admin.ADMIN_FREE_TRIES + 3):  # (a viewer's browser sends theirs just by opening /admin)
            st, _, body, set_cookie = await _session(base, token=VIEWER_TOKEN)
            assert st == 403 and set_cookie == "" and "administrator" in json.loads(body)["error"]
        assert app["admin_fails"]["by"] == {} and app["admin_sessions"] == {}
        assert (await _session(base, token="tok-unknown-01"))[0] == 403
        n = len(asked)
        assert (await _session(base, token="not a token!"))[0] == 403 and len(asked) == n  # (Jellyfin isn't asked)
        st, h, body, set_cookie = await _session(base, token=DOWN_TOKEN)  # Jellyfin can't be asked
        assert st == 503 and h["Retry-After"] == "5" and set_cookie == ""
        assert (await _session(base, token=ADMIN_TOKEN))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_token_session_is_short_the_page_renews_it_and_a_lost_role_ends_it(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        tokens = dict(TOKENS)
        app, runner, base, get = await _start(USERS, tokens=tokens)
        _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN)
        me = {"Cookie": _cookie(set_cookie)}
        clock[0] += admin.ADMIN_SESSION_S - 1
        assert (await get(me))[0] == 200
        # renewed with the token: a new id in place of the old one (never carried on), its time started again
        st, _, _, again = await _session(base, token=ADMIN_TOKEN, cookie=me["Cookie"])
        assert st == 200 and _cookie(again) != me["Cookie"] and len(app["admin_sessions"]) == 1
        assert (await get(me))[0] == 401  # the old id opens nothing any more
        me = {"Cookie": _cookie(again)}
        clock[0] += admin.ADMIN_SESSION_S - 1
        assert (await get(me))[0] == 200  # (in use the whole time: use alone doesn't keep it)
        clock[0] += 2
        st, _, body = await get(me)
        assert st == 401 and 'id="signin"' in body and app["admin_sessions"] == {}
        # a session that has run out and was not looked at since is not brought back by a renewal
        _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN)
        old = _cookie(set_cookie)
        clock[0] += admin.ADMIN_SESSION_S * 10
        st, _, _, again = await _session(base, token=ADMIN_TOKEN, cookie=old)
        assert st == 200 and _cookie(again) != old and (await get({"Cookie": old}))[0] == 401
        # no administrator any more: the renewal is refused, and the session ends on its own
        _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN)
        me = {"Cookie": _cookie(set_cookie)}
        tokens[ADMIN_TOKEN] = False
        app["admin_cache"].clear()  # (identity.check_admin_token keeps a verdict for a minute)
        assert (await _session(base, token=ADMIN_TOKEN, cookie=me["Cookie"]))[0] == 403
        assert (await get(me))[0] == 200
        clock[0] += admin.ADMIN_SESSION_S + 1
        assert (await get(me))[0] == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_name_and_password_typed_into_the_page_open_a_session(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        asked = []
        app, runner, base, get = await _start(USERS, asked=asked)
        st, _, _, set_cookie = await _session(base, body={"name": "alice", "password": "hunter2", "path": "/admin"})
        assert st == 200 and "httponly" in set_cookie.lower() and "samesite=strict" in set_cookie.lower()
        me = {"Cookie": _cookie(set_cookie)}
        assert (await get(me))[0] == 200 and asked == ["alice"]
        # it lasts as a Basic sign-in does: while in use, up to ADMIN_LOGIN_MAX_S
        for _ in range(int(admin.ADMIN_LOGIN_MAX_S // 600) - 1):
            clock[0] += 600
            assert (await get(me))[0] == 200
        clock[0] += 1200
        assert (await get(me))[0] == 401
        _, _, _, set_cookie = await _session(base, body={"name": "alice", "password": "hunter2"})
        me = {"Cookie": _cookie(set_cookie)}
        clock[0] += admin.ADMIN_LOGIN_IDLE_S + 1  # ...and unused for that long, it is over
        assert (await get(me))[0] == 401
        # a viewer, a wrong password, no password, a password no encoding holds: no session
        for body in (
            {"name": "viewer", "password": "pw"},
            {"name": "alice", "password": "nope"},
            {"name": "alice"},
            {"name": "alice", "password": "\ud800"},
        ):
            st, _, text, set_cookie = await _session(base, body=body)
            assert st == 401 and set_cookie == "" and json.loads(text) == {"error": "wrong sign-in"}, body
        await runner.cleanup()

    asyncio.run(scenario())


def test_wrong_sign_ins_typed_into_the_page_lock_the_address_too(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        _, runner, base, get = await _start(USERS)
        _, _, _, set_cookie = await _session(base, body={"name": "alice", "password": "hunter2"})
        held = {"Cookie": _cookie(set_cookie)}
        for _ in range(admin.ADMIN_FREE_TRIES + 1):
            assert (await _session(base, body={"name": "alice", "password": "guess"}))[0] == 401
        st, h, body, set_cookie = await _session(base, body={"name": "alice", "password": "hunter2"})
        assert st == 429 and h["Retry-After"] == "1" and set_cookie == "" and "try again" in json.loads(body)["error"]
        assert (await get(_as("alice", "hunter2")))[0] == 429  # Basic from that address too
        # ...but not who is already in (they aren't guessing), nor the sign-in this browser has
        assert (await get(held))[0] == 200
        assert (await _session(base, token=ADMIN_TOKEN))[0] == 200
        clock[0] += 1.01
        assert (await _session(base, body={"name": "alice", "password": "hunter2"}))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_session_request_must_be_json_and_small():
    async def scenario():
        app, runner, base, _ = await _start(USERS)
        st, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN, headers={"Content-Type": "text/plain"})
        assert st == 415 and set_cookie == ""  # (what a form on another site could send)
        assert (await _session(base, token=ADMIN_TOKEN, raw=b"[]"))[0] == 400
        assert (await _session(base, token=ADMIN_TOKEN, raw=b"{" + b" " * admin.ADMIN_SESSION_BODY_MAX + b"}"))[
            0
        ] == 413
        assert app["admin_sessions"] == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_signing_out_ends_the_session():
    async def scenario():
        app, runner, base, get = await _start(USERS)
        _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN)
        me = {"Cookie": _cookie(set_cookie)}
        assert (await get(me))[0] == 200
        st, _, _, cleared = await _session(base, cookie=me["Cookie"], method="DELETE")
        assert st == 200 and cleared.startswith('wp_admin="";') and "max-age=0" in cleared.lower()
        assert (await get(me))[0] == 401 and app["admin_sessions"] == {}
        assert (await _session(base, method="DELETE"))[0] == 200  # (nobody's: nothing to end)
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_cookie_is_secure_over_https_and_follows_a_sub_path():
    async def scenario():
        _, runner, base, _ = await _start(USERS)
        for hdr in ({"Origin": "https://wp.example"}, {"X-Forwarded-Proto": "https"}):
            _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN, headers=hdr)
            assert "; secure" in set_cookie.lower(), hdr
        assert (
            "; secure"
            not in (await _session(base, token=ADMIN_TOKEN, headers={"Origin": "http://wp.lan:8770"}))[3].lower()
        )
        # behind a proxy that serves a sub-path, the page says where it sees /admin
        _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN, body={"path": "/wp/admin"})
        assert "path=/wp/admin" in set_cookie.lower()
        for bad in ("/", "/wp", "/wp/admin/", "/admin; Domain=evil.example", "admin", "/a b/admin", 7, None):
            _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN, body={"path": bad})
            assert "path=/admin" in set_cookie.lower() and "evil" not in set_cookie, bad
        await runner.cleanup()

    asyncio.run(scenario())


def test_without_jellyfin_sign_in_the_page_asks_for_the_password_alone():
    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "s3cret", admin_check=_tokens(TOKENS))  # (JELLYFIN_AUTH=off)
        runner, base = await serve(app)
        loop = asyncio.get_running_loop()

        def get(headers=None):
            return loop.run_in_executor(None, lambda: http(base + "/admin", headers=headers or {}))

        st, h, body = await get()
        assert st == 401 and h["WWW-Authenticate"] is None and 'data-mode="password"' in body
        assert '<div class="field" hidden><label for="name">' in body  # no name to give
        assert (await _session(base, body={"password": "nope"}))[0] == 401
        st, _, _, set_cookie = await _session(base, body={"password": "s3cret"})
        assert st == 200 and (await get({"Cookie": _cookie(set_cookie)}))[0] == 200
        # nobody has shown who they are here: a token opens nothing
        assert (await _session(base, token=ADMIN_TOKEN))[0] == 403
        await runner.cleanup()
        # ...and with no password either, there is no admin: the sign-in says so
        app = create_app(default_cfg(), scratch_path(), "")
        runner, base = await serve(app)
        st, _, body, _ = await _session(base, body={"password": "x"})
        assert st == 503 and "WATCHPARTY_ADMIN_PASSWORD" in json.loads(body)["error"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_sessions_kept_stay_bounded():
    async def scenario():
        app, runner, base, get = await _start(USERS)
        first = _cookie((await _session(base, body={"name": "alice", "password": "hunter2"}))[3])
        for _ in range(admin.ADMIN_SESSIONS_MAX + 5):
            last = _cookie((await _session(base, body={"name": "alice", "password": "hunter2"}))[3])
        assert len(app["admin_sessions"]) <= admin.ADMIN_SESSIONS_MAX
        assert (await get({"Cookie": last}))[0] == 200 and (await get({"Cookie": first}))[0] == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_quick_connect_is_offered_where_party_rooms_have_their_jellyfin_address():
    async def scenario():
        cfg = default_cfg()
        cfg["jellyfinPublicUrl"] = "https://jf.example"
        _, runner, _, get = await _start(USERS, cfg=cfg)
        body = (await get())[2]
        assert 'data-qc="1"' in body and ">Use Quick Connect</button>" in body
        await runner.cleanup()
        _, runner, _, get = await _start(USERS)  # no address yet (a first setup): the name and password
        assert 'data-qc=""' in (await get())[2]
        await runner.cleanup()
        app = create_app(cfg, scratch_path(), "s3cret")  # no Jellyfin sign-in at all: the password alone
        runner, base = await serve(app)
        st, _, body = await asyncio.get_running_loop().run_in_executor(None, lambda: http(base + "/admin"))
        assert st == 401 and 'data-qc=""' in body
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_sign_in_that_has_ended_is_told_apart_from_one_that_is_no_administrators():
    async def scenario():
        async def whoami(token):
            return {ADMIN_TOKEN: "alice", VIEWER_TOKEN: "viewer"}.get(token, "")  # ("": nobody's)

        app = create_app(
            default_cfg(),
            scratch_path(),
            "",
            admin_login=_jellyfin(USERS),
            admin_check=_tokens(TOKENS),
            identity_check=whoami,
        )
        runner, base = await serve(app)
        st, _, body, set_cookie = await _session(base, token=VIEWER_TOKEN)
        assert st == 403 and "administrator" in json.loads(body)["error"] and set_cookie == ""
        st, _, body, set_cookie = await _session(base, token="tok-ended-0001")  # signed out since
        assert st == 401 and "ended" in json.loads(body)["error"] and set_cookie == ""
        assert app["admin_fails"]["by"] == {}  # neither is a wrong sign-in
        assert (await _session(base, token=ADMIN_TOKEN))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


# ---- what the review of this sign-in found ----


def test_a_jellyfin_that_answers_5xx_cannot_say_who_is_an_administrator(monkeypatch):
    """jellyfin_is_admin against a Jellyfin that is starting up (503): "can't say", never "no". A "no"
    told a real administrator they weren't one, and the open admin page stopped renewing."""
    from aiohttp import web

    from watchparty import identity

    async def scenario():
        answers = {"up": (200, {"Policy": {"IsAdministrator": True}}), "viewer": (200, {"Policy": {}})}
        answers.update({"starting": (503, None), "gateway": (502, None), "nobody": (401, None), "apikey": (400, None)})

        async def me(request):
            status, body = answers[request.headers.get("X-Emby-Token", "")]
            return web.json_response(body, status=status) if body is not None else web.Response(status=status)

        jf = web.Application()
        jf.router.add_get("/Users/Me", me)
        runner, base = await serve(jf)
        monkeypatch.setattr(identity, "JELLYFIN_URL", base)
        got = {t: await identity.jellyfin_is_admin(t) for t in answers}
        assert got == {"up": True, "viewer": False, "starting": None, "gateway": None, "nobody": False, "apikey": False}
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_jellyfin_that_cannot_say_whose_token_it_is_is_a_503_not_a_refusal():
    async def scenario():
        asked = []

        async def whoami(token):
            return {ADMIN_TOKEN: "alice", DOWN_TOKEN: None}.get(token, "")

        app = create_app(
            default_cfg(),
            scratch_path(),
            "",
            admin_login=_jellyfin(USERS),
            admin_check=_tokens(TOKENS, asked),
            identity_check=whoami,
        )
        runner, base = await serve(app)
        st, h, body, set_cookie = await _session(base, token=DOWN_TOKEN)
        assert (
            st == 503
            and h["Retry-After"] == "5"
            and set_cookie == ""
            and "can't be reached" in json.loads(body)["error"]
        )
        # a token that is nobody's costs Jellyfin one question, not two (whose it is; nothing after)
        assert (await _session(base, token="tok-nobody-001"))[0] == 401 and asked == []
        assert (await _session(base, token=ADMIN_TOKEN))[0] == 200 and asked == [ADMIN_TOKEN]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_browser_still_sending_the_shared_password_is_one_stale_sign_in_not_guesses(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        asked = []
        users = dict(USERS)
        users[("mira", "s3cret")] = True  # (an administrator whose own Jellyfin password it happens to be)
        app, runner, base, get = await _start(users, admin_pw="s3cret", asked=asked)
        # an admin page left open from before: the same Basic sign-in, every few seconds
        for _ in range(admin.ADMIN_FREE_TRIES * 4):
            assert (await get(_as("alice", "s3cret"), "/admin/calls.json"))[0] == 401
            assert (await get(_as("", "s3cret"), "/admin/calls.json"))[0] == 401  # (no name: nobody to ask about)
            clock[0] += 10
        assert asked == ["alice"]  # Jellyfin heard of it once: not a failed sign-in on that account each time
        assert app["admin_fails"]["by"] == {}  # and the address is not locked for it
        st, _, body = await get(_as("alice", "s3cret"))
        assert st == 401 and 'id="signin"' in body  # /admin itself: the sign-in page
        assert (await get(_as("alice", "hunter2")))[0] == 200  # the real sign-in works from that address
        # where it is someone's Jellyfin password too, it is that: asked, and in
        assert (await get(_as("mira", "s3cret")))[0] == 200 and asked == ["alice", "alice", "mira"]
        # left alone for a while, it is asked about once more, and not counted then either
        clock[0] += admin.ADMIN_LOGIN_IDLE_S + 1
        assert (await get(_as("alice", "s3cret"), "/admin/calls.json"))[0] == 401
        assert asked.count("alice") == 3 and app["admin_fails"]["by"] == {}
        # a wrong password that is not the shared one is a guess, as ever
        assert (await get(_as("alice", "guess"), "/admin/calls.json"))[0] == 401
        assert len(app["admin_fails"]["by"]) == 1
        await runner.cleanup()

    asyncio.run(scenario())


def test_an_address_locked_for_wrong_basic_sign_ins_still_gets_the_sign_in_page(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        _, runner, base, get = await _start(USERS)
        for _ in range(admin.ADMIN_FREE_TRIES + 1):
            assert (await get(_as("alice", "guess"), "/admin/calls.json"))[0] == 401
        st, h, body = await get(_as("alice", "guess"), "/admin/calls.json")
        assert st == 429 and "try again" in body  # the page's JSON: the refusal, as text
        st, h, body = await get(_as("alice", "guess"))
        assert (
            st == 429 and h["Retry-After"] == "1" and 'id="signin"' in body
        )  # /admin: the way in that no lock holds up
        assert (await _session(base, token=ADMIN_TOKEN))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_guesses_sent_at_once_are_held_to_the_lock_like_guesses_sent_in_turn(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        asked, gate = [], asyncio.Event()

        async def slow(name, word):
            asked.append(word)
            await gate.wait()
            return (name, word) == ("alice", "hunter2")

        app = create_app(default_cfg(), scratch_path(), "", admin_login=slow, admin_check=_tokens(TOKENS))
        runner, base = await serve(app)

        async def burst(n, tag):
            tries = [_session(base, body={"name": "alice", "password": "%s-%d" % (tag, i)}) for i in range(n)]
            while len(asked) < burst.expect:
                await asyncio.sleep(0.01)
            await asyncio.sleep(0.2)  # (every request has arrived: the rest were turned away unasked)
            gate.set()
            got = sorted(r[0] for r in await asyncio.gather(*tries))
            gate.clear()
            return got

        # a fresh address: its free tries may be with Jellyfin at once, and no more
        burst.expect = admin.ADMIN_FREE_TRIES
        got = await burst(30, "a")
        assert got == [401] * admin.ADMIN_FREE_TRIES + [429] * (30 - admin.ADMIN_FREE_TRIES)
        assert len(asked) == admin.ADMIN_FREE_TRIES and app["admin_fails"]["flying"] == {}
        assert app["admin_fails"]["by"]["127.0.0.1"]["n"] == admin.ADMIN_FREE_TRIES
        # past them: one at a time, each wrong one locking the address before the next is heard
        burst.expect = admin.ADMIN_FREE_TRIES + 1
        got = await burst(30, "b")
        assert got == [401] + [429] * 29 and len(asked) == admin.ADMIN_FREE_TRIES + 1
        clock[0] += 0.5
        assert (await _session(base, body={"name": "alice", "password": "c"}))[0] == 429  # (locked for 1 s)
        assert len(asked) == admin.ADMIN_FREE_TRIES + 1
        # one address alone still cannot reach the backstop that locks everyone
        assert len(app["admin_fails"]["all"]) <= admin.ADMIN_FREE_TRIES + 1 and app["admin_fails"]["until"] == 0.0
        # a page load (the same sign-in in several requests at once) is one question, never turned away
        clock[0] += admin.ADMIN_LOCK_MAX_S
        me = _as("alice", "hunter2")
        loop = asyncio.get_running_loop()
        both = [
            loop.run_in_executor(None, lambda p=p: http(base + p, headers=me)) for p in ("/admin", "/admin/calls.json")
        ]
        while len(asked) < admin.ADMIN_FREE_TRIES + 2:
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.2)
        gate.set()
        assert [r[0] for r in await asyncio.gather(*both)] == [200, 200] and asked.count("hunter2") == 1
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_token_signed_out_on_the_pages_opens_no_session_for_a_while(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        app, runner, base, get = await _start(USERS)
        _, _, _, set_cookie = await _session(base, token=ADMIN_TOKEN)
        me = _cookie(set_cookie)
        assert len(app["admin_cache"]) == 1  # (Jellyfin's "an administrator", remembered for a minute)
        # signing out: the session ends, and the token is told with it
        assert (await _session(base, token=ADMIN_TOKEN, cookie=me, method="DELETE"))[0] == 200
        assert app["admin_cache"] == {} and (await get({"Cookie": me}))[0] == 401
        # a renewal an open admin page had under way arrives after it: it opens nothing
        st, _, body, set_cookie = await _session(base, token=ADMIN_TOKEN, cookie=me)
        assert st == 401 and "ended" in json.loads(body)["error"] and set_cookie == "" and app["admin_sessions"] == {}
        # what is kept of it is a hash, and not for long
        kept = json.dumps(app["admin_signed_out"])
        assert ADMIN_TOKEN not in kept and len(app["admin_signed_out"]) == 1
        clock[0] += admin.ADMIN_SESSION_S + 1
        assert (await _session(base, token=ADMIN_TOKEN))[0] == 200  # (in Jellyfin, by then, it is signed out for real)
        # tokens told at sign-out stay bounded, whoever sends them
        for i in range(admin.ADMIN_SESSIONS_MAX * 4 + 20):
            await _session(base, token="tok-signed-out-%04d" % i, method="DELETE")
        assert len(app["admin_signed_out"]) <= admin.ADMIN_SESSIONS_MAX * 4
        await runner.cleanup()

    asyncio.run(scenario())
