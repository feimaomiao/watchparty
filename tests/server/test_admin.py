from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import tempfile
from typing import TYPE_CHECKING, cast

import pytest
from aiohttp import web
from helpers import checked_cfg, default_cfg, emote_entry, http, scratch_path
from helpers import start as _start

from watchparty import admin, keys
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

type Answer = tuple[int, Message, str]  # helpers.http's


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
        _, runner = _serve(admin_pw="")  # (Jellyfin sign-in off and no password: /admin is off)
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
        assert code == 200 and "<form" in body.lower()
        body = {"instanceName": "Friday"}
        for path in ("/admin", "/admin/refresh-emotes"):
            for pw in (None, "wrong"):
                assert (await loop.run_in_executor(None, _post, base + path, body, pw))[0] == 401, path
            for ctype in ("text/plain", "application/x-www-form-urlencoded"):
                assert (await loop.run_in_executor(None, _post, base + path, body, "s3cret", ctype))[0] == 415, path
            assert not os.path.exists(p)  # config untouched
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
            assert app[keys.CONFIG]["historySize"] == 25  # live applied
            pub = json.loads((await loop.run_in_executor(None, lambda: _get(base + "/config.json")))[1])
            assert pub["instanceName"] == "Friday"
            await runner.cleanup()

    asyncio.run(scenario())


def _line(n: int) -> HistoryEntry:
    """What trimming looks at, no more."""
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
        assert len(room.history) == 10  # (and it keeps the new number from now on)
        assert hub._save_timer is not None  # the trimmed history goes to disk too
        await runner.cleanup()

    asyncio.run(scenario())


