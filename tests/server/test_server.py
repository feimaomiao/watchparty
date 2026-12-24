from __future__ import annotations

import asyncio
import json
import logging
import os
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING

import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import (
    chat_ws,
    checked_cfg,
    default_cfg,
    emote_entry,
    scratch_path,
    serve,
    stub_fetcher,
    until_mark,
)
from helpers import (
    http as _http,
)
from helpers import (
    join as _join,
)
from helpers import (
    recv_type as _recv_type,
)

from watchparty import assets, identity, keys, settings
from watchparty.app import create_app
from watchparty.chat import hub
from watchparty.chat.emotepoll import refresh_emotes
from watchparty.messages import (
    EmotesOut,
    ErrorOut,
    JoinedOut,
    MsgOut,
    PresentOut,
    ProfileOut,
    ReactOut,
    StickerOut,
    TypingOut,
)
from watchparty.wire import _normalize_color, toggle_reaction

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

    from watchparty.config import Config
    from watchparty.jsonfile import Json
    from watchparty.profiles import ProfileStore


async def _start_app(app: web.Application) -> tuple[web.AppRunner, str, str]:
    runner, base = await serve(app)
    return runner, base, chat_ws(base)


async def _start(cfg: Config | None = None, profiles: ProfileStore | None = None) -> tuple[web.AppRunner, str]:
    """Full app (create_app), no emote polling; `profiles` swaps in a caller-built store."""
    app = create_app(cfg if cfg is not None else default_cfg(), scratch_path(), "")
    if profiles is not None:
        app[keys.PROFILES] = app[keys.HUB].profiles = profiles
    runner, _, ws_url = await _start_app(app)
    return runner, ws_url


