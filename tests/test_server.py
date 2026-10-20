import asyncio, json, logging, os, tempfile
import watchparty_server as wps
import pytest
import websockets
import config as cfgmod
from helpers import default_cfg, emote_entry, http as _http, scratch_path, serve, stub_fetcher
from watchparty_server import (_coerce_pos, _normalize_color, create_app, refresh_emotes,
                               toggle_reaction)


async def _start_app(app):
    runner, base = await serve(app)
    return runner, base, base.replace("http://", "ws://", 1) + "/ws"


async def _start(cfg=None, profiles=None):
    """Full app (create_app), no emote polling; `profiles` swaps in a caller-built store."""
    app = create_app(cfg if cfg is not None else default_cfg(), scratch_path(), "")
    if profiles is not None:
        app["profiles"] = app["hub"].profiles = profiles
    runner, _, ws_url = await _start_app(app)
    return runner, ws_url

async def _join(ws, group, user):
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
    return await _recv_type(ws, "joined")

async def _recv_type(ws, t):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] == t:
            return m

def test_broadcast_within_room():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            got = await _recv_type(b, "msg")
            assert got["user"] == "Alice" and got["text"] == "hi" and isinstance(got["ts"], int)
        await runner.cleanup()
    asyncio.run(scenario())

def test_rooms_are_isolated():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as c:
            await _join(a, "G1", "Alice")
            await _join(c, "G2", "Carol")
            await a.send(json.dumps({"type": "msg", "text": "secret"}))
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(c.recv(), timeout=0.5)
        await runner.cleanup()
    asyncio.run(scenario())

def test_history_replayed_to_late_joiner():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "one"}))
            await a.send(json.dumps({"type": "msg", "text": "two"}))
            await _recv_type(a, "msg"); await _recv_type(a, "msg")
            async with websockets.connect(url) as b:
                joined = await _join(b, "G1", "Bob")
                texts = [m["text"] for m in joined["history"]]
                assert texts[-2:] == ["one", "two"]
        await runner.cleanup()
    asyncio.run(scenario())

def test_presence_updates_on_join_and_leave():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            b = await websockets.connect(url)
            await _join(b, "G1", "Bob")
            p = await _recv_type(a, "present")
            assert set(p["users"]) == {"Alice", "Bob"}
            await b.close()
            p2 = await _recv_type(a, "present")
            assert p2["users"] == ["Alice"]
        await runner.cleanup()
    asyncio.run(scenario())

def test_user_is_pinned_not_client_claimed():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "x", "user": "Eve"}))
            got = await _recv_type(b, "msg")
            assert got["user"] == "Alice"
        await runner.cleanup()
    asyncio.run(scenario())

REACTIONS = default_cfg()["reactionSet"]

def test_toggle_reaction_add_remove_cleanup():
    r = {}
    toggle_reaction(r, "👍", "Alice")
    assert r == {"👍": {"Alice"}}
    toggle_reaction(r, "👍", "Bob")
    assert r["👍"] == {"Alice", "Bob"}
    toggle_reaction(r, "👍", "Alice")
    assert r["👍"] == {"Bob"}
    toggle_reaction(r, "👍", "Bob")
    assert "👍" not in r  # empty set is cleaned up

async def _msg_id(ws):
    m = await _recv_type(ws, "msg")
    return m["id"], m

def test_message_has_id_and_empty_reactions():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            mid, m = await _msg_id(a)
            assert mid and m["reactions"] == {}
        await runner.cleanup()
    asyncio.run(scenario())

def test_joined_advertises_reaction_set():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            joined = await _join(a, "G1", "Alice")
            assert joined["reactionSet"] == REACTIONS
        await runner.cleanup()
    asyncio.run(scenario())

def test_reaction_broadcasts_and_toggles():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            mid, _ = await _msg_id(a); await _recv_type(b, "msg")
            await b.send(json.dumps({"type": "react", "id": mid, "emoji": "👍"}))
            r = await _recv_type(a, "react")
            assert r["id"] == mid and r["emoji"] == "👍" and r["users"] == ["Bob"]
            await b.send(json.dumps({"type": "react", "id": mid, "emoji": "👍"}))
            r2 = await _recv_type(a, "react")
            assert r2["users"] == []  # toggled off
        await runner.cleanup()
    asyncio.run(scenario())

def test_unknown_emoji_ignored():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            mid, _ = await _msg_id(a)
            await a.send(json.dumps({"type": "react", "id": mid, "emoji": "💩"}))
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(_recv_type(a, "react"), timeout=0.5)
        await runner.cleanup()
    asyncio.run(scenario())

def test_reactions_replayed_to_late_joiner():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            mid, _ = await _msg_id(a)
            await a.send(json.dumps({"type": "react", "id": mid, "emoji": "🔥"}))
            await _recv_type(a, "react")
            async with websockets.connect(url) as b:
                joined = await _join(b, "G1", "Bob")
                entry = [e for e in joined["history"] if e["id"] == mid][0]
                assert entry["reactions"] == {"🔥": ["Alice"]}
        await runner.cleanup()
    asyncio.run(scenario())

def test_config_json_public_subset():
    async def scenario():
        cfg = cfgmod.validate_config({"instanceName": "Movie Night"})[0]
        runner, wsurl = await _start(cfg)
        import urllib.request
        base = wsurl.replace("ws://", "http://").rsplit("/ws", 1)[0]
        loop = asyncio.get_running_loop()
        resp = await loop.run_in_executor(None, lambda: urllib.request.urlopen(base + "/config.json"))
        body = json.loads(resp.read())
        # the overlay fetch()es this cross-origin from the Jellyfin page -> needs permissive CORS + no-cache
        assert resp.headers.get("Access-Control-Allow-Origin") == "*"
        assert resp.headers.get("Cache-Control") == "no-cache"
        assert body["instanceName"] == "Movie Night"
        assert body["sevenTv"] == {"enabled": True, "setIds": ["global"]}
        assert "reactionSet" not in body
        assert body["build"] == wps.web_build() and len(body["build"]) == 12
        await runner.cleanup()
    asyncio.run(scenario())