def test_saving_set_ids_applies_them_refetches_only_when_they_change_and_keeps_emoterev() -> None:
    # The fetcher returns the SAME map whatever the set: the refetch a new list triggers is real
    # but changes nothing, which is what exercises "emoteRev preserved, not reset".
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
            await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "pw"))  # rev -> 1
            calls.clear()
            assert (await post({"instanceName": "Renamed", "sevenTv": {"enabled": True, "setIds": ["global"]}}))[
                0
            ] == 200
            assert calls == []  # an unrelated field: no refetch
            seven = {"enabled": True, "setIds": ["setA", "global"]}
            assert (await post({"instanceName": "X", "sevenTv": seven}))[0] == 200
            assert "setA" in calls  # a changed list is fetched at once
            assert app[keys.CONFIG]["emoteRev"] == 1  # preserved, not reset
            assert app[keys.CONFIG]["sevenTv"] == seven and json.load(open(p, encoding="utf-8"))["sevenTv"] == seven
            page = (await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw")))[1]
            assert 'id="refreshEmotes"' in page and "1 emotes loaded" in page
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
    # A rejected config.json on disk (config_on_disk_ok=False -- see make_app /
    # refresh_emotes in watchparty/chat/emotepoll.py) must be treated as valid again after a
    # successful admin Save: the save just wrote a fresh, valid file, so the guard that
    # stops refresh_emotes from clobbering a BAD file no longer applies, and skipping
    # persistence from here on would be a needless (and confusing) regression.
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")

            async def fetch(set_id: str) -> list[Json]:
                return [emote_entry(set_id.upper(), set_id)]  # each set adds its own emote

            app = create_app(default_cfg(), p, "pw", emote_fetcher=fetch, config_on_disk_ok=False)
            runner = web.AppRunner(app)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            assert app[keys.CONFIG_STATE]["on_disk_ok"] is False
            rev0 = app[keys.EMOTES].rev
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
            assert app[keys.CONFIG_STATE]["on_disk_ok"] is True
            assert app[keys.EMOTES].rev > rev0
            assert json.load(open(p, encoding="utf-8"))["emoteRev"] == app[keys.EMOTES].rev
            # Prove the flag isn't cosmetic: a subsequent refresh now persists again.
            await refresh_emotes(app)
            assert json.load(open(p, encoding="utf-8"))["emoteRev"] == app[keys.EMOTES].rev
            await runner.cleanup()

    asyncio.run(scenario())


def test_admin_save_that_cannot_write_returns_json_error_and_applies_nothing() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            blocker = os.path.join(d, "not-a-dir")
            open(blocker, "w", encoding="utf-8").close()  # config's parent is a FILE -> OSError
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
    """The page's Save sends FIELDS (key -> the input it reads).

    Every setting /admin edits is in it, and its input is on the page. Not the ones set only in config.json,
    nor what the server keeps.
    """
    from watchparty import admin
    from watchparty.chat import emotes

    page = admin.render_admin(default_cfg(), emotes.EmoteCache())
    fields = dict(re.findall(r"\n   (\w+):\{page:'\w+',el:'(\w+)'", page))
    assert set(fields) == set(cfgmod.DEFAULTS) - {"emoteRev", "jellyfinId", *cfgmod.FILE_ONLY}
    for key, el in fields.items():
        assert 'id="%s"' % el in page, key


def test_the_page_shows_each_setting_as_it_is_saved() -> None:
    # (a field that showed the default would put it back at the next Save)
    from watchparty import admin
    from watchparty.chat import emotes

    cfg = checked_cfg(
        {
            "partyCopies": False,
            "relayProbe": True,
            "roomGraceMin": 720,
            "jellyfinPublicUrl": "https://jf.example.ts.net",
            "callStun": ["stun:a.example:3478", "stun:b.example:3478"],
            "sevenTv": {"enabled": True, "setIds": ["aaa", "bbb"]},
        }
    )
    page = admin.render_admin(cfg, emotes.EmoteCache())
    tag = lambda el: page.split('id="%s"' % el)[1].split(">", 1)[0]
    box = lambda el: page.split('id="%s"' % el)[1].split("</textarea>")[0]
    assert "checked" not in tag("partyCopies") and "checked" in tag("relayProbe")
    assert 'value="720"' in tag("roomGraceMin") and 'value="https://jf.example.ts.net"' in tag("jellyfinPublicUrl")
    assert "stun:a.example:3478\nstun:b.example:3478" in box("callStun")
    assert "aaa\nbbb" in box("sevenSetIds")  # newline-joined inside the textarea


def test_the_admin_page_sends_json_on_refresh() -> None:
    from watchparty import admin
    from watchparty.chat import emotes

    page = admin.render_admin(default_cfg(), emotes.EmoteCache())
    i = page.index("/refresh-emotes'")
    assert "application/json" in page[i : i + 200]


def test_the_admin_page_links_to_the_homepage_and_the_viewers_guide() -> None:
    """Both beside /admin, so relative links hold under any base path; the guide is a served file."""
    from watchparty import admin, assets
    from watchparty.chat import emotes

    page = admin.render_admin(default_cfg(), emotes.EmoteCache())
    assert '<a class="nav" href="./">' in page and "Home page</a>" in page  # (in the drawer)
    assert '<a class="nav" href="help.html" target="_blank" rel="noopener"' in page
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
        assert app[keys.ADMIN_FAILS]["by"] == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_lock_on_one_address_never_holds_another(monkeypatch: pytest.MonkeyPatch) -> None:
    """Behind a public tunnel a stranger's guesses lock only the stranger (README: Self-hosting)."""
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
        assert st == 429 and h["Retry-After"] == "1"  # the stranger is locked (the later tries bounced)
        assert (await get("pw", "198.51.100.7"))[0] == 200  # the owner is not
        # the client's own X-Forwarded-For entries don't pick the address: the proxy's last one does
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


def test_one_address_alone_cannot_trip_the_backstop(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    clock = [1000.0]
    monkeypatch.setattr(admin, "_now", lambda: clock[0])

    async def scenario() -> None:
        app, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        h = dict(_auth("guess"), **{"X-Forwarded-For": "203.0.113.66"})
        # guessing as fast as its own lock lets it, for the whole window
        end = clock[0] + admin.ADMIN_ALL_WINDOW_S
        while clock[0] < end:
            await loop.run_in_executor(None, lambda: http(base + "/admin", headers=h))
            clock[0] += 0.5
        assert app[keys.ADMIN_FAILS]["until"] == 0.0
        assert (await loop.run_in_executor(None, lambda: http(base + "/admin", headers=_auth("pw"))))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_remembered_addresses_stay_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import admin

    monkeypatch.setattr(admin, "ADMIN_ADDRS_MAX", 8)
    by: dict[str, admin.AddressFails] = {"10.0.0.%d" % i: {"n": 1, "last": float(i), "until": 0.0} for i in range(8)}
    admin._forget_addrs(by, now=5.0)  # none stale yet: the oldest half goes
    assert sorted(by) == ["10.0.0.4", "10.0.0.5", "10.0.0.6", "10.0.0.7"]
    admin._forget_addrs(by, now=5.0 + admin.ADMIN_FAIL_FORGET_S + 10)  # all stale
    assert by == {}


def test_admin_pages_never_ask_another_host() -> None:
    """The scripts' addresses stay on this host, whatever the page's own path starts with.

    A link to //other.host/…/admin that a proxy tidied on its way here: the scripts build their addresses
    from location.pathname, which still starts with the two slashes the browser has.
    """
    for js in (admin._ADMIN_CALLS, admin._ADMIN_JS, admin._ADMIN_NET, admin._SIGNIN_JS):
        uses = js.split("location.pathname")[1:]
        assert uses and all(u.startswith(r".replace(/^\/+/,'/')") for u in uses)