def test_broadcast_within_room() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group1", "Alice")
            await _join(b, "room:group1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            got = await _recv_type(b, MsgOut)
            assert got["user"] == "Alice" and got["text"] == "hi" and isinstance(got["ts"], int)
        await runner.cleanup()

    asyncio.run(scenario())


def test_rooms_are_isolated() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as c:
            await _join(a, "room:group1", "Alice")
            await _join(c, "room:group2", "Carol")
            await a.send(json.dumps({"type": "msg", "text": "secret"}))
            await _recv_type(a, MsgOut)  # (sent to the whole room by now)
            assert "secret" not in json.dumps(await until_mark(c))
        await runner.cleanup()

    asyncio.run(scenario())


def test_history_replayed_to_late_joiner() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "one"}))
            await a.send(json.dumps({"type": "msg", "text": "two"}))
            await _recv_type(a, MsgOut)
            await _recv_type(a, MsgOut)
            async with websockets.connect(url) as b:
                joined = await _join(b, "room:group1", "Bob")
                texts = [m["text"] for m in joined["history"]]
                assert texts[-2:] == ["one", "two"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_presence_updates_on_join_and_leave() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group1", "Alice")
            b = await websockets.connect(url)
            await _join(b, "room:group1", "Bob")
            p = await _recv_type(a, PresentOut)
            assert set(p["users"]) == {"Alice", "Bob"}
            await b.close()
            p2 = await _recv_type(a, PresentOut)
            assert p2["users"] == ["Alice"]
        await runner.cleanup()

    asyncio.run(scenario())


REACTIONS = default_cfg()["reactionSet"]


def test_toggle_reaction_add_remove_cleanup() -> None:
    r = {}
    toggle_reaction(r, "👍", "Alice")
    assert r == {"👍": {"Alice"}}
    toggle_reaction(r, "👍", "Bob")
    assert r["👍"] == {"Alice", "Bob"}
    toggle_reaction(r, "👍", "Alice")
    assert r["👍"] == {"Bob"}
    toggle_reaction(r, "👍", "Bob")
    assert "👍" not in r  # empty set is cleaned up


async def _msg_id(ws: ClientConnection) -> tuple[str, MsgOut]:
    m = await _recv_type(ws, MsgOut)
    return m["id"], m


def test_reaction_broadcasts_and_toggles() -> None:
    # (a late joiner gets the reactions with the history: test_history.test_history_survives_a_restart)
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            assert (await _join(a, "room:group1", "Alice"))["reactionSet"] == REACTIONS
            await _join(b, "room:group1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            mid, m = await _msg_id(a)
            assert mid and m["reactions"] == {}
            await _recv_type(b, MsgOut)
            await b.send(json.dumps({"type": "react", "id": mid, "emoji": "👍"}))
            r = await _recv_type(a, ReactOut)
            assert r["id"] == mid and r["emoji"] == "👍" and r["users"] == ["Bob"]
            await b.send(json.dumps({"type": "react", "id": mid, "emoji": "👍"}))
            r2 = await _recv_type(a, ReactOut)
            assert r2["users"] == []  # toggled off
        await runner.cleanup()

    asyncio.run(scenario())


def test_unknown_emoji_ignored() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            mid, _ = await _msg_id(a)
            await a.send(json.dumps({"type": "react", "id": mid, "emoji": "💩"}))
            assert not [m for m in await until_mark(a) if m["type"] == "react"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_config_json_public_subset() -> None:
    async def scenario() -> None:
        cfg = checked_cfg({"instanceName": "Movie Night"})
        runner, wsurl = await _start(cfg)
        import urllib.request

        base = wsurl.replace("ws://", "http://").rsplit("/ws", 1)[0]
        loop = asyncio.get_running_loop()
        resp = await loop.run_in_executor(None, lambda: urllib.request.urlopen(base + "/config.json"))
        body = json.loads(resp.read())
        # same-origin only now (no Jellyfin page fetches it), and never a stale copy
        assert "Access-Control-Allow-Origin" not in resp.headers
        assert resp.headers.get("Cache-Control") == "private, no-cache"
        assert body["instanceName"] == "Movie Night"
        assert "reactionSet" not in body
        assert body["build"] == assets.web_build() and len(body["build"]) == 12
        assert body["jellyfinMin"] == identity.JELLYFIN_MIN  # the sign-in says a Jellyfin is too old
        await runner.cleanup()

    asyncio.run(scenario())


def test_web_build_follows_the_served_bytes(tmp_path: Path) -> None:
    (tmp_path / "a.js").write_text("one")
    b1 = assets.web_build(("a.js", "missing.js"), str(tmp_path))
    assert b1 == assets.web_build(("missing.js", "a.js"), str(tmp_path))  # order doesn't matter
    (tmp_path / "a.js").write_text("two")
    assert assets.web_build(("a.js", "missing.js"), str(tmp_path)) != b1


def test_every_web_file_is_served_as_it_is_on_disk_private_no_cache_same_origin() -> None:
    # The server serves web/ from an allowlist (assets.WEB_ASSETS; test_manifest pins it to web/) and
    # every browser harness loads the files from file://, so only this notices a file the server won't serve.
    from watchparty.room.rooms import PAGE_HEADERS

    async def scenario() -> None:
        runner, wsurl = await _start()
        base = wsurl.replace("ws://", "http://").rsplit("/ws", 1)[0]
        async with aiohttp.ClientSession() as s:
            for name in assets.WEB_ASSETS:
                r = await s.get(base + "/" + name)
                assert r.status == 200, name
                # private too: without it Cloudflare lets browsers keep the file for hours (assets.py)
                assert r.headers.get("Cache-Control") == "private, no-cache", name
                assert "Access-Control-Allow-Origin" not in r.headers, name  # same-origin only
                if name.endswith(".html"):  # a page: no framing by other sites
                    assert all(r.headers.get(k) == v for k, v in PAGE_HEADERS.items()), name
                with open(os.path.join(settings.WEB_DIR, name), "rb") as f:
                    assert await r.read() == f.read(), name
            r = await s.get(base + "/")  # the homepage is the room page
            assert r.status == 200 and "<title>Watch Party</title>" in await r.text()
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_message_carries_its_episode_and_its_name_from_the_server() -> None:
    # Spoof guard: identity is pinned, so a client cannot dress one message up as someone else's
    # user, name or color; the server's profile says both.
    async def scenario() -> None:
        from watchparty import profiles as profmod

        store = profmod.ProfileStore(None).load()
        store.set_nick("Alice", "Ali")
        store.set_color("Alice", "#7fd1c0")
        runner, url = await _start(profiles=store)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group1", "Alice")
            await _join(b, "room:group1", "Bob")
            bad = {"nick": "Admin", "user": "Eve", "color": "#ff0000"}
            await a.send(json.dumps(dict(bad, type="msg", text="hi", item="S01E02")))
            got = await _recv_type(b, MsgOut)
            assert (got["user"], got["nick"], got["color"]) == ("Alice", "Ali", "#7fd1c0")
            assert got["item"] == "S01E02"
            await b.send(json.dumps({"type": "msg", "text": "x"}))  # no profile, no episode
            got = await _recv_type(b, MsgOut)
            assert (got["nick"], got["color"], got["item"]) == ("", "", "")
        await runner.cleanup()

    asyncio.run(scenario())


def test_present_uses_display_names() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group1", "alice")
            await a.send(json.dumps({"type": "nick", "nick": "Ally"}))
            await _recv_type(a, PresentOut)
            async with websockets.connect(url) as b:
                joined = await _join(b, "room:group1", "Bob")  # Bob has no nick
                assert set(joined["present"]) == {"Ally", "Bob"}  # nick shown, username fallback
        await runner.cleanup()

    asyncio.run(scenario())


def test_nick_control_cannot_change_other_users() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group1", "alice")
            await _join(b, "room:group1", "Bob")
            await _recv_type(a, PresentOut)
            # a tries to forge identity in the nick frame; it only renames itself
            await a.send(json.dumps({"type": "nick", "nick": "Ally", "user": "Bob"}))
            p = await _recv_type(b, PresentOut)
            assert set(p["users"]) == {"Ally", "Bob"}  # Bob unchanged, alice -> Ally
        await runner.cleanup()

    asyncio.run(scenario())


def test_normalize_color() -> None:
    assert _normalize_color("#ff4d4d") == "#ff4d4d"  # bright -> unchanged
    assert _normalize_color("#222222") == "#737373"  # dark gray -> lifted to floor
    assert _normalize_color("#000000") == "#737373"  # black -> lifted to floor
    assert _normalize_color("red") == ""  # names are client-side only
    assert _normalize_color("#abc") == ""  # only #rrggbb accepted
    assert _normalize_color("") == ""
    assert _normalize_color(None) == ""


def test_a_color_frame_is_lifted_to_the_floor_stored_echoed_and_on_the_next_message() -> None:
    # #222222 is below the legibility floor: the client must learn the lightened value, not the one it typed
    async def scenario() -> None:
        from watchparty import profiles as profmod

        store = profmod.ProfileStore(None).load()
        runner, url = await _start(profiles=store)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group1", "Alice")
            await _join(b, "room:group1", "Bob")
            await a.send(json.dumps({"type": "color", "color": "#222222"}))
            assert (await _recv_type(a, ProfileOut))["color"] == "#737373"
            assert store.get("Alice")["color"] == "#737373"
            await a.send(json.dumps({"type": "msg", "text": "y"}))
            assert (await _recv_type(b, MsgOut))["color"] == "#737373"
        await runner.cleanup()

    asyncio.run(scenario())


def test_color_absent_or_invalid_is_blank() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "room:group1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "x"}))  # never set
            assert (await _recv_type(a, MsgOut))["color"] == ""
            await a.send(json.dumps({"type": "color", "color": "potato"}))  # invalid -> cleared
            await _recv_type(a, ProfileOut)
            await a.send(json.dumps({"type": "msg", "text": "y"}))
            assert (await _recv_type(a, MsgOut))["color"] == ""
            # and a per-message color is now ignored outright
            await a.send(json.dumps({"type": "msg", "text": "z", "color": "#ff4d4d"}))
            assert (await _recv_type(a, MsgOut))["color"] == ""
        await runner.cleanup()

    asyncio.run(scenario())


def test_typing_names_the_sender_and_clears_on_stop_and_on_disconnect() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as b:
            await _join(b, "room:group1", "Bob")
            a = await websockets.connect(url)
            await _join(a, "room:group1", "Alice")
            await _recv_type(b, PresentOut)  # Alice joined
            # the name is the server's: a forged user/name in the frame is ignored
            await a.send(json.dumps({"type": "typing", "state": True, "user": "Eve", "name": "Eve"}))
            assert (await _recv_type(b, TypingOut))["users"] == [{"user": "Alice", "name": "Alice"}]
            await a.send(json.dumps({"type": "typing", "state": False}))
            assert (await _recv_type(b, TypingOut))["users"] == []
            await a.send(json.dumps({"type": "typing", "state": True}))
            assert (await _recv_type(b, TypingOut))["users"] == [{"user": "Alice", "name": "Alice"}]
            await a.close()
            # disconnect re-broadcasts presence AND clears typing
            assert (await _recv_type(b, TypingOut))["users"] == []
        await runner.cleanup()

    asyncio.run(scenario())


def test_typing_goes_out_only_on_a_change_and_a_newcomer_learns_who_is_typing() -> None:
    async def scenario() -> None:
        runner, url = await _start()
        async with websockets.connect(url) as b, websockets.connect(url) as a:
            await _join(b, "room:group1", "Bob")
            await _join(a, "room:group1", "Alice")
            await _recv_type(b, PresentOut)  # Alice joined
            await a.send(json.dumps({"type": "typing", "state": True}))
            assert (await _recv_type(b, TypingOut))["users"] == [{"user": "Alice", "name": "Alice"}]
            # the same state again, and a stop from someone who wasn't typing: nothing to tell
            await a.send(json.dumps({"type": "typing", "state": True}))
            await b.send(json.dumps({"type": "typing", "state": False}))
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            while True:
                m = json.loads(await asyncio.wait_for(b.recv(), timeout=2))
                assert m["type"] != "typing", m
                if m["type"] == "msg":
                    break
            # someone joining now hears who is typing straight after `joined`
            async with websockets.connect(url) as c:
                await c.send(json.dumps({"type": "hello", "groupId": "room:group1", "user": "Cara"}))
                frames = []
                while not frames or frames[-1]["type"] != "typing":
                    frames.append(json.loads(await asyncio.wait_for(c.recv(), timeout=2)))
                assert frames[0]["type"] == "joined"
                assert frames[-1]["users"] == [{"user": "Alice", "name": "Alice"}]
                # Bob leaving wasn't typing: Cara hears presence, but no typing frame
                await b.close()
                await _recv_type(c, PresentOut)
                await a.send(json.dumps({"type": "msg", "text": "still here"}))
                while True:
                    m = json.loads(await asyncio.wait_for(c.recv(), timeout=2))
                    assert m["type"] != "typing", m
                    if m["type"] == "msg":
                        break
        await runner.cleanup()

    asyncio.run(scenario())


def test_emotes_json_serves_map_and_rev() -> None:
    async def scenario() -> None:
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "", emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
        runner, http, _ = await _start_app(app)
        await refresh_emotes(app)
        loop = asyncio.get_running_loop()
        # urlopen() blocks; run off-loop so this same-thread aiohttp server can service it
        status, headers, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
        payload = json.loads(body)
        assert status == 200
        assert payload["rev"] == 1
        assert payload["emotes"]["KEKW"]["url"].endswith("/k/1x.webp")
        assert "Access-Control-Allow-Origin" not in headers
        assert headers["ETag"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_emote_change_broadcasts_frame_to_connected_clients() -> None:
    async def scenario() -> None:
        cfg = default_cfg()
        fetched = {"global": [emote_entry("KEKW", "k")]}

        async def fetch(set_id: str) -> list[Json]:
            return fetched.get(set_id, [])

        app = create_app(cfg, scratch_path(), "", emote_fetcher=fetch)
        runner, _, ws_url = await _start_app(app)
        await refresh_emotes(app)
        async with websockets.connect(ws_url) as a:
            await _join(a, "room:group1", "Alice")
            fetched["global"] = [emote_entry("KEKW", "k"), emote_entry("PogU", "p")]
            assert await refresh_emotes(app) is True
            frame = await _recv_type(a, EmotesOut)
            assert frame["rev"] == 2
        await runner.cleanup()

    asyncio.run(scenario())


def test_unchanged_refresh_broadcasts_nothing() -> None:
    async def scenario() -> None:
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "", emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
        runner, _, ws_url = await _start_app(app)
        await refresh_emotes(app)
        async with websockets.connect(ws_url) as a:
            await _join(a, "room:group1", "Alice")
            assert await refresh_emotes(app) is False
            assert not [m for m in await until_mark(a) if m["type"] == "emotes"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_joined_rev_matches_emotes_json_rev_within_same_app() -> None:
    # joined.emoteRev and /emotes.json's rev must agree WITHIN one app: the hinge of the
    # live-update path.
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            cfg = default_cfg()
            app = create_app(
                cfg,
                os.path.join(d, "config.json"),
                "",
                emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}),
            )
            runner, http, ws_url = await _start_app(app)
            await refresh_emotes(app)
            loop = asyncio.get_running_loop()
            _, _, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
            emotes_rev = json.loads(body)["rev"]
            async with websockets.connect(ws_url) as a:
                joined = await _join(a, "room:group1", "Alice")
            assert joined["emoteRev"] == emotes_rev == 1
            await runner.cleanup()

    asyncio.run(scenario())


def test_emotes_json_cold_cache_returns_seeded_rev_and_empty_map() -> None:
    # Before any refresh has run, /emotes.json must reflect the config-seeded rev (see
    # create_app: EmoteCache(rev=cfg.get("emoteRev", 0))), not a bare 0 -- a client that
    # already has an older-but-nonzero rev needs the real seeded value to compare against.
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            cfg = checked_cfg({"emoteRev": 7})
            app = create_app(
                cfg,
                os.path.join(d, "config.json"),
                "",
                emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}),
            )
            runner, http, ws_url = await _start_app(app)
            loop = asyncio.get_running_loop()
            status, _, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
            payload = json.loads(body)
            assert status == 200 and payload["rev"] == 7 and payload["emotes"] == {}
            async with websockets.connect(ws_url) as a:
                joined = await _join(a, "room:group1", "Alice")
                assert joined["emoteRev"] == 7
            await runner.cleanup()

    asyncio.run(scenario())


def test_invalid_disk_config_not_overwritten_by_refresh() -> None:
    # make_app leaves a rejected config.json on disk ON PURPOSE so the operator can repair
    # it (see the "config.json rejected" log in make_app). The poll loop's first refresh
    # always looks like a change ({} -> populated), so refresh_emotes must not silently
    # overwrite that file with defaults -- while still advancing the in-memory rev and
    # serving/broadcasting the new map normally.
    async def scenario() -> None:
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            invalid_raw = '{"historySize": 9999}'  # what make_app would have rejected
            with open(p, "w", encoding="utf-8") as f:
                f.write(invalid_raw)
            cfg = default_cfg()  # server is running with in-memory defaults
            app = create_app(
                cfg, p, "", emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}), config_on_disk_ok=False
            )
            runner, http, _ = await _start_app(app)
            changed = await refresh_emotes(app)
            assert changed is True
            assert app[keys.CONFIG]["emoteRev"] == app[keys.EMOTES].rev == 1  # in-memory rev advances
            with open(p, encoding="utf-8") as f:
                assert f.read() == invalid_raw  # NOT overwritten
            loop = asyncio.get_running_loop()
            status, _, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
            payload = json.loads(body)
            assert status == 200 and payload["rev"] == 1 and "KEKW" in payload["emotes"]  # still served
            await runner.cleanup()

    asyncio.run(scenario())


