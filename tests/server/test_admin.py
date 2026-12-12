import asyncio
import base64
import json
import os
import tempfile
from aiohttp import web
from watchparty import config as cfgmod
from helpers import default_cfg, emote_entry, http, scratch_path, start as _start
from watchparty.app import create_app
from watchparty.chat.emotepoll import refresh_emotes


def _serve(admin_pw, cfg=None, cfgpath=None, emote_fetcher=None):
    cfg = cfg if cfg is not None else default_cfg()
    app = create_app(cfg, cfgpath or scratch_path(), admin_pw, emote_fetcher=emote_fetcher)
    return app, web.AppRunner(app)


def _auth(pw):
    if pw is None:
        return {}
    return {"Authorization": "Basic " + base64.b64encode(("admin:" + pw).encode()).decode()}


def _get(url, pw=None):
    status, _, body = http(url, headers=_auth(pw))
    return status, body


def _post(url, payload, pw=None, content_type="application/json"):
    status, _, body = http(
        url, data=json.dumps(payload).encode(), method="POST", headers={"Content-Type": content_type, **_auth(pw)}
    )
    return status, body


def test_admin_disabled_without_password():
    async def scenario():
        _, runner = _serve(admin_pw="")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        code = (await loop.run_in_executor(None, lambda: _get(base + "/admin")))[0]
        assert code == 503
        await runner.cleanup()

    asyncio.run(scenario())


def test_admin_requires_correct_password():
    async def scenario():
        _, runner = _serve(admin_pw="s3cret")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin")))[0] == 401
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "wrong")))[0] == 401
        code, body = await loop.run_in_executor(None, lambda: _get(base + "/admin", "s3cret"))
        assert code == 200 and "<form" in body.lower()
        await runner.cleanup()

    asyncio.run(scenario())


def test_admin_post_validates_and_persists():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            bad = await loop.run_in_executor(None, lambda: _post(base + "/admin", {"historySize": 0}, "pw"))
            assert bad[0] == 400
            good = await loop.run_in_executor(
                None, lambda: _post(base + "/admin", {"instanceName": "Friday", "historySize": 25}, "pw")
            )
            assert good[0] == 200
            with open(p) as _f:
                assert json.load(_f)["instanceName"] == "Friday"
            assert app["config"]["historySize"] == 25  # live applied
            pub = json.loads((await loop.run_in_executor(None, lambda: _get(base + "/config.json")))[1])
            assert pub["instanceName"] == "Friday"
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_post_rejects_non_json_content_type():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            _, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            code, _ = await loop.run_in_executor(
                None, lambda: _post(base + "/admin", {"instanceName": "Friday"}, "pw", content_type="text/plain")
            )
            assert code == 415
            assert not os.path.exists(p)  # config untouched
            await runner.cleanup()

    asyncio.run(scenario())


def test_refresh_emotes_bumps_rev_and_persists():
    # NOTE: rewritten for the real (Task 4) refresh-emotes -- it used to be a blind counter
    # bump with no fetcher involved at all. A fetcher that returns a different emote name each
    # call gives two genuine map changes in a row, so rev advances the same way (1, then 2)
    # but now for a real reason, and we keep checking disk + /config.json persistence.
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            calls = {"n": 0}

            async def fetch(set_id):
                calls["n"] += 1
                return [{"name": "E%d" % calls["n"], "id": "e%d" % calls["n"], "flags": 0, "data": {"flags": 0}}]

            app, runner = _serve(admin_pw="pw", cfgpath=p, emote_fetcher=fetch)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            r1 = await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "pw"))
            assert r1[0] == 200 and json.loads(r1[1])["emoteRev"] == 1
            r2 = await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "pw"))
            assert json.loads(r2[1])["emoteRev"] == 2
            assert app["config"]["emoteRev"] == 2
            assert json.load(open(p))["emoteRev"] == 2
            pub = json.loads((await loop.run_in_executor(None, lambda: _get(base + "/config.json")))[1])
            assert pub["emoteRev"] == 2
            await runner.cleanup()

    asyncio.run(scenario())


