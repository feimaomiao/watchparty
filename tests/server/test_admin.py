from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import tempfile
import threading
from pathlib import Path
from typing import TYPE_CHECKING, cast

import pytest
from aiohttp import web
from helpers import admin_page, checked_cfg, default_cfg, emote_entry, http, scratch_path, web_file
from helpers import start as _start

from watchparty import admin, keys, settings
from watchparty import config as cfgmod
from watchparty.app import create_app
from watchparty.chat.emotepoll import refresh_emotes

if TYPE_CHECKING:
    from collections.abc import Mapping
    from email.message import Message

    from watchparty.chat.emotes import Fetcher
    from watchparty.config import Config
    from watchparty.jsonfile import Json
    from watchparty.wire import HistoryEntry

type Answer = tuple[int, Message, str]


def _serve(
    admin_pw: str, cfg: Config | None = None, cfgpath: str | None = None, emote_fetcher: Fetcher | None = None
) -> tuple[web.Application, web.AppRunner]:
    cfg = cfg if cfg is not None else default_cfg()
    app = create_app(cfg, cfgpath or scratch_path(), admin_pw, emote_fetcher=emote_fetcher)
    return app, web.AppRunner(app)


def _auth(pw: str | None) -> dict[str, str]:
    if pw is None:
        return {}
    return {"Authorization": "Basic " + base64.b64encode(("admin:" + pw).encode()).decode()}


def _get(url: str, pw: str | None = None) -> tuple[int, str]:
    status, _, body = http(url, headers=_auth(pw))
    return status, body


def _post(
    url: str, payload: Mapping[str, object], pw: str | None = None, content_type: str = "application/json"
) -> tuple[int, str]:
    status, _, body = http(
        url, data=json.dumps(payload).encode(), method="POST", headers={"Content-Type": content_type, **_auth(pw)}
    )
    return status, body


def test_admin_and_its_emote_refresh_need_the_password_and_json() -> None:
    # application/json is the CSRF barrier: a cross-site form can't send it without a preflight,
    # and /admin answers no CORS. Neither a wrong password nor a form body may fetch or save.
    allowed = {"fetch": False}

    async def fetch(set_id: str) -> list[Json]:
        assert allowed["fetch"], "fetched on a refused request"
        return [emote_entry("A", "a")]

    async def scenario() -> None:
        _, runner = _serve(admin_pw="")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin")))[0] == 503
        assert (await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {})))[0] == 503
        await runner.cleanup()

        p = scratch_path()
        _, runner = _serve(admin_pw="s3cret", cfgpath=p, emote_fetcher=fetch)
        base = await _start(runner)
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin")))[0] == 401
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "wrong")))[0] == 401
        code, body = await loop.run_in_executor(None, lambda: _get(base + "/admin", "s3cret"))
        assert code == 200 and admin_page(body)["settings"]["instanceName"]
        body = {"instanceName": "Friday"}
        for path in ("/admin", "/admin/refresh-emotes"):
            for pw in (None, "wrong"):
                assert (await loop.run_in_executor(None, _post, base + path, body, pw))[0] == 401, path
            for ctype in ("text/plain", "application/x-www-form-urlencoded"):
                assert (await loop.run_in_executor(None, _post, base + path, body, "s3cret", ctype))[0] == 415, path
            assert not os.path.exists(p)
        allowed["fetch"] = True
        assert (await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "s3cret")))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_admin_post_validates_and_persists() -> None:
    async def scenario() -> None:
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
            with open(p, encoding="utf-8") as _f:
                assert json.load(_f)["instanceName"] == "Friday"
            assert app[keys.CONFIG]["historySize"] == 25
            pub = json.loads((await loop.run_in_executor(None, lambda: _get(base + "/config.json")))[1])
            assert pub["instanceName"] == "Friday"
            await runner.cleanup()

    asyncio.run(scenario())


def _line(n: int) -> HistoryEntry:
    return cast("HistoryEntry", {"id": n, "user": "Alice", "text": str(n)})


def test_lowering_history_size_trims_the_rooms_there_now() -> None:
    async def scenario() -> None:
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        hub = app[keys.HUB]
        room = hub.room("room:group1")
        for i in range(30):
            room.history.append(_line(i))
        loop = asyncio.get_running_loop()
        got = await loop.run_in_executor(None, lambda: _post(base + "/admin", {"historySize": 10}, "pw"))
        assert got[0] == 200
        room = hub.rooms["room:group1"]
        assert room.history.maxlen == 10 and [e["id"] for e in room.history] == list(range(20, 30))
        room.history.append(_line(30))
        assert len(room.history) == 10
        assert hub._save_timer is not None
        await runner.cleanup()

    asyncio.run(scenario())