def test_make_app_flags_invalid_disk_config_as_not_ok() -> None:
    # Wiring check: make_app must actually set config_on_disk_ok=False when it rejects the
    # on-disk file, or the guard exercised above is dead code in production. Building the
    # app (without starting a runner) never runs cleanup_ctx, so this can't open a real
    # aiohttp.ClientSession or start the poll loop against the network.
    from watchparty import app as wp

    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "config.json")
        with open(p, "w", encoding="utf-8") as f:
            f.write('{"historySize": 9999}')  # fails validate_config
        orig_path = settings.CONFIG_PATH
        settings.CONFIG_PATH = p
        try:
            app = wp.make_app()
            assert app[keys.CONFIG_STATE]["on_disk_ok"] is False
        finally:
            settings.CONFIG_PATH = orig_path


def test_the_emote_poll_backs_off_after_failures_and_waits_long_when_clean_or_off() -> None:
    # A PERMANENTLY bad set id (a typo pasted into /admin, or a set deleted upstream) keeps
    # last_error set forever. Without backoff that pinned the loop at EMOTE_RETRY_SEC
    # indefinitely -- ~1440 requests/day to 7tv.io instead of 72 -- while emotes still
    # worked, so nothing looked wrong. Repeated failures must decay to the normal cadence.
    from watchparty.chat.emotepoll import EMOTE_POLL_SEC, EMOTE_RETRY_SEC, _next_poll_delay

    down = {"on": True}

    async def flaky(set_id: str) -> list[Json]:
        if down["on"]:
            raise RuntimeError("no such emote set")
        return [emote_entry("KEKW", "k")]

    async def fail(set_id: str) -> list[Json]:
        raise AssertionError("must not fetch while sevenTv.enabled is False")

    async def scenario() -> None:
        app = create_app(default_cfg(), scratch_path(), "", emote_fetcher=flaky)
        assert EMOTE_RETRY_SEC < EMOTE_POLL_SEC
        for times in (1, 2, 4):
            await refresh_emotes(app)
            assert _next_poll_delay(app) == EMOTE_RETRY_SEC * times
        app[keys.EMOTES].fail_streak = 500  # a set broken for a long time
        assert _next_poll_delay(app) == EMOTE_POLL_SEC  # capped, not astronomically large
        down["on"] = False  # not sticky: a clean cycle is back on the long delay
        await refresh_emotes(app)
        assert app[keys.EMOTES].last_error is None and _next_poll_delay(app) == EMOTE_POLL_SEC

        # 7TV turned off: the disabled branch clears last_error but never sets last_ok, so the
        # delay keys on last_error, or turning 7TV off would poll every EMOTE_RETRY_SEC forever
        off = checked_cfg({"sevenTv": {"enabled": False, "setIds": ["global"]}})
        app = create_app(off, scratch_path(), "", emote_fetcher=fail)
        await refresh_emotes(app)
        assert app[keys.EMOTES].last_ok is None and app[keys.EMOTES].last_error is None
        assert _next_poll_delay(app) == EMOTE_POLL_SEC

    asyncio.run(scenario())