def test_refresh_emotes_gated():
    async def disabled():
        _, runner = _serve(admin_pw="")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        assert (await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {})))[0] == 503
        await runner.cleanup()

    asyncio.run(disabled())


def test_admin_form_has_setids_and_refresh():
    async def scenario():
        _, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        code, body = await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw"))
        assert code == 200
        assert 'id="sevenSetIds"' in body and 'id="refreshEmotes"' in body
        assert 'id="sevenIncludeGlobal"' not in body  # legacy control removed
        await runner.cleanup()

    asyncio.run(scenario())


def test_config_save_preserves_emoterev_and_applies_setids():
    # NOTE: rewritten for the real (Task 4) refresh-emotes. Saving new setIds now triggers an
    # immediate refetch (see test_saving_changed_set_ids_triggers_a_refresh), so this fetcher
    # returns the SAME map regardless of set_id -- the refetch is real but yields no change,
    # which is what actually exercises "preserved, not reset" instead of masking it.
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")

            async def fetch(set_id):
                return [{"name": "A", "id": "a", "flags": 0, "data": {"flags": 0}}]

            app, runner = _serve(admin_pw="pw", cfgpath=p, emote_fetcher=fetch)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "pw"))  # rev -> 1
            await loop.run_in_executor(
                None,
                lambda: _post(
                    base + "/admin",
                    {"instanceName": "X", "sevenTv": {"enabled": True, "setIds": ["setA", "global"]}},
                    "pw",
                ),
            )
            assert app["config"]["emoteRev"] == 1  # preserved, not reset
            assert app["config"]["sevenTv"]["setIds"] == ["setA", "global"]  # form applied
            pub = json.loads((await loop.run_in_executor(None, lambda: _get(base + "/config.json")))[1])
            assert pub["sevenTv"]["setIds"] == ["setA", "global"]
            assert json.load(open(p))["sevenTv"]["setIds"] == ["setA", "global"]
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_form_renders_current_setids():
    async def scenario():
        cfg = cfgmod.validate_config({"sevenTv": {"enabled": True, "setIds": ["aaa", "bbb"]}})[0]
        _, runner = _serve(admin_pw="pw", cfg=cfg)
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        _, body = await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw"))
        assert "aaa\nbbb" in body  # newline-joined inside the textarea
        await runner.cleanup()

    asyncio.run(scenario())


def test_refresh_emotes_actually_fetches_and_reports_change():
    async def scenario():
        cfg = default_cfg()
        fetched = {"global": [emote_entry("KEKW", "k")]}

        async def fetch(set_id):
            return fetched.get(set_id, [])

        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "config.json")
            app = create_app(cfg, path, "pw", emote_fetcher=fetch)
            runner = web.AppRunner(app)
            base = await _start(runner)
            loop = asyncio.get_running_loop()

            status, body = await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, pw="pw"))
            first = json.loads(body)
            assert status == 200 and first["changed"] is True
            assert first["count"] == 1 and first["emoteRev"] == 1

            status, body = await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, pw="pw"))
            again = json.loads(body)
            assert again["changed"] is False and again["emoteRev"] == 1

            fetched["global"] = [emote_entry("KEKW", "k"), emote_entry("PogU", "p")]
            status, body = await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, pw="pw"))
            third = json.loads(body)
            assert third["changed"] is True and third["count"] == 2 and third["emoteRev"] == 2
            await runner.cleanup()

    asyncio.run(scenario())


def test_refresh_emotes_requires_auth():
    async def scenario():
        cfg = default_cfg()

        async def fetch(set_id):  # must be async even though auth rejects first
            raise AssertionError("must not fetch on an unauthorized request")

        app = create_app(cfg, scratch_path(), "pw", emote_fetcher=fetch)
        runner = web.AppRunner(app)
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        status, _ = await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}))
        assert status == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_saving_changed_set_ids_triggers_a_refresh():
    async def scenario():
        cfg = default_cfg()
        calls = []

        async def fetch(set_id):
            calls.append(set_id)
            return [emote_entry("A", "a")]

        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "config.json")
            app = create_app(cfg, path, "pw", emote_fetcher=fetch)
            runner = web.AppRunner(app)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            status, _ = await loop.run_in_executor(
                None,
                lambda: _post(
                    base + "/admin",
                    {
                        "instanceName": "WP",
                        "reactionSet": ["👍"],
                        "historySize": 50,
                        "sevenTv": {"enabled": True, "setIds": ["newset"]},
                    },
                    pw="pw",
                ),
            )
            assert status == 200
            assert "newset" in calls
            await runner.cleanup()

    asyncio.run(scenario())