def test_saving_set_ids_applies_them_refetches_only_when_they_change_and_keeps_emoterev() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            calls = []

            async def fetch(set_id: str) -> list[Json]:
                calls.append(set_id)
                return [emote_entry("A", "a")]

            app, runner = _serve(admin_pw="pw", cfgpath=p, emote_fetcher=fetch)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            post = lambda body: loop.run_in_executor(None, lambda: _post(base + "/admin", body, "pw"))
            await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "pw"))
            calls.clear()
            assert (await post({"instanceName": "Renamed", "sevenTv": {"enabled": True, "setIds": ["global"]}}))[
                0
            ] == 200
            assert calls == []
            seven = {"enabled": True, "setIds": ["setA", "global"]}
            assert (await post({"instanceName": "X", "sevenTv": seven}))[0] == 200
            assert "setA" in calls
            assert app[keys.CONFIG]["emoteRev"] == 1
            assert app[keys.CONFIG]["sevenTv"] == seven and json.load(open(p, encoding="utf-8"))["sevenTv"] == seven
            page = (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw")))[1]
            assert admin_page(page)["status"]["emotes"].startswith("1 emotes loaded")
            await runner.cleanup()

    asyncio.run(scenario())


def test_refresh_emotes_actually_fetches_and_reports_change() -> None:
    async def scenario() -> None:
        cfg = default_cfg()
        fetched = {"global": [emote_entry("KEKW", "k")]}

        async def fetch(set_id: str) -> list[Json]:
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
            assert app[keys.CONFIG]["emoteRev"] == 2 and json.load(open(path, encoding="utf-8"))["emoteRev"] == 2
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_save_clears_config_on_disk_ok_flag() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")

            async def fetch(set_id: str) -> list[Json]:
                return [emote_entry(set_id.upper(), set_id)]

            app = create_app(default_cfg(), p, "pw", emote_fetcher=fetch, config_on_disk_ok=False)
            runner = web.AppRunner(app)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            assert app[keys.CONFIG_STATE]["on_disk_ok"] is False
            rev0 = app[keys.EMOTES].rev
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
            assert app[keys.CONFIG_STATE]["on_disk_ok"] is True
            assert app[keys.EMOTES].rev > rev0
            assert json.load(open(p, encoding="utf-8"))["emoteRev"] == app[keys.EMOTES].rev
            await refresh_emotes(app)
            assert json.load(open(p, encoding="utf-8"))["emoteRev"] == app[keys.EMOTES].rev
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_save_that_cannot_write_returns_json_error_and_applies_nothing() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            blocker = os.path.join(d, "not-a-dir")
            open(blocker, "w", encoding="utf-8").close()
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
            assert app[keys.CONFIG]["instanceName"] != "Renamed"
            await runner.cleanup()

    asyncio.run(scenario())


def test_a_non_ascii_admin_password_works_and_a_non_ascii_guess_is_a_401() -> None:
    # hmac.compare_digest raises TypeError on non-ASCII str: every attempt was a 500.
    async def scenario() -> None:
        _, runner = _serve(admin_pw="pässwörd")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pässwörd")))[0] == 200
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "wröng")))[0] == 401
        assert (await loop.run_in_executor(None, lambda: _get(base + "/admin", "wrong")))[0] == 401
        await runner.cleanup()

    asyncio.run(scenario())


def test_every_setting_has_its_field_and_goes_out_with_save() -> None:
    from watchparty.chat import emotes

    page = admin.admin_page(default_cfg(), emotes.EmoteCache())
    ours = set(cfgmod.DEFAULTS) - {"emoteRev", "jellyfinId"}
    assert set(page["settings"]) | set(page["kept"]) == ours and set(page["kept"]) == set(cfgmod.SECRET_KEYS)
    source = Path(settings.ROOT, "web/src/admin")
    fields = dict(
        re.findall(r"^  (\w+): \{ page: '\w+', el: '(\w+)'", (source / "settings.ts").read_text("utf-8"), re.M)
    )
    assert set(fields) == ours - set(cfgmod.FILE_ONLY)
    pages = (source / "pages.tsx").read_text("utf-8")
    for el in (*fields.values(), *cfgmod.FILE_ONLY):
        assert re.search(r"\bid=\"%s\"" % el, pages), el


def test_the_page_is_given_each_setting_as_it_is_saved() -> None:
    from watchparty.chat import emotes

    changed = {
        "partyCopies": False,
        "relayProbe": True,
        "roomGraceMin": 720,
        "jellyfinPublicUrl": "https://jf.example.ts.net",
        "callStun": ["stun:a.example:3478", "stun:b.example:3478"],
        "sevenTv": {"enabled": True, "setIds": ["aaa", "bbb"]},
    }
    page = admin_page(admin.render_admin(checked_cfg(changed), emotes.EmoteCache()))
    assert {k: page["settings"][k] for k in changed} == changed


def test_no_text_of_a_setting_ends_the_pages_data() -> None:
    from watchparty.chat import emotes

    name = "</script><script>alert(1)</script><!--{x}"
    html = admin.render_admin(checked_cfg({"instanceName": name}), emotes.EmoteCache(), ice_status=name)
    assert html.count("<script>alert") == 0 and html.count("<!--") == 0
    page = admin_page(html)
    assert page["settings"]["instanceName"] == page["status"]["calls"] == name