def test_a_hello_never_names_or_colors_its_user() -> None:
    # the name and color are the server's (profiles.json), set by nick / color frames and /profile
    async def scenario() -> None:
        from watchparty import profiles as profmod

        store = profmod.ProfileStore(None).load()
        store.set_nick("Alice", "Server")
        runner, url = await _start(profiles=store)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            hello = {"type": "hello", "groupId": "room:group1", "nick": "Browser", "color": "#7fd1c0"}
            await a.send(json.dumps(dict(hello, user="Alice")))
            j = await _recv_type(a, JoinedOut)
            assert (j["nick"], j["color"]) == ("Server", "")
            await b.send(json.dumps(dict(hello, user="Bob")))
            j = await _recv_type(b, JoinedOut)
            assert (j["nick"], j["color"]) == ("", "") and store.get("Bob") == {"nick": "", "color": "", "pic": ""}
        await runner.cleanup()

    asyncio.run(scenario())


def test_profile_frame_reaches_every_tab_of_the_same_user() -> None:
    async def scenario() -> None:
        from watchparty import profiles as profmod

        runner, url = await _start(profiles=profmod.ProfileStore(None).load())
        async with websockets.connect(url) as a, websockets.connect(url) as b, websockets.connect(url) as c:
            await _join(a, "room:group1", "Alice")
            await _join(b, "room:group1", "Alice")  # Alice's second tab
            await _join(c, "room:group1", "Bob")
            await a.send(json.dumps({"type": "nick", "nick": "Ali"}))
            assert (await _recv_type(b, ProfileOut))["nick"] == "Ali"
            assert not [m for m in await until_mark(c, a) if m["type"] == "profile"]  # Bob gets `present`
        await runner.cleanup()

    asyncio.run(scenario())