def test_saving_unrelated_field_does_not_refetch():
    async def scenario():
        cfg = default_cfg()
        calls = []

        async def fetch(set_id):
            calls.append(set_id)
            return [emote_entry("A", "a")]

        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "config.json")
            app = create_app(cfg, path, "pw", emote_fetcher=fetch)
            runner = web.AppRunner(app)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(
                None,
                lambda: _post(
                    base + "/admin",
                    {
                        "instanceName": "Renamed",
                        "reactionSet": ["👍"],
                        "historySize": 50,
                        "sevenTv": {"enabled": True, "setIds": ["global"]},
                    },
                    pw="pw",
                ),
            )
            assert calls == []
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_save_clears_config_on_disk_ok_flag():
    # A rejected config.json on disk (config_on_disk_ok=False -- see make_app /
    # refresh_emotes in watchparty/chat/emotepoll.py) must be treated as valid again after a
    # successful admin Save: the save just wrote a fresh, valid file, so the guard that
    # stops refresh_emotes from clobbering a BAD file no longer applies, and skipping
    # persistence from here on would be a needless (and confusing) regression.
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")

            async def fetch(set_id):
                return [emote_entry(set_id.upper(), set_id)]  # each set adds its own emote

            app = create_app(default_cfg(), p, "pw", emote_fetcher=fetch, config_on_disk_ok=False)
            runner = web.AppRunner(app)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            assert app["config_state"]["on_disk_ok"] is False
            rev0 = app["emotes"].rev
            # A changed set list makes admin_post run refresh_emotes itself. That refresh
            # persists emoteRev ONLY if the flag was cleared before it ran, so the file's
            # emoteRev catching up proves the clear-then-refresh order.
            status, _ = await loop.run_in_executor(
                None,
                lambda: _post(
                    base + "/admin",
                    {
                        "instanceName": "WP",
                        "reactionSet": ["👍"],
                        "historySize": 50,
                        "sevenTv": {"enabled": True, "setIds": ["global", "extra"]},
                    },
                    pw="pw",
                ),
            )
            assert status == 200
            assert app["config_state"]["on_disk_ok"] is True
            assert app["emotes"].rev > rev0
            assert json.load(open(p))["emoteRev"] == app["emotes"].rev
            # Prove the flag isn't cosmetic: a subsequent refresh now persists again.
            await refresh_emotes(app)
            assert json.load(open(p))["emoteRev"] == app["emotes"].rev
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_save_that_cannot_write_returns_json_error_and_applies_nothing():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            blocker = os.path.join(d, "not-a-dir")
            open(blocker, "w").close()  # config's parent is a FILE -> OSError
            app, runner = _serve("pw", cfgpath=os.path.join(blocker, "config.json"))
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            status, body = await loop.run_in_executor(
                None,
                lambda: _post(
                    base + "/admin",
                    {
                        "instanceName": "Renamed",
                        "reactionSet": ["👍"],
                        "historySize": 50,
                        "sevenTv": {"enabled": True, "setIds": ["global"]},
                    },
                    pw="pw",
                ),
            )
            assert status == 500
            assert json.loads(body)["error"].startswith("could not save config")
            assert app["config"]["instanceName"] != "Renamed"
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_page_shows_emote_status():
    async def scenario():
        cfg = default_cfg()

        async def fetch(set_id):
            return [emote_entry("A", "a")]

        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "config.json")
            app = create_app(cfg, path, "pw", emote_fetcher=fetch)
            runner = web.AppRunner(app)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, pw="pw"))
            status, html = await loop.run_in_executor(None, lambda: _get(base + "/admin", pw="pw"))
            assert status == 200 and "1 emotes loaded" in html
            await runner.cleanup()

    asyncio.run(scenario())