def test_web_build_follows_the_served_bytes(tmp_path):
    (tmp_path / "a.js").write_text("one")
    b1 = wps.web_build(("a.js", "missing.js"), str(tmp_path))
    assert b1 == wps.web_build(("missing.js", "a.js"), str(tmp_path))     # order doesn't matter
    (tmp_path / "a.js").write_text("two")
    assert wps.web_build(("a.js", "missing.js"), str(tmp_path)) != b1


def test_overlay_css_is_cors_readable():
    async def scenario():
        runner, wsurl = await _start(cfgmod.validate_config({})[0])
        import urllib.request
        base = wsurl.replace("ws://", "http://").rsplit("/ws", 1)[0]
        loop = asyncio.get_running_loop()
        resp = await loop.run_in_executor(None, lambda: urllib.request.urlopen(base + "/chat-overlay.css"))
        # loaded crossorigin=anonymous so the chat popout can copy cssRules; without ACAO the
        # tab falls back to a plain load and the popout to a second fetch of the sheet
        assert resp.headers.get("Access-Control-Allow-Origin") == "*"
        assert resp.headers.get("Cache-Control") == "no-cache"
        await runner.cleanup()
    asyncio.run(scenario())

def test_nick_is_display_only_and_user_pinned():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "Alice",
                                     "nick": "Ally"}))
            await _recv_type(a, "joined")
            await _join(b, "G1", "Bob")
            # client tries to forge user="Eve" and a louder display nick on the message itself
            await a.send(json.dumps({"type": "msg", "text": "hi", "nick": "Admin", "user": "Eve"}))
            got = await _recv_type(b, "msg")
            assert got["user"] == "Alice"   # identity pinned, not spoofable
            assert got["nick"] == "Ally"    # display nick comes from the profile, not the payload
        await runner.cleanup()
    asyncio.run(scenario())

def test_pos_and_item_roundtrip():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "x", "pos": 755, "item": "S01E02"}))
            got = await _recv_type(b, "msg")
            assert got["pos"] == 755 and got["item"] == "S01E02"
        await runner.cleanup()
    asyncio.run(scenario())

def test_fields_default_when_absent():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "x"}))
            got = await _recv_type(a, "msg")
            assert got["nick"] == "" and got["pos"] is None and got["item"] == ""
            assert got["color"] == ""
        await runner.cleanup()
    asyncio.run(scenario())

def test_pos_out_of_range_dropped():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "x", "pos": -3}))
            assert (await _recv_type(a, "msg"))["pos"] is None
            await a.send(json.dumps({"type": "msg", "text": "y", "pos": 999999}))
            assert (await _recv_type(a, "msg"))["pos"] is None
        await runner.cleanup()
    asyncio.run(scenario())


def test_coerce_pos():
    assert _coerce_pos(755) == 755
    assert _coerce_pos("755") == 755
    assert _coerce_pos(12.7) == 12
    assert _coerce_pos(0) == 0
    assert _coerce_pos(360000) == 360000
    assert _coerce_pos(None) is None
    assert _coerce_pos(-1) is None
    assert _coerce_pos(360001) is None
    assert _coerce_pos("abc") is None

def test_present_uses_display_names():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            # join with a nick in the hello frame
            await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "alice", "nick": "Ally"}))
            await _recv_type(a, "joined")
            async with websockets.connect(url) as b:
                joined = await _join(b, "G1", "Bob")   # Bob has no nick
                assert set(joined["present"]) == {"Ally", "Bob"}  # nick shown, username fallback
        await runner.cleanup()
    asyncio.run(scenario())

def test_nick_control_updates_present_live():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "alice")
            await _join(b, "G1", "Bob")
            await _recv_type(a, "present")   # drain the present caused by Bob joining
            await a.send(json.dumps({"type": "nick", "nick": "Ally"}))
            p = await _recv_type(b, "present")
            assert "Ally" in p["users"] and "alice" not in p["users"]
        await runner.cleanup()
    asyncio.run(scenario())

def test_nick_control_cannot_change_other_users():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "alice")
            await _join(b, "G1", "Bob")
            await _recv_type(a, "present")
            # a tries to forge identity in the nick frame; it only renames itself
            await a.send(json.dumps({"type": "nick", "nick": "Ally", "user": "Bob"}))
            p = await _recv_type(b, "present")
            assert set(p["users"]) == {"Ally", "Bob"}  # Bob unchanged, alice -> Ally
        await runner.cleanup()
    asyncio.run(scenario())


def test_normalize_color():
    assert _normalize_color("#ff4d4d") == "#ff4d4d"   # bright -> unchanged
    assert _normalize_color("#222222") == "#737373"   # dark gray -> lifted to floor
    assert _normalize_color("#000000") == "#737373"   # black -> lifted to floor
    assert _normalize_color("red") == ""              # names are client-side only
    assert _normalize_color("#abc") == ""             # only #rrggbb accepted
    assert _normalize_color("") == ""
    assert _normalize_color(None) == ""