def test_profiles_survive_a_restart() -> None:
    async def scenario() -> None:
        from watchparty import profiles as profmod

        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "profiles.json")
            runner, url = await _start(profiles=profmod.ProfileStore(path).load())
            async with websockets.connect(url) as a:
                await _join(a, "room:group1", "Alice")
                await a.send(json.dumps({"type": "nick", "nick": "Ali"}))
                await _recv_type(a, ProfileOut)
            await runner.cleanup()

            runner2, url2 = await _start(profiles=profmod.ProfileStore(path).load())
            async with websockets.connect(url2) as a:
                assert (await _join(a, "room:group1", "Alice"))["nick"] == "Ali"
            await runner2.cleanup()

    asyncio.run(scenario())


def test_reply_excerpt_collapses_caps_and_keeps_emoji_whole() -> None:
    from watchparty.wire import REPLY_EXCERPT_MAX, reply_excerpt

    assert reply_excerpt("  hello\n\nworld  ") == "hello world"
    assert reply_excerpt("a\x01b") == "a b"
    long = reply_excerpt("a" * 200)
    assert len(long) == REPLY_EXCERPT_MAX and long.endswith("…")
    emoji = reply_excerpt("😀" * 130)
    assert len(emoji) == REPLY_EXCERPT_MAX and emoji.endswith("…")
    assert reply_excerpt(None) == "" and reply_excerpt(12) == "12"
    # Truncation boundary landing on whitespace: the pre-ellipsis rstrip() can eat a space,
    # so the result comes out SHORTER than REPLY_EXCERPT_MAX once truncated (identical
    # vector in tests/web/test-overlay-logic.js — the two implementations must agree).
    ws_boundary = reply_excerpt("a" * 118 + " " + "b" * 10)
    assert ws_boundary == "a" * 118 + "…"
    assert len(ws_boundary) == 119