# ---- no call participant limit (callMaxMembers, removed 2026-10-31) ----


def test_admin_has_no_call_limit_and_an_old_form_still_saves():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            page = (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw")))[1]
            assert "callMaxMembers" not in page
            # an admin tab left open across the deploy still sends the key: ignored, not an error
            code, _ = await loop.run_in_executor(
                None, lambda: _post(base + "/admin", {"callMaxMembers": 4, "instanceName": "Friday"}, "pw")
            )
            assert code == 200 and app["config"]["instanceName"] == "Friday"
            assert "callMaxMembers" not in app["config"] and "callMaxMembers" not in json.load(open(p))
            await runner.cleanup()

    asyncio.run(scenario())


# ---- party copies switch (partyCopies) ----


def test_admin_party_copies_checkbox_set_keep_clear():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            post = lambda body: loop.run_in_executor(None, lambda: _post(base + "/admin", body, "pw"))
            pub = lambda: loop.run_in_executor(None, lambda: _get(base + "/config.json"))
            page = (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw")))[1]
            assert (
                'id="partyCopies"' in page and "checked" in page.split('id="partyCopies"')[1].split(">", 1)[0]
            )  # on by default
            assert "partyCopies:" in page  # the Save handler submits it
            assert json.loads((await pub())[1])["partyCopies"] is True  # what local-copy.js reads
            assert (await post({"partyCopies": False}))[0] == 200
            assert app["config"]["partyCopies"] is False and json.load(open(p))["partyCopies"] is False
            assert json.loads((await pub())[1])["partyCopies"] is False
            # a form from before the switch existed keeps it off
            assert (await post({"instanceName": "Friday"}))[0] == 200
            assert app["config"]["partyCopies"] is False
            assert (await post({"partyCopies": True}))[0] == 200
            assert json.loads((await pub())[1])["partyCopies"] is True
            await runner.cleanup()

    asyncio.run(scenario())


# ---- calls: the STUN servers and the relay probe (callStun, relayProbe; 2026-12-10) ----


def test_admin_call_settings_set_keep_and_empty():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            post = lambda body: loop.run_in_executor(None, lambda: _post(base + "/admin", body, "pw"))
            get = lambda: loop.run_in_executor(None, lambda: _get(base + "/admin", "pw"))
            page = (await get())[1]
            box = page.split('id="callStun"')[1].split("</textarea>")[0]
            assert "stun:stun.cloudflare.com:3478" in box  # the built-in one, shown and editable
            assert "checked" not in page.split('id="relayProbe"')[1].split(">", 1)[0]  # off by default
            assert "callStun:" in page and "relayProbe:" in page  # the Save handler submits both
            assert "callSfu" not in page and "LiveKit" not in page
            assert (await post({"callStun": ["stun:mine.example:3478"], "relayProbe": True}))[0] == 200
            assert app["config"]["callStun"] == ["stun:mine.example:3478"] and app["config"]["relayProbe"] is True
            assert json.load(open(p))["callStun"] == ["stun:mine.example:3478"]
            # a form from before these existed (a tab open across the deploy) keeps both
            assert (await post({"instanceName": "Friday", "callSfu": True}))[0] == 200
            assert app["config"]["callStun"] == ["stun:mine.example:3478"] and app["config"]["relayProbe"] is True
            page = (await get())[1]
            assert "stun:mine.example:3478" in page.split('id="callStun"')[1].split("</textarea>")[0]
            assert "checked" in page.split('id="relayProbe"')[1].split(">", 1)[0]
            assert "Callers find each other through stun:mine.example:3478." in page
            # emptied: none is handed out, and the page says what that means
            assert (await post({"callStun": []}))[0] == 200 and app["config"]["callStun"] == []
            assert "No STUN server: calls connect on a tailnet or a LAN only." in (await get())[1]
            assert (await post({"callStun": ["turn:x.example"]}))[0] == 400
            await runner.cleanup()

    asyncio.run(scenario())


def test_a_non_ascii_admin_password_works_and_a_non_ascii_guess_is_a_401():
    # hmac.compare_digest raises TypeError on non-ASCII str: every attempt was a 500.
    async def scenario():
        _, runner = _serve(admin_pw="pässwörd")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pässwörd")))[0] == 200
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "wröng")))[0] == 401
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "wrong")))[0] == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_refresh_emotes_needs_the_json_content_type_like_save():
    # Same CSRF barrier as POST /admin: a cross-site form can't send application/json without a
    # preflight, and /admin answers no CORS.
    async def scenario():
        _, runner = _serve(admin_pw="pw", emote_fetcher=None)
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        st, _ = await loop.run_in_executor(
            None,
            lambda: _post(base + "/admin/refresh-emotes", {}, "pw", content_type="application/x-www-form-urlencoded"),
        )
        assert st == 415
        st, _ = await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "pw"))
        assert st == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_admin_page_sends_json_on_refresh():
    from watchparty import admin
    from watchparty.chat import emotes

    page = admin.render_admin(default_cfg(), emotes.EmoteCache())
    i = page.index("/refresh-emotes'")
    assert "application/json" in page[i : i + 200]