def test_color_roundtrip_and_floor():
    # Color now arrives on its own control frame instead of riding every message.
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "color", "color": "#ff4d4d"}))
            await _recv_type(a, "profile")
            await a.send(json.dumps({"type": "msg", "text": "x"}))
            assert (await _recv_type(b, "msg"))["color"] == "#ff4d4d"
            await a.send(json.dumps({"type": "color", "color": "#222222"}))
            await _recv_type(a, "profile")
            await a.send(json.dumps({"type": "msg", "text": "y"}))
            assert (await _recv_type(b, "msg"))["color"] == "#737373"   # lifted to the floor
        await runner.cleanup()
    asyncio.run(scenario())

def test_color_absent_or_invalid_is_blank():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "x"}))              # never set
            assert (await _recv_type(a, "msg"))["color"] == ""
            await a.send(json.dumps({"type": "color", "color": "potato"}))      # invalid -> cleared
            await _recv_type(a, "profile")
            await a.send(json.dumps({"type": "msg", "text": "y"}))
            assert (await _recv_type(a, "msg"))["color"] == ""
            # and a per-message color is now ignored outright
            await a.send(json.dumps({"type": "msg", "text": "z", "color": "#ff4d4d"}))
            assert (await _recv_type(a, "msg"))["color"] == ""
        await runner.cleanup()
    asyncio.run(scenario())

def test_typing_names_the_sender():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "typing", "state": True}))
            t = await _recv_type(b, "typing")
            assert t["users"] == [{"user": "Alice", "name": "Alice"}]
            await a.send(json.dumps({"type": "typing", "state": False}))
            assert (await _recv_type(b, "typing"))["users"] == []
        await runner.cleanup()
    asyncio.run(scenario())

def test_typing_name_not_client_claimed():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            # client tries to forge identity/name in the typing frame
            await a.send(json.dumps({"type": "typing", "state": True, "user": "Eve", "name": "Eve"}))
            t = await _recv_type(b, "typing")
            assert t["users"] == [{"user": "Alice", "name": "Alice"}]
        await runner.cleanup()
    asyncio.run(scenario())

def test_typing_cleared_on_disconnect():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as b:
            await _join(b, "G1", "Bob")
            a = await websockets.connect(url)
            await _join(a, "G1", "Alice")
            await _recv_type(b, "present")   # Alice joined
            await a.send(json.dumps({"type": "typing", "state": True}))
            assert (await _recv_type(b, "typing"))["users"] == [{"user": "Alice", "name": "Alice"}]
            await a.close()
            # disconnect re-broadcasts presence AND clears typing
            assert (await _recv_type(b, "typing"))["users"] == []
        await runner.cleanup()
    asyncio.run(scenario())

def test_nick_remembered_across_rejoin_by_identity():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "alice", "nick": "Bob"}))
            j1 = await _recv_type(a, "joined")
            assert j1["nick"] == "Bob"
        # rejoin from a fresh browser: empty nick in hello -> server restores Bob
        async with websockets.connect(url) as a2:
            await a2.send(json.dumps({"type": "hello", "groupId": "G1", "user": "alice", "nick": ""}))
            j2 = await _recv_type(a2, "joined")
            assert j2["nick"] == "Bob"
            assert "Bob" in j2["present"]
        await runner.cleanup()
    asyncio.run(scenario())

def test_nick_reset_clears_remembered():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "alice", "nick": "Bob"}))
            await _recv_type(a, "joined")
            await a.send(json.dumps({"type": "nick", "nick": ""}))   # explicit reset
            await _recv_type(a, "present")
        async with websockets.connect(url) as a2:
            await a2.send(json.dumps({"type": "hello", "groupId": "G1", "user": "alice", "nick": ""}))
            j = await _recv_type(a2, "joined")
            assert j["nick"] == ""
            assert "alice" in j["present"]   # falls back to username
        await runner.cleanup()
    asyncio.run(scenario())