def test_reply_denormalizes_the_parent_quote() -> None:
    async def scenario() -> None:
        from watchparty import profiles as profmod

        store = profmod.ProfileStore(None).load()
        store.set_nick("Alice", "Ali")
        store.set_color("Alice", "#7fd1c0")
        runner, url = await _start(profiles=store)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group1", "Alice")
            await _join(b, "room:group1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "the twist is coming"}))
            await _recv_type(a, MsgOut)  # drain Alice's own echo: msg broadcasts include the sender
            parent = await _recv_type(b, MsgOut)
            await b.send(json.dumps({"type": "msg", "text": "called it", "replyTo": parent["id"]}))
            child = await _recv_type(a, MsgOut)
            assert child["replyTo"] == {
                "id": parent["id"],
                "user": "Alice",
                "nick": "Ali",
                "color": "#7fd1c0",
                "text": "the twist is coming",
            }
        await runner.cleanup()

    asyncio.run(scenario())


def test_unknown_reply_id_still_delivers_the_message() -> None:
    # Matches how `react` no-ops against a missing entry: never drop a person's words.
    async def scenario() -> None:
        from watchparty import profiles as profmod

        runner, url = await _start(profiles=profmod.ProfileStore(None).load())
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group1", "Alice")
            await _join(b, "room:group1", "Bob")
            for bad in ["9999", "", {"id": "1"}, ["1"], None, "x" * 500]:
                await a.send(json.dumps({"type": "msg", "text": "still here", "replyTo": bad}))
                got = await _recv_type(b, MsgOut)
                assert got["text"] == "still here" and got["replyTo"] is None
        await runner.cleanup()

    asyncio.run(scenario())


def test_quote_survives_eviction_of_its_parent() -> None:
    # The whole reason the quote is denormalized: history is a 2-entry deque here, so the
    # parent is gone by the time the late joiner replays.
    async def scenario() -> None:
        from watchparty import profiles as profmod

        cfg = checked_cfg({"historySize": 2})
        runner, url = await _start(cfg=cfg, profiles=profmod.ProfileStore(None).load())
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "room:group1", "Alice")
            await _join(b, "room:group1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "parent line"}))
            parent = await _recv_type(b, MsgOut)
            await b.send(json.dumps({"type": "msg", "text": "reply line", "replyTo": parent["id"]}))
            await _recv_type(a, MsgOut)
            await a.send(json.dumps({"type": "msg", "text": "pushes the parent out"}))
            await _recv_type(b, MsgOut)
            async with websockets.connect(url) as c:
                j = await _join(c, "room:group1", "Carol")
                ids = [h["id"] for h in j["history"]]
                assert parent["id"] not in ids  # parent evicted
                quoted = [h for h in j["history"] if h["replyTo"]]
                quote = quoted[0]["replyTo"]
                assert quote is not None and quote["text"] == "parent line"  # quote still intact
        await runner.cleanup()

    asyncio.run(scenario())


def test_profile_save_failure_warns_once_per_transition(caplog: pytest.LogCaptureFixture) -> None:
    # A broken profiles.json path must not go silent (nick/color still "work" -- each
    # browser reseeds them from localStorage on every hello -- so cross-device sync is the
    # only symptom) NOR flood the log on every keystroke-driven /nickname or /color.
    async def scenario() -> None:
        from watchparty import profiles as profmod

        with tempfile.TemporaryDirectory() as d:
            bad = os.path.join(d, "nope")
            open(bad, "w", encoding="utf-8").close()  # a FILE where profiles.json needs a DIRECTORY
            store = profmod.ProfileStore(os.path.join(bad, "profiles.json")).load()
            runner, url = await _start(profiles=store)
            with caplog.at_level(logging.WARNING, logger="watchparty"):
                async with websockets.connect(url) as a:
                    await _join(a, "room:group1", "Alice")
                    await a.send(json.dumps({"type": "nick", "nick": "Ali"}))
                    await _recv_type(a, ProfileOut)
                    # Second failing write -- must not add a second warning.
                    await a.send(json.dumps({"type": "nick", "nick": "Alice2"}))
                    await _recv_type(a, ProfileOut)
            await runner.cleanup()
        assert store.last_error  # the save really did fail both times, not a test no-op
        warnings = [
            r
            for r in caplog.records
            if r.name == "watchparty" and r.levelno == logging.WARNING and "cannot persist profile" in r.getMessage()
        ]
        assert len(warnings) == 1

    asyncio.run(scenario())


# ---- review 2026-10-10 ----
LONE = chr(0xD83D)  # half an emoji: what a UTF-16 .slice() leaves behind


def test_a_lone_surrogate_never_wedges_profile_or_history_writes() -> None:
    # JSON can carry an unpaired surrogate ("\ud83d"); written with ensure_ascii=False into a UTF-8
    # file it raised UnicodeEncodeError (not OSError), dropped the socket, and every later profile
    # save by ANYONE raised too. Client strings are cleaned of them on the way in.
    async def scenario() -> None:
        from watchparty import profiles as profmod

        with tempfile.TemporaryDirectory() as d:
            ppath, hpath = os.path.join(d, "profiles.json"), os.path.join(d, "history.json")
            app = create_app(default_cfg(), scratch_path(), "", history_path=hpath)
            app[keys.PROFILES] = app[keys.HUB].profiles = profmod.ProfileStore(ppath).load()
            runner, _, url = await _start_app(app)
            async with websockets.connect(url) as a, websockets.connect(url) as b:
                await a.send(json.dumps({"type": "hello", "groupId": "room:group1" + LONE, "user": "Alice"}))
                j = await _recv_type(a, JoinedOut)
                assert LONE not in j["room"]
                await a.send(json.dumps({"type": "nick", "nick": "Ali" + LONE}))
                assert (await _recv_type(a, ProfileOut))["nick"] == "Ali"
                await a.send(json.dumps({"type": "msg", "text": "hi " + LONE + "there"}))
                assert (await _recv_type(a, MsgOut))["text"] == "hi there"
                # someone else's profile write still works (it used to raise for everyone)
                await b.send(json.dumps({"type": "hello", "groupId": "room:group1", "user": "Bob"}))
                await _recv_type(b, JoinedOut)
                await b.send(json.dumps({"type": "nick", "nick": "Bobby"}))
                assert (await _recv_type(b, ProfileOut))["nick"] == "Bobby"
            await runner.cleanup()
            with open(ppath, encoding="utf-8") as f:
                prof = json.load(f)["profiles"]
            assert prof["Alice"]["nick"] == "Ali" and prof["Bob"]["nick"] == "Bobby"
            with open(hpath, encoding="utf-8") as f:
                hist = json.load(f)
            assert [e["text"] for e in hist["room:group1"]["entries"]] == ["hi there"]

    asyncio.run(scenario())


def test_a_group_id_that_is_not_a_room_id_is_refused_whole() -> None:
    # cleaning used to let "G1\n2026-10-10 ... join group=ADMIN" in as "G12026...", capped at 128 chars
    async def scenario() -> None:
        app = create_app(default_cfg(), scratch_path(), "")
        runner, _, url = await _start_app(app)
        for bad in (
            "room:group1\n2026-10-10 12:00:00 join group=ADMIN user=root",
            "room:" + "g" * 100000,
            "\n\t",
            "room:Group1",
            "room:",
            "room:AB",
            "room:../x",
            "room:NOT_AN_ID",
            "room:" + "a" * 40,
            "G",
        ):
            async with websockets.connect(url) as a:
                await a.send(json.dumps({"type": "hello", "user": "Alice", "groupId": bad}))
                assert (await _recv_type(a, ErrorOut))["reason"] == "bad-hello"
        assert not app[keys.HUB].rooms
        await runner.cleanup()

    asyncio.run(scenario())


def test_absurd_numbers_never_close_the_senders_socket() -> None:
    # float() of a 400-digit integer raises OverflowError, which the number helpers didn't catch.
    async def scenario() -> None:
        runner, url = await _start()
        big = "1" + "0" * 400
        async with websockets.connect(url) as a:
            await _join(a, "room:group1", "Alice")
            await a.send('{"type":"sticker","e":"\\ud83d\\ude42","s":1,"x":' + big + ',"y":0.5}')
            st = await _recv_type(a, StickerOut)
            assert st["x"] == 0.5 and st["y"] == 0.5
            await a.send(json.dumps({"type": "msg", "text": "and after"}))
            assert (await _recv_type(a, MsgOut))["text"] == "and after"
        await runner.cleanup()

    asyncio.run(scenario())


def test_shutdown_closes_chat_sockets_instead_of_waiting_them_out() -> None:
    # SIGTERM used to wait ~30 s for the heartbeat to end each open socket; Docker SIGKILLs after
    # 10 s, so the history/profile flushes on cleanup never ran.
    async def scenario() -> None:
        runner, url = await _start()
        a = await websockets.connect(url)
        await _join(a, "room:group1", "Alice")
        await asyncio.wait_for(runner.cleanup(), timeout=5)
        try:
            while True:  # (the room's own frames, sent before the close, come first)
                await asyncio.wait_for(a.recv(), timeout=2)
        except asyncio.TimeoutError:
            raise AssertionError("socket still open") from None
        except websockets.ConnectionClosed as e:
            assert e.rcvd is not None and e.rcvd.code == 1001

    asyncio.run(scenario())


def test_a_burst_of_nick_and_color_frames_is_one_profiles_write(monkeypatch: pytest.MonkeyPatch) -> None:
    # Each frame used to rewrite all of profiles.json synchronously on the event loop.
    monkeypatch.setattr(hub, "PROFILE_SAVE_DELAY_S", 0.3)

    async def scenario() -> None:
        from watchparty import profiles as profmod

        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "profiles.json")
            store = profmod.ProfileStore(path).load()
            writes, orig = [], store.save

            def counting() -> bool:
                did = orig()
                if did:
                    writes.append(1)
                return did

            store.save = counting
            runner, url = await _start(profiles=store)
            async with websockets.connect(url) as a:
                await _join(a, "room:group1", "Alice")
                for i in range(30):
                    await a.send(json.dumps({"type": "nick", "nick": "n%d" % i}))
                    await a.send(json.dumps({"type": "color", "color": "#%06x" % (0x808080 + i)}))
                for _ in range(60):
                    await _recv_type(a, ProfileOut)
                await asyncio.sleep(0.5)
                assert 1 <= len(writes) <= 2, len(writes)
                with open(path, encoding="utf-8") as f:
                    assert json.load(f)["profiles"]["Alice"]["nick"] == "n29"
            await runner.cleanup()

    asyncio.run(scenario())