def test_the_admin_page_links_to_the_homepage_and_the_viewers_guide():
    """Both beside /admin, so relative links hold under any base path; the guide is a served file."""
    from watchparty import admin, assets
    from watchparty.chat import emotes

    page = admin.render_admin(default_cfg(), emotes.EmoteCache())
    assert '<a class="nav" href="./">' in page and "Home page</a>" in page  # (in the drawer)
    assert '<a class="nav" href="help.html" target="_blank" rel="noopener"' in page
    assert "help.html" in assets.WEB_ASSETS


# ---- party room grace (roomGraceMin) ----


def test_admin_room_grace_set_and_kept_by_an_older_form():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            post = lambda body: loop.run_in_executor(None, lambda: _post(base + "/admin", body, "pw"))
            page = (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw")))[1]
            assert 'id="roomGraceMin"' in page and 'value="240"' in page.split('id="roomGraceMin"')[1].split(">", 1)[0]
            assert "roomGraceMin:" in page  # the Save handler submits it
            assert (await post({"roomGraceMin": 720}))[0] == 200
            assert app["config"]["roomGraceMin"] == 720 and json.load(open(p))["roomGraceMin"] == 720
            assert (await post({"instanceName": "Friday"}))[0] == 200  # a form from before the field
            assert app["config"]["roomGraceMin"] == 720
            assert (await post({"roomGraceMin": 1}))[0] == 400
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_jellyfin_public_url_set_and_kept_by_an_older_form():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            post = lambda body: loop.run_in_executor(None, lambda: _post(base + "/admin", body, "pw"))
            page = (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw")))[1]
            assert 'id="jellyfinPublicUrl"' in page and "jellyfinPublicUrl:" in page
            assert (await post({"jellyfinPublicUrl": "https://jf.example.ts.net/"}))[0] == 200
            assert app["config"]["jellyfinPublicUrl"] == "https://jf.example.ts.net"
            assert (
                json.loads((await loop.run_in_executor(None, lambda: _get(base + "/config.json")))[1])[
                    "jellyfinPublicUrl"
                ]
                == "https://jf.example.ts.net"
            )
            assert (await post({"instanceName": "Friday"}))[0] == 200  # a form from before the field
            assert app["config"]["jellyfinPublicUrl"] == "https://jf.example.ts.net"
            assert (await post({"jellyfinPublicUrl": "not a url"}))[0] == 400
            page = (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw")))[1]
            assert 'value="https://jf.example.ts.net"' in page
            await runner.cleanup()

    asyncio.run(scenario())


def test_wrong_passwords_lock_the_check_for_longer_each_time(monkeypatch):
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        get = lambda pw: loop.run_in_executor(None, lambda: http(base + "/admin", headers=_auth(pw)))
        assert (await get(None))[0] == 401  # the browser's first ask carries no password: not counted
        for _ in range(admin.ADMIN_FREE_TRIES):
            assert (await get("guess"))[0] == 401
        assert (await get("pw"))[0] == 200  # still in: the free tries reset on the right one
        for _ in range(admin.ADMIN_FREE_TRIES + 1):
            assert (await get("guess"))[0] == 401  # the last of these locks it for 1 s
        st, h, _ = await get("pw")
        assert st == 429 and h["Retry-After"] == "1"  # even the right one, until the lock ends
        clock[0] += 1.01
        assert (await get("guess"))[0] == 401  # the next wrong one: 2 s
        st, h, _ = await get("guess")
        assert st == 429 and h["Retry-After"] == "2"
        clock[0] += 2.01
        assert (await get("pw"))[0] == 200
        assert app["admin_fails"]["by"] == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_lock_on_one_address_never_holds_another(monkeypatch):
    """Behind a public tunnel a stranger's guesses lock only the stranger (README: Self-hosting)."""
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()

        def get(pw, ip):
            h = dict(_auth(pw), **{"X-Forwarded-For": ip})
            return loop.run_in_executor(None, lambda: http(base + "/admin", headers=h))

        for _ in range(admin.ADMIN_FREE_TRIES + 3):
            await get("guess", "203.0.113.66")
        st, h, _ = await get("pw", "203.0.113.66")
        assert st == 429 and h["Retry-After"] == "1"  # the stranger is locked (the later tries bounced)
        assert (await get("pw", "198.51.100.7"))[0] == 200  # the owner is not
        # the client's own X-Forwarded-For entries don't pick the address: the proxy's last one does
        st, _, _ = await get("pw", "198.51.100.7, 203.0.113.66")
        assert st == 429
        await runner.cleanup()

    asyncio.run(scenario())


def test_guesses_from_many_addresses_lock_all_but_those_that_signed_in(monkeypatch):
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()

        def get(pw, ip):
            h = dict(_auth(pw), **{"X-Forwarded-For": ip})
            return loop.run_in_executor(None, lambda: http(base + "/admin", headers=h))

        assert (await get("pw", "198.51.100.7"))[0] == 200  # the owner signed in earlier
        for i in range(admin.ADMIN_ALL_FAILS + 1):  # one wrong guess each from many addresses
            clock[0] += 1
            assert (await get("guess", "203.0.113.%d" % (i % 250)))[0] == 401
        st, h, _ = await get("pw", "192.0.2.1")  # a new address, even with the right password
        assert st == 429 and int(h["Retry-After"]) == admin.ADMIN_ALL_LOCK_S
        assert (await get("pw", "198.51.100.7"))[0] == 200  # the owner's address still gets in
        clock[0] += admin.ADMIN_ALL_LOCK_S + 1
        assert (await get("pw", "192.0.2.1"))[0] == 200  # and the lock ends
        await runner.cleanup()

    asyncio.run(scenario())


def test_one_address_alone_cannot_trip_the_backstop(monkeypatch):
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario():
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        h = dict(_auth("guess"), **{"X-Forwarded-For": "203.0.113.66"})
        # guessing as fast as its own lock lets it, for the whole window
        end = clock[0] + admin.ADMIN_ALL_WINDOW_S
        while clock[0] < end:
            await loop.run_in_executor(None, lambda: http(base + "/admin", headers=h))
            clock[0] += 0.5
        assert app["admin_fails"]["until"] == 0.0
        assert (await loop.run_in_executor(None, lambda: http(base + "/admin", headers=_auth("pw"))))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_remembered_addresses_stay_bounded(monkeypatch):
    from watchparty import admin

    monkeypatch.setattr(admin, "ADMIN_ADDRS_MAX", 8)
    by = {"10.0.0.%d" % i: {"n": 1, "last": float(i), "until": 0.0} for i in range(8)}
    admin._forget_addrs(by, now=5.0)  # none stale yet: the oldest half goes
    assert sorted(by) == ["10.0.0.4", "10.0.0.5", "10.0.0.6", "10.0.0.7"]
    admin._forget_addrs(by, now=5.0 + admin.ADMIN_FAIL_FORGET_S + 10)  # all stale
    assert by == {}