def test_emotes_json_serves_map_and_rev():
    async def scenario():
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "",
                         emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
        runner, http, _ = await _start_app(app)
        await refresh_emotes(app)
        loop = asyncio.get_running_loop()
        # urlopen() blocks; run off-loop so this same-thread aiohttp server can service it
        status, headers, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
        payload = json.loads(body)
        assert status == 200
        assert payload["rev"] == 1
        assert payload["emotes"]["KEKW"]["url"].endswith("/k/1x.webp")
        assert headers["Access-Control-Allow-Origin"] == "*"
        assert headers["ETag"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_emotes_json_returns_304_for_matching_etag():
    async def scenario():
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "",
                         emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
        runner, http, _ = await _start_app(app)
        await refresh_emotes(app)
        loop = asyncio.get_running_loop()
        _, headers, _ = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
        status, _, _ = await loop.run_in_executor(
            None, lambda: _http(http + "/emotes.json", headers={"If-None-Match": headers["ETag"]}))
        assert status == 304
        await runner.cleanup()
    asyncio.run(scenario())


def test_joined_frame_carries_emote_rev():
    async def scenario():
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "",
                         emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
        runner, _, ws_url = await _start_app(app)
        await refresh_emotes(app)
        async with websockets.connect(ws_url) as a:
            joined = await _join(a, "G1", "Alice")
            assert joined["emoteRev"] == 1
        await runner.cleanup()
    asyncio.run(scenario())


def test_emote_change_broadcasts_frame_to_connected_clients():
    async def scenario():
        cfg = default_cfg()
        fetched = {"global": [emote_entry("KEKW", "k")]}

        async def fetch(set_id):
            return fetched.get(set_id, [])

        app = create_app(cfg, scratch_path(), "", emote_fetcher=fetch)
        runner, _, ws_url = await _start_app(app)
        await refresh_emotes(app)
        async with websockets.connect(ws_url) as a:
            await _join(a, "G1", "Alice")
            fetched["global"] = [emote_entry("KEKW", "k"), emote_entry("PogU", "p")]
            assert await refresh_emotes(app) is True
            frame = await _recv_type(a, "emotes")
            assert frame["rev"] == 2
        await runner.cleanup()
    asyncio.run(scenario())


def test_unchanged_refresh_broadcasts_nothing():
    async def scenario():
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "",
                         emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
        runner, _, ws_url = await _start_app(app)
        await refresh_emotes(app)
        async with websockets.connect(ws_url) as a:
            await _join(a, "G1", "Alice")
            assert await refresh_emotes(app) is False
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(a.recv(), timeout=0.3)
        await runner.cleanup()
    asyncio.run(scenario())


def test_joined_rev_matches_emotes_json_rev_within_same_app():
    # test_joined_frame_carries_emote_rev and test_emotes_json_serves_map_and_rev each
    # assert "1" in SEPARATE apps -- nothing pins that joined.emoteRev and /emotes.json's
    # rev actually agree WITHIN one app, which is the entire hinge of the live-update path.
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            cfg = default_cfg()
            app = create_app(cfg, os.path.join(d, "config.json"), "",
                             emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
            runner, http, ws_url = await _start_app(app)
            await refresh_emotes(app)
            loop = asyncio.get_running_loop()
            _, _, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
            emotes_rev = json.loads(body)["rev"]
            async with websockets.connect(ws_url) as a:
                joined = await _join(a, "G1", "Alice")
            assert joined["emoteRev"] == emotes_rev == 1
            await runner.cleanup()
    asyncio.run(scenario())


def test_emotes_json_cold_cache_returns_seeded_rev_and_empty_map():
    # Before any refresh has run, /emotes.json must reflect the config-seeded rev (see
    # create_app: EmoteCache(rev=cfg.get("emoteRev", 0))), not a bare 0 -- a client that
    # already has an older-but-nonzero rev needs the real seeded value to compare against.
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            cfg = cfgmod.validate_config({"emoteRev": 7})[0]
            app = create_app(cfg, os.path.join(d, "config.json"), "",
                             emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
            runner, http, ws_url = await _start_app(app)
            loop = asyncio.get_running_loop()
            status, _, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
            payload = json.loads(body)
            assert status == 200 and payload["rev"] == 7 and payload["emotes"] == {}
            async with websockets.connect(ws_url) as a:
                joined = await _join(a, "G1", "Alice")
                assert joined["emoteRev"] == 7
            await runner.cleanup()
    asyncio.run(scenario())


def test_invalid_disk_config_not_overwritten_by_refresh():
    # make_app leaves a rejected config.json on disk ON PURPOSE so the operator can repair
    # it (see the "config.json rejected" log in make_app). The poll loop's first refresh
    # always looks like a change ({} -> populated), so refresh_emotes must not silently
    # overwrite that file with defaults -- while still advancing the in-memory rev and
    # serving/broadcasting the new map normally.
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            invalid_raw = '{"historySize": 9999}'   # what make_app would have rejected
            with open(p, "w") as f:
                f.write(invalid_raw)
            cfg = default_cfg()   # server is running with in-memory defaults
            app = create_app(cfg, p, "",
                             emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}),
                             config_on_disk_ok=False)
            runner, http, _ = await _start_app(app)
            changed = await refresh_emotes(app)
            assert changed is True
            assert app["config"]["emoteRev"] == app["emotes"].rev == 1   # in-memory rev advances
            with open(p) as f:
                assert f.read() == invalid_raw   # NOT overwritten
            loop = asyncio.get_running_loop()
            status, _, body = await loop.run_in_executor(None, lambda: _http(http + "/emotes.json"))
            payload = json.loads(body)
            assert status == 200 and payload["rev"] == 1 and "KEKW" in payload["emotes"]  # still served
            await runner.cleanup()
    asyncio.run(scenario())


def test_make_app_flags_invalid_disk_config_as_not_ok():
    # Wiring check: make_app must actually set config_on_disk_ok=False when it rejects the
    # on-disk file, or the guard exercised above is dead code in production. Building the
    # app (without starting a runner) never runs cleanup_ctx, so this can't open a real
    # aiohttp.ClientSession or start the poll loop against the network.
    import watchparty_server as wp
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "config.json")
        with open(p, "w") as f:
            f.write('{"historySize": 9999}')   # fails validate_config
        orig_path = wp.CONFIG_PATH
        wp.CONFIG_PATH = p
        try:
            app = wp.make_app()
            assert app["config_state"]["on_disk_ok"] is False
        finally:
            wp.CONFIG_PATH = orig_path


def test_failed_refresh_computes_short_retry_delay():
    # A refresh cycle where every 7TV fetch fails must be retried after EMOTE_RETRY_SEC, not
    # the full EMOTE_POLL_SEC -- one transient failure at startup would otherwise leave the
    # whole fleet without emotes for up to 20 minutes. Assert on the computed delay via the
    # helper rather than actually sleeping.
    async def scenario():
        from watchparty_server import _next_poll_delay, EMOTE_RETRY_SEC, EMOTE_POLL_SEC

        async def fail(set_id):
            raise RuntimeError("network down")

        with tempfile.TemporaryDirectory() as d:
            cfg = default_cfg()
            app = create_app(cfg, os.path.join(d, "config.json"), "", emote_fetcher=fail)
            runner, _, _ = await _start_app(app)
            await refresh_emotes(app)
            assert app["emotes"].last_error is not None
            assert EMOTE_RETRY_SEC < EMOTE_POLL_SEC
            assert _next_poll_delay(app) == EMOTE_RETRY_SEC
            await runner.cleanup()
    asyncio.run(scenario())