def test_emotes_etag_follows_the_rev_a_restart_bumps() -> None:
    # After a restart the rev goes up while the map (and its hash) stays the same; an ETag of the
    # hash alone answered 304, the browser kept the old rev, and every reconnect refetched.
    async def scenario() -> None:
        fetch = stub_fetcher({"global": [emote_entry("Kappa", "1")]})
        loop = asyncio.get_running_loop()
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "", emote_fetcher=fetch)
        runner, base, _ = await _start_app(app)
        await refresh_emotes(app)
        st, h, body = await loop.run_in_executor(None, lambda: _http(base + "/emotes.json"))
        etag1, rev1 = h["ETag"], json.loads(body)["rev"]
        await runner.cleanup()
        app2 = create_app({**cfg, "emoteRev": rev1}, scratch_path(), "", emote_fetcher=fetch)
        runner2, base2, _ = await _start_app(app2)
        await refresh_emotes(app2)
        st, h, body = await loop.run_in_executor(
            None, lambda: _http(base2 + "/emotes.json", headers={"If-None-Match": etag1})
        )
        assert st == 200 and json.loads(body)["rev"] == rev1 + 1 and h["ETag"] != etag1
        st, _, _ = await loop.run_in_executor(
            None, lambda: _http(base2 + "/emotes.json", headers={"If-None-Match": h["ETag"]})
        )
        assert st == 304
        await runner2.cleanup()

    asyncio.run(scenario())