def test_the_admin_page_links_to_the_homepage_and_the_viewers_guide() -> None:
    from watchparty import assets

    drawer = Path(settings.ROOT, "web/src/admin/app.tsx").read_text("utf-8")
    assert 'href="./"' in drawer and 'href="help.html" target="_blank" rel="noopener"' in drawer
    assert "help.html" in assets.WEB_ASSETS


def test_wrong_passwords_lock_the_check_for_longer_each_time(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario() -> None:
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        get = lambda pw: loop.run_in_executor(None, lambda: http(base + "/admin", headers=_auth(pw)))
        assert (await get(None))[0] == 401
        for _ in range(admin.ADMIN_FREE_TRIES):
            assert (await get("guess"))[0] == 401
        assert (await get("pw"))[0] == 200
        for _ in range(admin.ADMIN_FREE_TRIES + 1):
            assert (await get("guess"))[0] == 401
        st, h, _ = await get("pw")
        assert st == 429 and h["Retry-After"] == "1"
        clock[0] += 1.01
        assert (await get("guess"))[0] == 401
        st, h, _ = await get("guess")
        assert st == 429 and h["Retry-After"] == "2"
        clock[0] += 2.01
        assert (await get("pw"))[0] == 200
        assert app[keys.ADMIN_THROTTLE].by == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_lock_on_one_address_never_holds_another(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario() -> None:
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()

        def get(pw: str, ip: str) -> asyncio.Future[Answer]:
            h = dict(_auth(pw), **{"X-Forwarded-For": ip})
            return loop.run_in_executor(None, lambda: http(base + "/admin", headers=h))

        for _ in range(admin.ADMIN_FREE_TRIES + 3):
            await get("guess", "203.0.113.66")
        st, h, _ = await get("pw", "203.0.113.66")
        assert st == 429 and h["Retry-After"] == "1"
        assert (await get("pw", "198.51.100.7"))[0] == 200
        st, _, _ = await get("pw", "198.51.100.7, 203.0.113.66")
        assert st == 429
        await runner.cleanup()

    asyncio.run(scenario())


def test_guesses_from_many_addresses_lock_all_but_those_that_signed_in(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario() -> None:
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()

        def get(pw: str, ip: str) -> asyncio.Future[Answer]:
            h = dict(_auth(pw), **{"X-Forwarded-For": ip})
            return loop.run_in_executor(None, lambda: http(base + "/admin", headers=h))

        assert (await get("pw", "198.51.100.7"))[0] == 200
        for i in range(admin.ADMIN_ALL_FAILS + 1):
            clock[0] += 1
            assert (await get("guess", "203.0.113.%d" % (i % 250)))[0] == 401
        st, h, _ = await get("pw", "192.0.2.1")
        assert st == 429 and int(h["Retry-After"]) == admin.ADMIN_ALL_LOCK_S
        assert (await get("pw", "198.51.100.7"))[0] == 200
        clock[0] += admin.ADMIN_ALL_LOCK_S + 1
        assert (await get("pw", "192.0.2.1"))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_one_address_alone_cannot_trip_the_backstop(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario() -> None:
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        h = dict(_auth("guess"), **{"X-Forwarded-For": "203.0.113.66"})
        end = clock[0] + admin.ADMIN_ALL_WINDOW_S
        while clock[0] < end:
            await loop.run_in_executor(None, lambda: http(base + "/admin", headers=h))
            clock[0] += 0.5
        assert app[keys.ADMIN_THROTTLE].until == 0.0
        assert (await loop.run_in_executor(None, lambda: http(base + "/admin", headers=_auth("pw"))))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_remembered_addresses_stay_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    monkeypatch.setattr(admin, "ADMIN_ADDRS_MAX", 8)
    throttle = admin.LoginThrottle()
    throttle.by = {"10.0.0.%d" % i: {"n": 1, "last": float(i), "until": 0.0} for i in range(8)}
    throttle._forget_addrs(now=5.0)
    assert sorted(throttle.by) == ["10.0.0.4", "10.0.0.5", "10.0.0.6", "10.0.0.7"]
    throttle._forget_addrs(now=5.0 + admin.ADMIN_FAIL_FORGET_S + 10)
    assert throttle.by == {}


def test_wrong_passwords_checked_at_once_are_all_counted(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    together = threading.Barrier(4, timeout=5)

    def slow_and_wrong(stored: str, word: str) -> bool:
        together.wait()
        return False

    monkeypatch.setattr(admin, "password_ok", slow_and_wrong)

    async def scenario() -> None:
        app = create_app(default_cfg(), scratch_path(), "pw")
        tries = [admin._password_state(app, "203.0.113.9", "", "guess-%d" % i) for i in range(4)]
        assert await asyncio.gather(*tries) == ["unauth"] * 4
        assert app[keys.ADMIN_THROTTLE].by["203.0.113.9"]["n"] == 4

    asyncio.run(scenario())


def test_admin_pages_never_ask_another_host() -> None:
    for name in ("admin.js", "admin-signin.js"):
        uses = web_file(name).split("location.pathname")[1:]
        assert uses and all(re.match(r"""\.replace\(/\^\\/\+/, ['"]/['"]\)""", u) for u in uses)