def test_successful_refresh_computes_long_poll_delay():
    async def scenario():
        from watchparty_server import _next_poll_delay, EMOTE_POLL_SEC
        with tempfile.TemporaryDirectory() as d:
            cfg = default_cfg()
            app = create_app(cfg, os.path.join(d, "config.json"), "",
                             emote_fetcher=stub_fetcher({"global": [emote_entry("KEKW", "k")]}))
            runner, _, _ = await _start_app(app)
            await refresh_emotes(app)
            assert app["emotes"].last_error is None
            assert _next_poll_delay(app) == EMOTE_POLL_SEC
            await runner.cleanup()
    asyncio.run(scenario())


def test_disabled_seven_tv_computes_long_poll_delay_not_short():
    # EmoteCache.refresh's disabled branch clears last_error but never sets last_ok -- so the
    # delay must key on last_error, not last_ok, or turning 7TV off in the admin page would
    # poll uselessly every EMOTE_RETRY_SEC for the rest of the process's life.
    async def scenario():
        from watchparty_server import _next_poll_delay, EMOTE_POLL_SEC

        async def fail(set_id):
            raise AssertionError("must not fetch while sevenTv.enabled is False")

        with tempfile.TemporaryDirectory() as d:
            cfg = cfgmod.validate_config({"sevenTv": {"enabled": False, "setIds": ["global"]}})[0]
            app = create_app(cfg, os.path.join(d, "config.json"), "", emote_fetcher=fail)
            runner, _, _ = await _start_app(app)
            await refresh_emotes(app)
            assert app["emotes"].last_ok is None      # never set while disabled
            assert app["emotes"].last_error is None    # cleared by the disabled branch
            assert _next_poll_delay(app) == EMOTE_POLL_SEC
            await runner.cleanup()
    asyncio.run(scenario())


def test_retry_delay_backs_off_exponentially_and_caps_at_poll_interval():
    # A PERMANENTLY bad set id (a typo pasted into /admin, or a set deleted upstream) keeps
    # last_error set forever. Without backoff that pinned the loop at EMOTE_RETRY_SEC
    # indefinitely -- ~1440 requests/day to 7tv.io instead of 72 -- while emotes still
    # worked, so nothing looked wrong. Repeated failures must decay to the normal cadence.
    async def scenario():
        from watchparty_server import _next_poll_delay, EMOTE_RETRY_SEC, EMOTE_POLL_SEC

        async def fail(set_id):
            raise RuntimeError("no such emote set")

        with tempfile.TemporaryDirectory() as d:
            cfg = default_cfg()
            app = create_app(cfg, os.path.join(d, "config.json"), "", emote_fetcher=fail)
            runner, _, _ = await _start_app(app)
            cache = app["emotes"]

            await refresh_emotes(app)                       # streak 1
            assert _next_poll_delay(app) == EMOTE_RETRY_SEC
            await refresh_emotes(app)                       # streak 2
            assert _next_poll_delay(app) == EMOTE_RETRY_SEC * 2
            await refresh_emotes(app)                       # streak 3
            assert _next_poll_delay(app) == EMOTE_RETRY_SEC * 4

            cache.fail_streak = 500                         # a set broken for a long time
            assert _next_poll_delay(app) == EMOTE_POLL_SEC  # capped, not astronomically large
            await runner.cleanup()
    asyncio.run(scenario())


def test_recovered_refresh_returns_to_the_long_poll_delay():
    # Backoff must not be sticky: once a cycle is clean again the loop returns to EMOTE_POLL_SEC.
    async def scenario():
        from watchparty_server import _next_poll_delay, EMOTE_POLL_SEC
        broken = {"on": True}

        async def flaky(set_id):
            if broken["on"]:
                raise RuntimeError("down")
            return [{"name": "KEKW", "id": "k", "flags": 0, "data": {"flags": 0}}]

        with tempfile.TemporaryDirectory() as d:
            cfg = default_cfg()
            app = create_app(cfg, os.path.join(d, "config.json"), "", emote_fetcher=flaky)
            runner, _, _ = await _start_app(app)
            await refresh_emotes(app)
            await refresh_emotes(app)
            assert app["emotes"].fail_streak == 2
            broken["on"] = False
            await refresh_emotes(app)
            assert app["emotes"].fail_streak == 0
            assert _next_poll_delay(app) == EMOTE_POLL_SEC
            await runner.cleanup()
    asyncio.run(scenario())


def test_stored_profile_beats_the_hello_seed():
    # localStorage is only a seed. Once the server knows a user, the server wins.
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            store = profmod.ProfileStore(os.path.join(d, "profiles.json")).load()
            store.set_nick("Alice", "Server")
            runner, url = await _start(profiles=store)
            async with websockets.connect(url) as a:
                await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "Alice",
                                         "nick": "Browser"}))
                j = await _recv_type(a, "joined")
                assert j["nick"] == "Server"
            await runner.cleanup()
    asyncio.run(scenario())


def test_empty_store_adopts_the_hello_seed():
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            store = profmod.ProfileStore(os.path.join(d, "profiles.json")).load()
            runner, url = await _start(profiles=store)
            async with websockets.connect(url) as a:
                await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "Alice",
                                         "nick": "Ali", "color": "#7fd1c0"}))
                j = await _recv_type(a, "joined")
                assert j["nick"] == "Ali" and j["color"] == "#7fd1c0"
            assert store.get("Alice") == {"nick": "Ali", "color": "#7fd1c0"}
            await runner.cleanup()
    asyncio.run(scenario())