def test_a_socket_must_say_a_small_hello_soon(monkeypatch: pytest.MonkeyPatch) -> None:
    async def scenario() -> None:
        monkeypatch.setattr(hub, "HELLO_WAIT_S", 0.2)
        runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
        async with websockets.connect(chat_ws(base)) as ws:
            await asyncio.wait_for(ws.wait_closed(), 3)  # never said hello
        async with websockets.connect(chat_ws(base)) as ws:
            await ws.send(json.dumps({"type": "hello", "groupId": "room:abc123", "pad": "x" * hub.HELLO_MAX}))
            assert (await _recv_type(ws, ErrorOut))["reason"] == "bad-hello"
        async with websockets.connect(chat_ws(base)) as ws:
            await ws.send("x" * (hub.WS_FRAME_MAX + 1))
            await asyncio.wait_for(ws.wait_closed(), 3)
            assert ws.close_code == 1009
        await runner.cleanup()

    asyncio.run(scenario())


def test_without_sign_in_another_sites_page_gets_no_chat_socket() -> None:
    async def scenario() -> None:
        app = create_app(default_cfg(), scratch_path(), "")
        assert not app[keys.HUB].ident.on
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:

            async def opens(**headers: str) -> bool:
                try:
                    async with s.ws_connect(base + "/ws", headers=headers):
                        return True
                except aiohttp.WSServerHandshakeError as e:
                    assert e.status == 403
                    return False

            assert await opens(Origin=base)
            assert await opens()  # (a script)
            assert await opens(**{"Origin": "https://wp.example", "X-Forwarded-Host": "wp.example"})
            assert not await opens(Origin="https://evil.example")
            assert not await opens(Origin="null")
        await runner.cleanup()

    asyncio.run(scenario())
