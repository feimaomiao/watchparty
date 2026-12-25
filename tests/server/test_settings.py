"""Settings that used to be environment variables (2026-12-11).

Every one is a key in config.json, edited in /admin. Secrets never come back out; a save keeps what it
leaves out; nothing a save does may lock everyone out of /admin; the server finds its own way to the
Jellyfin the browsers use.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import tempfile
from typing import TYPE_CHECKING, TypedDict

import pytest
from aiohttp import web
from helpers import admin_page, checked_cfg, default_cfg, http, scratch_path, start

from watchparty import admin, identity, keys, settings
from watchparty import config as cfgmod
from watchparty.app import create_app

if TYPE_CHECKING:
    from collections.abc import Mapping

    from watchparty.config import Config
    from watchparty.identity import AskInfo, JellyfinInfo

JF_ID = "0123456789abcdef0123456789abcdef"
OTHER_ID = "f" * 32


class Saved(TypedDict, total=False):
    """What a save answers. text: all of an answer that is no JSON."""

    error: str
    secrets: dict[str, bool]
    text: str


def _basic(pw: str) -> dict[str, str]:
    return {"Authorization": "Basic " + base64.b64encode(("admin:" + pw).encode()).decode()}


async def _app(
    cfg: Config | None = None,
    path: str | None = None,
    jellyfin_info: AskInfo | None = None,
    pw: str = "pw",
) -> tuple[web.Application, web.AppRunner, str]:
    app = create_app(cfg or default_cfg(), path or scratch_path(), pw, jellyfin_info=jellyfin_info)
    runner = web.AppRunner(app)
    return app, runner, await start(runner)


def _post(base: str, body: Mapping[str, object], pw: str = "pw") -> tuple[int, Saved]:
    st, _, out = http(
        base + "/admin",
        data=json.dumps(body).encode(),
        method="POST",
        headers={"Content-Type": "application/json", **_basic(pw)},
    )
    return st, json.loads(out) if out.startswith("{") else {"text": out}


async def _login(name: str, word: str) -> bool | None:
    """A Jellyfin sign-in nobody uses here."""
    return None


# ---- config ----


def _refusal(settings: Mapping[str, object]) -> str:
    """Why these settings are refused."""
    cfg, err = cfgmod.validate_config(settings)
    assert cfg is None and err is not None, settings
    return err


def test_the_new_settings_are_checked() -> None:
    bad = [
        {"jellyfinServerUrl": "host.docker.internal:8096"},
        {"jellyfinId": "not-an-id"},
        {"jellyfinAuth": "no"},
        {"ntfyUrl": "ftp://x"},
        {"ntfyTopic": "a topic"},
        {"ntfyToken": "two words"},
        {"klipyKey": "MADEUPkey000\n"},
        {"klipyKey": "https://api.klipy.com/api/v1/MADEUPkey000/gifs/search"},
        {"klipyKey": ".."},
        {"klipyKey": "a" * 129},
        {"klipyKey": None},
        {"turnUrls": ["http://x"]},
        {"turnTtlS": 60},
        {"copyCacheGb": -1},
        {"copyCacheDays": True},
        {"clientIpHeader": "X Forwarded"},
        {"emotePollMin": 0},
        {"ffmpeg": "ff\nmpeg"},
    ]
    for b in bad:
        assert list(b)[0] in _refusal(b), b
    cfg, err = cfgmod.validate_config(
        {
            "jellyfinId": "01234567-89AB-CDEF-0123-456789ABCDEF",
            "turnUrls": "turn:a:3478, stun:b:3478",
            "copyCacheGb": 2.5,
            "klipyKey": "MADE-up_" + "k" * 120,
        }
    )
    assert err is None and cfg is not None and cfg["jellyfinId"] == JF_ID
    assert cfg["turnUrls"] == ["turn:a:3478", "stun:b:3478"] and cfg["copyCacheGb"] == 2.5


def test_secrets_never_reach_the_public_config() -> None:
    cfg = checked_cfg({"ntfyToken": "tk_s3cret", "turnKeyToken": "cf_s3cret", "turnSecret": "coturn_s3cret"})
    pub = json.dumps(cfgmod.public_subset(cfg))
    assert "s3cret" not in pub


def test_a_save_overlays_what_it_sends() -> None:
    cur = checked_cfg({"ntfyToken": "keep", "instanceName": "A"})
    out = cfgmod.overlay(cur, {"instanceName": "B", "unknown": 1})
    assert out["instanceName"] == "B" and out["ntfyToken"] == "keep" and "unknown" not in out
    assert cur["instanceName"] == "A"  # (a copy)


# ---- the command line ----


def test_the_command_line_says_where_the_state_is_and_where_to_listen() -> None:
    keep = (settings.CONFIG_PATH, settings.HOST, settings.PORT)
    try:
        settings.parse_args(["--config", "/data/x/config.json", "--host", "0.0.0.0", "--port", "9000"])
        assert (settings.HOST, settings.PORT) == ("0.0.0.0", 9000)
        beside = os.path.abspath("/data/x")  # (on Windows with its drive and backslashes)
        assert settings.PROFILES_PATH == os.path.join(beside, "profiles.json")
        assert settings.PICTURES_DIR == os.path.join(beside, "pictures")
        assert settings.PROFILE_GIFS_DIR == os.path.join(beside, "profile-gifs")
        assert settings.HISTORY_PATH == os.path.join(beside, "history.json")
        assert settings.LOG_PATH == os.path.join(beside, "watchparty.log")
    finally:
        settings.parse_args(["--config", keep[0], "--host", keep[1], "--port", str(keep[2])])


def test_no_module_reads_the_environment() -> None:
    root = os.path.join(os.path.dirname(__file__), "..", "..", "watchparty")
    for dirpath, _, files in os.walk(root):
        for f in files:
            if f.endswith(".py"):
                text = open(os.path.join(dirpath, f), encoding="utf-8").read()
                for word in ("os.environ", "getenv("):
                    # (settings.py only names the old variables still set, in the log at start)
                    if word in text and f != "settings.py":
                        raise AssertionError("%s reads the environment (%s)" % (f, word))
    assert "os.environ" not in open(os.path.join(root, "settings.py"), encoding="utf-8").read().replace(
        "os.environ.get(k)]", ""
    ), "settings.py reads the environment beyond naming the old variables"


# ---- /admin: secrets, saves, the lockout guards ----


def test_admin_never_shows_a_secret_and_a_save_keeps_the_ones_it_leaves_out() -> None:
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "config.json")
            app, runner, base = await _app(path=path)
            loop = asyncio.get_running_loop()
            post = lambda body: loop.run_in_executor(None, lambda: _post(base, body))
            st, out = await post({"ntfyUrl": "http://ntfy.example", "ntfyToken": "tk_s3cret", "turnSecret": "c_s3cret"})
            assert st == 200 and out["secrets"] == {
                "adminPassword": False,
                "ntfyToken": True,
                "turnKeyToken": False,
                "turnSecret": True,
                "klipyKey": False,
            }
            page = (await loop.run_in_executor(None, lambda: http(base + "/admin", headers=_basic("pw"))))[2]
            assert "s3cret" not in page and admin_page(page)["kept"] == out["secrets"]
            assert "s3cret" not in (await loop.run_in_executor(None, lambda: http(base + "/config.json")))[2]
            # a later save without them keeps them; "" clears one
            assert (await post({"instanceName": "Friday"}))[0] == 200
            assert app[keys.CONFIG]["ntfyToken"] == "tk_s3cret" and app[keys.CONFIG]["turnSecret"] == "c_s3cret"
            assert (await post({"turnSecret": ""}))[0] == 200
            assert app[keys.CONFIG]["turnSecret"] == "" and app[keys.CONFIG]["ntfyToken"] == "tk_s3cret"
            assert json.load(open(path, encoding="utf-8"))["ntfyToken"] == "tk_s3cret"
            # a kept secret goes only where it went: a new address needs it typed again (or cleared)
            st, out = await post({"ntfyUrl": "http://elsewhere.example"})
            assert st == 400 and out["error"].startswith("ntfyToken")
            assert app[keys.CONFIG]["ntfyUrl"] == "http://ntfy.example"
            assert (await post({"ntfyUrl": "http://elsewhere.example", "ntfyToken": "tk_new"}))[0] == 200
            assert (await post({"ntfyUrl": "", "ntfyToken": ""}))[0] == 200
            assert (await post({"turnUrls": ["turn:a.example:3478"], "turnSecret": "c2"}))[0] == 200
            st, out = await post({"turnUrls": ["turn:b.example:3478"]})
            assert st == 400 and out["error"].startswith("turnSecret")
            assert app[keys.CONFIG]["turnUrls"] == ["turn:a.example:3478"]
            await runner.cleanup()

    asyncio.run(scenario())


def test_sign_in_is_turned_off_only_in_the_file_and_the_password_is_kept_hashed() -> None:
    async def scenario() -> None:
        app, runner, base = await _app()
        loop = asyncio.get_running_loop()
        post = lambda body, pw="pw": loop.run_in_executor(None, lambda: _post(base, body, pw))
        page = lambda: loop.run_in_executor(None, lambda: admin_page(http(base + "/admin", headers=_basic("pw"))[2]))
        # off trusts every name: never from the page every Jellyfin administrator opens
        for body in ({"jellyfinAuth": False}, {"jellyfinAuth": False, "adminPassword": "new pass word"}):
            st, out = await post(body)
            assert st == 400 and out["error"].startswith("jellyfinAuth") and "config.json" in out["error"]
            assert app[keys.CONFIG]["jellyfinAuth"] is True
        assert (await page())["settings"][
            "jellyfinAuth"
        ] is True  # (its checkbox is off then: jellyfinAuth in pages.tsx)
        await runner.cleanup()
        # set off in the file: the page changes the password (kept hashed), never to none
        app, runner, base = await _app(
            cfg=default_cfg() | {"jellyfinAuth": False, "adminPassword": admin.hash_password("pw")}
        )
        assert (await page())["settings"]["jellyfinAuth"] is False  # (it can be turned back on)
        st, out = await post({"adminPassword": ""})
        assert st == 400 and out["error"].startswith("adminPassword")
        assert (await post({"adminPassword": "new pass word"}))[0] == 200
        stored = app[keys.CONFIG]["adminPassword"]
        assert stored.startswith("scrypt$") and "new pass word" not in stored
        assert admin.password_ok(stored, "new pass word") and not admin.password_ok(stored, "pw")
        # live: the new password is the way in now, the old one isn't
        assert (await post({"instanceName": "X"}))[0] == 401
        assert (await post({"instanceName": "X"}, "new pass word"))[0] == 200
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_hand_typed_password_counts_as_typed() -> None:
    assert admin.password_ok("plain", "plain") and not admin.password_ok("plain", "other")
    assert not admin.password_ok("", "") and not admin.password_ok("scrypt$bad", "x")


def test_a_save_turning_sign_in_on_or_moving_jellyfin_must_find_it() -> None:
    async def scenario() -> None:
        seen = {}

        async def info(url: str) -> JellyfinInfo | None:
            seen.setdefault(url, 0)
            seen[url] += 1
            return {"id": JF_ID, "name": "home", "version": "10.11"} if url == "http://127.0.0.1:8096" else None

        app, runner, base = await _app(jellyfin_info=info)
        loop = asyncio.get_running_loop()
        post = lambda body: loop.run_in_executor(None, lambda: _post(base, body))
        # the browsers' address can't be reached from here, but the same Jellyfin is on this machine
        st, _ = await post({"jellyfinPublicUrl": "https://jf.example.ts.net", "jellyfinId": JF_ID})
        assert st == 200 and app[keys.CONFIG]["jellyfinId"] == JF_ID
        # a server address that doesn't answer is refused: with it nobody could sign in
        st, out = await post({"jellyfinServerUrl": "http://10.9.9.9:8096"})
        assert (
            st == 400 and out["error"].startswith("jellyfinServerUrl") and app[keys.CONFIG]["jellyfinServerUrl"] == ""
        )
        # another Jellyfin than the browsers' is no Jellyfin
        st, out = await post({"jellyfinId": OTHER_ID})
        assert st == 400 and "another Jellyfin" in out["error"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_save_changes_the_relay_and_the_copy_cache_at_once() -> None:
    async def scenario() -> None:
        app, runner, base = await _app()
        loop = asyncio.get_running_loop()
        post = lambda body: loop.run_in_executor(None, lambda: _post(base, body))
        assert app[keys.HUB].turn is None
        assert (await post({"turnUrls": ["turn:t.example:3478"], "turnSecret": "s3cret"}))[0] == 200
        turn = app[keys.HUB].turn
        assert turn is not None and turn.kind == "secret"
        page = (await loop.run_in_executor(None, lambda: http(base + "/admin", headers=_basic("pw"))))[2]
        assert "your TURN server (turn:t.example:3478)" in page and "s3cret" not in page
        assert (await post({"emotePollMin": 5}))[0] == 200
        from watchparty.chat.emotepoll import _next_poll_delay

        assert _next_poll_delay(app) == 300
        await runner.cleanup()

    asyncio.run(scenario())


# ---- where the server reaches Jellyfin ----


def _fake(answers: Mapping[str, str]) -> AskInfo:
    async def info(url: str) -> JellyfinInfo | None:
        a = answers.get(url)
        return None if a is None else {"id": a, "name": "jf", "version": "10.11"}

    return info


def test_finding_jellyfin() -> None:
    async def scenario() -> None:
        pub = "https://jf.example.ts.net"
        cfg = default_cfg() | {"jellyfinPublicUrl": pub, "jellyfinId": JF_ID}
        # the browsers' address answers here too: that one
        got = await identity.find_jellyfin(cfg, _fake({pub: JF_ID, "http://127.0.0.1:8096": JF_ID}))
        assert (got["url"], got["how"]) == (pub, "same")
        # it doesn't (a tailnet name in Docker): the same Jellyfin where it usually is
        got = await identity.find_jellyfin(cfg, _fake({"http://host.docker.internal:8096": JF_ID}))
        assert (got["url"], got["how"]) == ("http://host.docker.internal:8096", "found")
        # another Jellyfin there is not it
        got = await identity.find_jellyfin(cfg, _fake({"http://host.docker.internal:8096": OTHER_ID}))
        assert got["url"] is None and "another Jellyfin" in got["error"]
        # nothing set at all (a first start): the usual places, any Jellyfin
        got = await identity.find_jellyfin(default_cfg(), _fake({"http://127.0.0.1:8096": OTHER_ID}))
        assert got["url"] == "http://127.0.0.1:8096"
        # an address set for the server is the only one tried
        own = cfg | {"jellyfinServerUrl": "http://10.0.0.5:8096"}
        assert identity.jellyfin_candidates(own) == ["http://10.0.0.5:8096"]
        got = await identity.find_jellyfin(own, _fake({"http://10.0.0.5:8096": JF_ID, pub: JF_ID}))
        assert (got["url"], got["how"]) == ("http://10.0.0.5:8096", "set")

    asyncio.run(scenario())


def test_admin_says_when_jellyfin_is_too_old(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(identity, "JELLYFIN_URL", identity.JELLYFIN_URL)  # (look() moves it)

    async def note(version: str) -> str:
        async def info(url: str) -> identity.JellyfinInfo | None:
            return {"id": JF_ID, "name": "Home", "version": version}

        cfg = default_cfg() | {"jellyfinPublicUrl": "https://jf.example.ts.net"}
        finder = identity.JellyfinFinder(cfg, info)
        await finder.look()
        return admin.jellyfin_status(create_app(cfg, scratch_path(), "pw", jellyfin_finder=finder, admin_login=_login))

    old = {v: "too old" in asyncio.run(note(v)) for v in ("10.7.7", "10.8.13", "10.9.11", "10.10.0", "12.4.0", "")}
    assert old == {"10.7.7": True, "10.8.13": True, "10.9.11": True, "10.10.0": False, "12.4.0": False, "": False}


def test_the_finder_follows_jellyfin_and_admin_says_where() -> None:
    async def scenario() -> None:
        keep = identity.JELLYFIN_URL
        try:
            answers = {"http://127.0.0.1:8096": JF_ID}
            cfg = default_cfg() | {"jellyfinPublicUrl": "https://jf.example.ts.net"}
            finder = identity.JellyfinFinder(cfg, _fake(answers))
            await finder.look()
            assert identity.JELLYFIN_URL == "http://127.0.0.1:8096" and finder.state["how"] == "found"
            app = create_app(cfg, scratch_path(), "pw", jellyfin_finder=finder, admin_login=_login)
            note = admin.jellyfin_status(app)
            assert "on this machine, at http://127.0.0.1:8096: found by itself" in note
            answers.clear()
            await finder.look()
            assert finder.state["url"] is None and "can't find Jellyfin" in admin.jellyfin_status(app)
        finally:
            identity.JELLYFIN_URL = keep

    asyncio.run(scenario())


# ---- review fixes (2026-12-11) ----


def test_a_bad_setting_in_config_json_is_at_its_default_and_the_rest_is_kept() -> None:
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "config.json")
        hashed = admin.hash_password("kept")
        json.dump(
            {"instanceName": "Friday", "turnTtlS": 5, "jellyfinAuth": False, "adminPassword": hashed},
            open(path, "w", encoding="utf-8"),
        )
        cfg = cfgmod.load_config(path)
        assert (cfg["instanceName"], cfg["jellyfinAuth"], cfg["adminPassword"]) == ("Friday", False, hashed)
        assert cfg["turnTtlS"] == 86400
        open(path, "w", encoding="utf-8").write("{not json")
        assert cfgmod.load_config(path) == cfgmod.DEFAULTS


def test_a_turn_key_id_is_only_an_id() -> None:
    assert cfgmod.validate_config({"turnKeyId": "ab12-CD_34"})[1] is None
    for bad in ("abc/../keys", "a?b", "a#b", "a b"):
        assert _refusal({"turnKeyId": bad}).startswith("turnKeyId")


def test_a_password_that_is_no_text_and_ffmpeg_are_refused() -> None:
    async def scenario() -> None:
        app, runner, base = await _app()
        loop = asyncio.get_running_loop()
        raw = lambda body: loop.run_in_executor(
            None,
            lambda: http(
                base + "/admin",
                data=body.encode(),
                method="POST",
                headers={"Content-Type": "application/json", **_basic("pw")},
            ),
        )
        assert (await raw('{"jellyfinAuth": false, "adminPassword": "\\ud800"}'))[0] == 400
        assert app[keys.CONFIG]["jellyfinAuth"] is True
        # ffmpeg: a program this server runs, so never from the page (the same value sent back is fine)
        st, _, out = await raw('{"ffmpeg": "/tmp/anything"}')
        assert st == 400 and "config.json" in out and app[keys.CONFIG]["ffmpeg"] == "ffmpeg"
        assert (await raw('{"ffmpeg": "ffmpeg", "instanceName": "Friday"}'))[0] == 200
        page = (await loop.run_in_executor(None, lambda: http(base + "/admin", headers=_basic("pw"))))[2]
        assert admin_page(page)["settings"]["ffmpeg"] == "ffmpeg"
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_new_password_ends_the_other_sessions_and_a_new_way_in_ends_them_all() -> None:
    async def scenario() -> None:
        cfg = default_cfg() | {"jellyfinAuth": False, "adminPassword": admin.hash_password("pw")}
        app, runner, base = await _app(cfg=cfg)
        mine, theirs = admin._session_open(app, "password"), admin._session_open(app, "password")
        loop = asyncio.get_running_loop()
        post = lambda body, sid: loop.run_in_executor(
            None,
            lambda: http(
                base + "/admin",
                data=json.dumps(body).encode(),
                method="POST",
                headers={"Content-Type": "application/json", "Cookie": admin.ADMIN_COOKIE + "=" + sid},
            ),
        )
        assert (await post({"instanceName": "Friday"}, theirs))[0] == 200  # (nothing about the way in)
        assert admin._session_live(app, mine) and admin._session_live(app, theirs)
        assert (await post({"adminPassword": "a new one"}, mine))[0] == 200
        assert admin._session_live(app, mine) and not admin._session_live(app, theirs)
        assert (await post({"jellyfinAuth": True}, mine))[0] == 200
        assert not admin._session_live(app, mine) and app[keys.ADMIN_SESSIONS] == {}
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_finder_wins_back_the_address_set_and_forgets_what_the_old_one_said(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        keep = identity.JELLYFIN_URL
        moved = []
        try:
            pub = "https://jf.example.ts.net"
            answers = {"http://127.0.0.1:8096": JF_ID}
            cfg = default_cfg() | {"jellyfinPublicUrl": pub, "jellyfinId": JF_ID}
            finder = identity.JellyfinFinder(cfg, _fake(answers), on_move=lambda: moved.append(1))
            await finder.look()
            assert finder.state["how"] == "found" and moved == [1]
            monkeypatch.setattr(identity, "JELLYFIN_CHECK_S", 0.01)
            answers[pub] = JF_ID  # (the address set answers again: it wins over the usual place)
            task = asyncio.ensure_future(finder.run())
            await asyncio.sleep(0.1)
            task.cancel()
            assert (identity.JELLYFIN_URL, finder.state["how"]) == (pub, "same") and moved == [1, 1]
            # an app wires it to forget the old Jellyfin's verdicts
            app = create_app(cfg, scratch_path(), "pw", jellyfin_finder=finder, admin_login=_login)
            app[keys.ADMIN_CACHE]["k"] = 1
            app[keys.HUB].ident._cache["k"] = ("someone", 0)
            finder.on_move()
            assert app[keys.ADMIN_CACHE] == {} and app[keys.HUB].ident._cache == {}
        finally:
            identity.JELLYFIN_URL = keep

    asyncio.run(scenario())