def test_nick_reset_survives_a_stale_seed_from_another_tab():
    # A deliberate reset (nick="") must stick even when a second, not-yet-reloaded tab
    # still holds the old nick in localStorage and offers it up as a hello seed. Gating
    # adoption on "is the current nick empty" can't tell "never set" from "reset to empty"
    # apart -- it re-adopts the stale seed and the reset silently undoes itself.
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            store = profmod.ProfileStore(os.path.join(d, "profiles.json")).load()
            runner, url = await _start(profiles=store)
            async with websockets.connect(url) as a:
                await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "alice",
                                         "nick": "Ali"}))
                await _recv_type(a, "joined")
                await a.send(json.dumps({"type": "nick", "nick": ""}))   # explicit reset
                await _recv_type(a, "present")
            # a second device/tab reconnects, still carrying the pre-reset nick as a seed
            async with websockets.connect(url) as b:
                await b.send(json.dumps({"type": "hello", "groupId": "G1", "user": "alice",
                                         "nick": "Ali"}))
                j = await _recv_type(b, "joined")
                assert j["nick"] == ""
            await runner.cleanup()
    asyncio.run(scenario())


def test_migration_still_adopts_a_seed_for_a_field_never_set():
    # Guards the fix's own constraint: adoption must be decided per field, not gated on
    # "does this user have a record at all". A record with only `nick` set (e.g. from an
    # old cached overlay that reconnected after a server restart and sent nick but no
    # color) must still accept a later color seed -- a record-level gate would discard it.
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            store = profmod.ProfileStore(os.path.join(d, "profiles.json")).load()
            store.set_nick("Alice", "Ali")             # a record exists; color was never set
            runner, url = await _start(profiles=store)
            async with websockets.connect(url) as a:
                await a.send(json.dumps({"type": "hello", "groupId": "G1", "user": "Alice",
                                         "color": "#7fd1c0"}))
                j = await _recv_type(a, "joined")
                assert j["nick"] == "Ali" and j["color"] == "#7fd1c0"
            assert store.get("Alice") == {"nick": "Ali", "color": "#7fd1c0"}
            await runner.cleanup()
    asyncio.run(scenario())


def test_color_frame_is_normalized_stored_and_echoed():
    # #000010 is below the legibility floor, so the server lightens it -- and the client
    # must learn the lightened value, not the one it typed.
    async def scenario():
        import profiles as profmod
        store = profmod.ProfileStore(None).load()
        runner, url = await _start(profiles=store)
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "color", "color": "#000010"}))
            prof = await _recv_type(a, "profile")
            assert prof["color"] != "#000010" and prof["color"].startswith("#")
            assert store.get("Alice")["color"] == prof["color"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_profile_frame_reaches_every_tab_of_the_same_user():
    async def scenario():
        import profiles as profmod
        runner, url = await _start(profiles=profmod.ProfileStore(None).load())
        async with websockets.connect(url) as a, websockets.connect(url) as b, \
                   websockets.connect(url) as c:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Alice")        # Alice's second tab
            await _join(c, "G1", "Bob")
            await a.send(json.dumps({"type": "nick", "nick": "Ali"}))
            assert (await _recv_type(b, "profile"))["nick"] == "Ali"
            with pytest.raises(asyncio.TimeoutError):    # Bob gets `present`, not `profile`
                await asyncio.wait_for(_recv_type(c, "profile"), timeout=0.5)
        await runner.cleanup()
    asyncio.run(scenario())


def test_message_nick_and_color_come_from_the_server_not_the_payload():
    # Spoof guard: identity is pinned, so a client cannot dress one message up as someone
    # else's name or color.
    async def scenario():
        import profiles as profmod
        store = profmod.ProfileStore(None).load()
        store.set_nick("Alice", "Ali")
        store.set_color("Alice", "#7fd1c0")
        runner, url = await _start(profiles=store)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "hi",
                                     "nick": "Admin", "color": "#ff0000"}))
            got = await _recv_type(b, "msg")
            assert got["nick"] == "Ali" and got["color"] == "#7fd1c0"
        await runner.cleanup()
    asyncio.run(scenario())


def test_profiles_survive_a_restart():
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "profiles.json")
            runner, url = await _start(profiles=profmod.ProfileStore(path).load())
            async with websockets.connect(url) as a:
                await _join(a, "G1", "Alice")
                await a.send(json.dumps({"type": "nick", "nick": "Ali"}))
                await _recv_type(a, "profile")
            await runner.cleanup()

            runner2, url2 = await _start(profiles=profmod.ProfileStore(path).load())
            async with websockets.connect(url2) as a:
                assert (await _join(a, "G1", "Alice"))["nick"] == "Ali"
            await runner2.cleanup()
    asyncio.run(scenario())


def test_reply_excerpt_collapses_caps_and_keeps_emoji_whole():
    from watchparty_server import reply_excerpt, REPLY_EXCERPT_MAX
    assert reply_excerpt("  hello\n\nworld  ") == "hello world"
    assert reply_excerpt("a\x01b") == "a b"
    long = reply_excerpt("a" * 200)
    assert len(long) == REPLY_EXCERPT_MAX and long.endswith("…")
    emoji = reply_excerpt("😀" * 130)
    assert len(emoji) == REPLY_EXCERPT_MAX and emoji.endswith("…")
    assert reply_excerpt(None) == "" and reply_excerpt(12) == "12"
    # Truncation boundary landing on whitespace: the pre-ellipsis rstrip() can eat a space,
    # so the result comes out SHORTER than REPLY_EXCERPT_MAX once truncated (identical
    # vector in web/test-overlay-logic.js — the two implementations must agree).
    ws_boundary = reply_excerpt("a" * 118 + " " + "b" * 10)
    assert ws_boundary == "a" * 118 + "…"
    assert len(ws_boundary) == 119


def test_reply_denormalizes_the_parent_quote():
    async def scenario():
        import profiles as profmod
        store = profmod.ProfileStore(None).load()
        store.set_nick("Alice", "Ali")
        store.set_color("Alice", "#7fd1c0")
        runner, url = await _start(profiles=store)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "the twist is coming"}))
            await _recv_type(a, "msg")   # drain Alice's own echo: msg broadcasts include the sender
            parent = await _recv_type(b, "msg")
            await b.send(json.dumps({"type": "msg", "text": "called it", "replyTo": parent["id"]}))
            child = await _recv_type(a, "msg")
            assert child["replyTo"] == {"id": parent["id"], "user": "Alice", "nick": "Ali",
                                        "color": "#7fd1c0", "text": "the twist is coming"}
        await runner.cleanup()
    asyncio.run(scenario())


def test_unknown_reply_id_still_delivers_the_message():
    # Matches how `react` no-ops against a missing entry: never drop a person's words.
    async def scenario():
        import profiles as profmod
        runner, url = await _start(profiles=profmod.ProfileStore(None).load())
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            for bad in ["9999", "", {"id": "1"}, ["1"], None, "x" * 500]:
                await a.send(json.dumps({"type": "msg", "text": "still here", "replyTo": bad}))
                got = await _recv_type(b, "msg")
                assert got["text"] == "still here" and got["replyTo"] is None
        await runner.cleanup()
    asyncio.run(scenario())


def test_quote_survives_eviction_of_its_parent():
    # The whole reason the quote is denormalized: history is a 2-entry deque here, so the
    # parent is gone by the time the late joiner replays.
    async def scenario():
        import profiles as profmod
        cfg = cfgmod.validate_config({"historySize": 2})[0]
        runner, url = await _start(cfg=cfg, profiles=profmod.ProfileStore(None).load())
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "parent line"}))
            parent = await _recv_type(b, "msg")
            await b.send(json.dumps({"type": "msg", "text": "reply line", "replyTo": parent["id"]}))
            await _recv_type(a, "msg")
            await a.send(json.dumps({"type": "msg", "text": "pushes the parent out"}))
            await _recv_type(b, "msg")
            async with websockets.connect(url) as c:
                j = await _join(c, "G1", "Carol")
                ids = [h["id"] for h in j["history"]]
                assert parent["id"] not in ids                       # parent evicted
                quoted = [h for h in j["history"] if h["replyTo"]]
                assert quoted[0]["replyTo"]["text"] == "parent line"  # quote still intact
        await runner.cleanup()
    asyncio.run(scenario())


def test_profile_save_failure_warns_once_per_transition(caplog):
    # A broken profiles.json path must not go silent (nick/color still "work" -- each
    # browser reseeds them from localStorage on every hello -- so cross-device sync is the
    # only symptom) NOR flood the log on every keystroke-driven /nickname or /color.
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            bad = os.path.join(d, "nope")
            open(bad, "w").close()          # a FILE where profiles.json needs a DIRECTORY
            store = profmod.ProfileStore(os.path.join(bad, "profiles.json")).load()
            runner, url = await _start(profiles=store)
            with caplog.at_level(logging.WARNING, logger="watchparty"):
                async with websockets.connect(url) as a:
                    await _join(a, "G1", "Alice")
                    await a.send(json.dumps({"type": "nick", "nick": "Ali"}))
                    await _recv_type(a, "profile")
                    # Second failing write -- must not add a second warning.
                    await a.send(json.dumps({"type": "nick", "nick": "Alice2"}))
                    await _recv_type(a, "profile")
            await runner.cleanup()
        assert store.last_error   # the save really did fail both times, not a test no-op
        warnings = [r for r in caplog.records
                    if r.name == "watchparty" and r.levelno == logging.WARNING
                    and "cannot persist profile" in r.getMessage()]
        assert len(warnings) == 1
    asyncio.run(scenario())


# ---- review 2026-10-10 ----
LONE = chr(0xD83D)          # half an emoji: what a UTF-16 .slice() leaves behind


def test_a_lone_surrogate_never_wedges_profile_or_history_writes():
    # JSON can carry an unpaired surrogate ("\ud83d"); written with ensure_ascii=False into a UTF-8
    # file it raised UnicodeEncodeError (not OSError), dropped the socket, and every later profile
    # save by ANYONE raised too. Client strings are cleaned of them on the way in.
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            ppath, hpath = os.path.join(d, "profiles.json"), os.path.join(d, "history.json")
            app = create_app(default_cfg(), scratch_path(), "", history_path=hpath)
            app["profiles"] = app["hub"].profiles = profmod.ProfileStore(ppath).load()
            runner, _, url = await _start_app(app)
            async with websockets.connect(url) as a, websockets.connect(url) as b:
                await a.send(json.dumps({"type": "hello", "groupId": "G1" + LONE, "user": "Alice",
                                         "nick": "x" * 63 + LONE}))
                j = await _recv_type(a, "joined")
                assert LONE not in j["room"] and LONE not in j["nick"]
                await a.send(json.dumps({"type": "nick", "nick": "Ali" + LONE}))
                assert (await _recv_type(a, "profile"))["nick"] == "Ali"
                await a.send(json.dumps({"type": "msg", "text": "hi " + LONE + "there"}))
                assert (await _recv_type(a, "msg"))["text"] == "hi there"
                # someone else's profile write still works (it used to raise for everyone)
                await b.send(json.dumps({"type": "hello", "groupId": "G1", "user": "Bob"}))
                await _recv_type(b, "joined")
                await b.send(json.dumps({"type": "nick", "nick": "Bobby"}))
                assert (await _recv_type(b, "profile"))["nick"] == "Bobby"
            await runner.cleanup()
            with open(ppath, encoding="utf-8") as f:
                prof = json.load(f)["profiles"]
            assert prof["Alice"]["nick"] == "Ali" and prof["Bob"]["nick"] == "Bobby"
            with open(hpath, encoding="utf-8") as f:
                hist = json.load(f)
            assert [e["text"] for e in hist["G1"]["entries"]] == ["hi there"]
    asyncio.run(scenario())


def test_group_id_is_cleaned_and_capped_like_every_other_client_string():
    async def scenario():
        runner, url = await _start()
        async with websockets.connect(url) as a:
            await a.send(json.dumps({"type": "hello", "user": "Alice",
                                     "groupId": "G1\n2026-10-10 12:00:00 join group=ADMIN user=root"}))
            j = await _recv_type(a, "joined")
            assert "\n" not in j["room"] and j["room"].startswith("G12026")
        async with websockets.connect(url) as a:
            await a.send(json.dumps({"type": "hello", "user": "Alice", "groupId": "g" * 100000}))
            j = await _recv_type(a, "joined")
            assert len(j["room"]) == 128
        async with websockets.connect(url) as a:
            await a.send(json.dumps({"type": "hello", "user": "Alice", "groupId": "\n\t"}))
            assert (await _recv_type(a, "error"))["reason"] == "bad-hello"
        await runner.cleanup()
    asyncio.run(scenario())


def test_absurd_numbers_never_close_the_senders_socket():
    # float() of a 400-digit integer raises OverflowError, which the number helpers didn't catch.
    async def scenario():
        runner, url = await _start()
        big = "1" + "0" * 400
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send('{"type":"msg","text":"still here","pos":' + big + '}')
            got = await _recv_type(a, "msg")
            assert got["text"] == "still here" and got["pos"] is None
            await a.send('{"type":"msg","text":"inf too","pos":1e400}')
            assert (await _recv_type(a, "msg"))["text"] == "inf too"
            await a.send('{"type":"sticker","e":"\\ud83d\\ude42","s":1,"x":' + big + ',"y":0.5}')
            st = await _recv_type(a, "sticker")
            assert st["x"] == 0.5 and st["y"] == 0.5
            await a.send(json.dumps({"type": "msg", "text": "and after"}))
            assert (await _recv_type(a, "msg"))["text"] == "and after"
        await runner.cleanup()
    asyncio.run(scenario())


def test_shutdown_closes_chat_sockets_instead_of_waiting_them_out():
    # SIGTERM used to wait ~30 s for the heartbeat to end each open socket; Docker SIGKILLs after
    # 10 s, so the history/profile flushes on cleanup never ran.
    async def scenario():
        runner, url = await _start()
        a = await websockets.connect(url)
        await _join(a, "G1", "Alice")
        await asyncio.wait_for(runner.cleanup(), timeout=5)
        try:
            await asyncio.wait_for(a.recv(), timeout=2)
            raise AssertionError("socket still open")
        except websockets.ConnectionClosed as e:
            assert e.rcvd is not None and e.rcvd.code == 1001
    asyncio.run(scenario())


def test_a_burst_of_nick_and_color_frames_is_one_profiles_write():
    # Each frame used to rewrite all of profiles.json synchronously on the event loop.
    async def scenario():
        import profiles as profmod
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "profiles.json")
            store = profmod.ProfileStore(path).load()
            writes, orig = [], store.save
            def counting():
                did = orig()
                if did:
                    writes.append(1)
                return did
            store.save = counting
            runner, url = await _start(profiles=store)
            async with websockets.connect(url) as a:
                await _join(a, "G1", "Alice")
                for i in range(30):
                    await a.send(json.dumps({"type": "nick", "nick": "n%d" % i}))
                    await a.send(json.dumps({"type": "color", "color": "#%06x" % (0x808080 + i)}))
                for _ in range(60):
                    await _recv_type(a, "profile")
                await asyncio.sleep(1.6)
                assert 1 <= len(writes) <= 2, len(writes)
                with open(path, encoding="utf-8") as f:
                    assert json.load(f)["profiles"]["Alice"]["nick"] == "n29"
            await runner.cleanup()
    asyncio.run(scenario())


def test_emotes_etag_follows_the_rev_a_restart_bumps():
    # After a restart the rev goes up while the map (and its hash) stays the same; an ETag of the
    # hash alone answered 304, the browser kept the old rev, and every reconnect refetched.
    async def scenario():
        fetch = stub_fetcher({"global": [emote_entry("Kappa", "1")]})
        loop = asyncio.get_running_loop()
        cfg = default_cfg()
        app = create_app(cfg, scratch_path(), "", emote_fetcher=fetch)
        runner, base, _ = await _start_app(app)
        await refresh_emotes(app)
        st, h, body = await loop.run_in_executor(None, lambda: _http(base + "/emotes.json"))
        etag1, rev1 = h["ETag"], json.loads(body)["rev"]
        await runner.cleanup()
        app2 = create_app(dict(cfg, emoteRev=rev1), scratch_path(), "", emote_fetcher=fetch)
        runner2, base2, _ = await _start_app(app2)
        await refresh_emotes(app2)
        st, h, body = await loop.run_in_executor(
            None, lambda: _http(base2 + "/emotes.json", headers={"If-None-Match": etag1}))
        assert st == 200 and json.loads(body)["rev"] == rev1 + 1 and h["ETag"] != etag1
        st, _, _ = await loop.run_in_executor(
            None, lambda: _http(base2 + "/emotes.json", headers={"If-None-Match": h["ETag"]}))
        assert st == 304
        await runner2.cleanup()
    asyncio.run(scenario())
