"""How two callers find each other (README "A relay for strict networks").

The STUN servers from /admin (config callStun, one built in) and what the environment adds (calls.Turn:
Cloudflare Realtime TURN, a shared-secret TURN server, more STUN). What each caller is handed in call-ok,
the per-user cache, a failed mint never failing the join, and the client-IP header rule.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
from typing import TYPE_CHECKING, cast

import websockets
from aiohttp import web
from aiohttp.test_utils import make_mocked_request
from helpers import call_join, chat_ws, default_cfg, join, scratch_path, serve
from multidict import CIMultiDict

from watchparty import keys, wire
from watchparty.app import create_app
from watchparty.call import calls
from watchparty.call.calls import Turn, clean_ice_servers, shared_secret_ice

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from watchparty.call.calls import Mint
    from watchparty.config import Config
    from watchparty.jsonfile import Json

A, B = "call-aaaa1111", "call-bbbb2222"
BUILT_IN = "stun:stun.cloudflare.com:3478"
CF_ANSWER: dict[str, Json] = {
    "iceServers": [
        {"urls": ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"]},
        {
            "urls": ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"],
            "username": "u" * 40,
            "credential": "c" * 40,
        },
    ]
}


def _mint(answers: Sequence[Json | Exception]) -> tuple[Mint, list[tuple[str, str, int]]]:
    """A fake Cloudflare: each call takes the next answer (an Exception is raised)."""
    calls_made: list[tuple[str, str, int]] = []

    async def mint(key_id: str, token: str, ttl: int) -> Json:
        calls_made.append((key_id, token, ttl))
        a = answers[min(len(calls_made), len(answers)) - 1]
        if isinstance(a, Exception):
            raise a
        return a

    return mint, calls_made


def test_shared_secret_credentials_are_coturn_rest() -> None:
    ice = shared_secret_ice(
        ["stun:t.example:3478", "turn:t.example:3478?transport=udp", "turns:t.example:5349"],
        "s3cret",
        "Al:ice B",
        3600,
        1000,
    )
    assert ice[0] == {"urls": ["stun:t.example:3478"]}
    assert ice[1]["urls"] == ["turn:t.example:3478?transport=udp", "turns:t.example:5349"]
    assert ice[1]["username"] == "4600:Al_ice_B"  # expiry:name, the name cleaned of ':'
    want = base64.b64encode(hmac.new(b"s3cret", b"4600:Al_ice_B", hashlib.sha1).digest()).decode()
    assert ice[1]["credential"] == want


def test_clean_ice_servers_keeps_only_what_a_browser_can_use() -> None:
    assert clean_ice_servers(CF_ANSWER["iceServers"]) == CF_ANSWER["iceServers"]
    assert clean_ice_servers({"urls": "stun:x"}) is None  # (the old endpoint's object form)
    assert clean_ice_servers([{"urls": "stun:x:3478"}]) == [{"urls": ["stun:x:3478"]}]
    # TURN without credentials can't allocate: only its STUN survives
    assert clean_ice_servers([{"urls": ["turn:x", "stun:y"]}]) == [{"urls": ["stun:y"]}]
    assert clean_ice_servers([{"urls": ["https://evil", "javascript:x"]}, 3, None]) is None


def test_kinds_and_nothing_set_means_none() -> None:
    async def scenario() -> None:
        assert not Turn(key_id="", key_token="", urls=[], secret="").configured
        assert await Turn(key_id="", key_token="", urls=[], secret="").ice("alice") is None
        stun = Turn(key_id="", key_token="", urls=["stun:stun.example:3478", "turn:t:3478"], secret="")
        assert stun.kind == "stun"  # a TURN URL without the secret is useless
        assert await stun.ice("alice") == [{"urls": ["stun:stun.example:3478"]}]
        assert Turn(key_id="", key_token="", urls=["turn:t:3478"], secret="s").kind == "secret"
        assert Turn(key_id="k", key_token="t", urls=[], secret="").kind == "cloudflare"

    asyncio.run(scenario())


def test_cloudflare_is_asked_once_per_user_while_half_the_ttl_is_left() -> None:
    async def scenario() -> None:
        mint, made = _mint([CF_ANSWER])
        t = Turn(key_id="kid", key_token="tok", urls=[], secret="", ttl=3600, mint=mint)
        assert await t.ice("alice", now=0) == CF_ANSWER["iceServers"]
        assert made == [("kid", "tok", 3600)]
        await t.ice("alice", now=1700)
        assert len(made) == 1  # cached
        await t.ice("bob", now=1700)
        assert len(made) == 2  # per user
        await t.ice("alice", now=1801)
        assert len(made) == 3  # past half its life: a fresh one
        assert "credentials last issued" in t.status(now=1801)

    asyncio.run(scenario())


def test_a_failed_mint_gives_no_ice_and_is_not_retried_for_a_minute() -> None:
    async def scenario() -> None:
        mint, made = _mint([RuntimeError("Cloudflare answered 401"), {"iceServers": "junk"}, CF_ANSWER])
        t = Turn(key_id="kid", key_token="tok", urls=[], secret="", mint=mint)
        assert await t.ice("alice", now=0) is None
        assert "FAILED (Cloudflare answered 401)" in t.status(now=1)
        assert await t.ice("alice", now=30) is None and len(made) == 1  # held off
        assert await t.ice("alice", now=61) is None and len(made) == 2  # a junk answer fails too
        assert await t.ice("alice", now=122) == CF_ANSWER["iceServers"]
        assert "FAILED" not in t.status(now=122)

    asyncio.run(scenario())


async def _start(turn: Turn | None, cfg: Config | None = None) -> tuple[web.AppRunner, str]:
    app = create_app(
        cfg or default_cfg(), scratch_path(), "pw", turn=turn, telemetry_path=scratch_path("telemetry.jsonl")
    )
    runner, base = await serve(app)
    return runner, base


def test_call_ok_carries_each_callers_own_credentials() -> None:
    async def scenario() -> None:
        t = Turn(key_id="", key_token="", urls=["stun:t.example:3478", "turn:t.example:3478"], secret="s3cret")
        runner, base = await _start(t)
        async with websockets.connect(chat_ws(base)) as a, websockets.connect(chat_ws(base)) as b:
            await join(a, "room:group0", "Alice")
            await join(b, "room:group0", "Bob")
            ok_a = await call_join(a, A)
            ok_b = await call_join(b, B)
            # /admin's STUN first, then the environment's (its STUN, its TURN with this caller's credentials)
            assert [s["urls"] for s in ok_a["ice"]] == [[BUILT_IN], ["stun:t.example:3478"], ["turn:t.example:3478"]]
            assert ok_a["ice"][2]["username"].endswith(":Alice")
            assert ok_b["ice"][2]["username"].endswith(":Bob")
            again = await call_join(a, A)  # asking again (a reconnect) gets them too
            assert again["ice"] == ok_a["ice"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_call_ok_without_turn_or_with_a_failing_mint_still_joins() -> None:
    async def scenario() -> None:
        for turn in (None, Turn(key_id="k", key_token="t", urls=[], secret="", mint=_mint([OSError("down")])[0])):
            runner, base = await _start(turn)
            async with websockets.connect(chat_ws(base)) as a:
                await join(a, "room:group0", "Alice")
                ok = await call_join(a, A)
                assert ok["type"] == "call-ok" and ok["ice"] == [{"urls": [BUILT_IN]}]  # a plain install
            await runner.cleanup()

    asyncio.run(scenario())


def test_a_slow_mint_does_not_hold_up_another_callers_join() -> None:
    """Two callers joining one room at once: Cloudflare is asked for both together.

    Not one after the other behind the room's join lock (a mint can take TURN_MINT_TIMEOUT_S).
    """

    async def scenario() -> None:
        asking, both, gate = [], asyncio.Event(), asyncio.Event()

        async def mint(key_id: str, token: str, ttl: int) -> Json:
            asking.append(ttl)
            if len(asking) == 2:
                both.set()
            await gate.wait()
            return CF_ANSWER

        t = Turn(key_id="k", key_token="t", urls=[], secret="", mint=mint)
        runner, base = await _start(t)
        async with websockets.connect(chat_ws(base)) as a, websockets.connect(chat_ws(base)) as b:
            await join(a, "room:group0", "Alice")
            await join(b, "room:group0", "Bob")
            ja = asyncio.ensure_future(call_join(a, A))
            jb = asyncio.ensure_future(call_join(b, B))
            await asyncio.wait_for(both.wait(), 1)  # (serially, the second waits on the first's gate)
            gate.set()
            ok_a, ok_b = await ja, await jb
            assert ok_a["type"] == ok_b["type"] == "call-ok" and len(asking) == 2  # (the joins: from the cache)
            assert any(s.get("username") for s in ok_a["ice"]) and any(s.get("username") for s in ok_b["ice"])
        await runner.cleanup()

    asyncio.run(scenario())


def test_always_use_the_relay_forces_only_when_a_relay_is_handed_out() -> None:
    async def scenario() -> None:
        mine = Turn(key_id="", key_token="", urls=["turn:t.example:3478"], secret="s3cret")
        failing = Turn(key_id="k", key_token="t", urls=[], secret="", mint=_mint([OSError("down")])[0])
        stun_only = Turn(key_id="", key_token="", urls=["stun:s.example:3478"], secret="")
        for turn, force, want in (
            (mine, True, True),
            (mine, False, None),  # off (the default): direct first, the relay a fallback
            (None, True, None),  # no relay: a forced pair could never connect
            (failing, True, None),  # Cloudflare down: this join goes without the relay, so unforced
            (stun_only, True, None),
        ):
            runner, base = await _start(turn, default_cfg() | {"turnForce": force})
            async with websockets.connect(chat_ws(base)) as a:
                await join(a, "room:group0", "Alice")
                ok = await call_join(a, A)
                assert ok.get("relay") is want, (turn and turn.kind, force, ok)
            await runner.cleanup()

    asyncio.run(scenario())


def test_has_relay_needs_a_turn_url_with_credentials() -> None:
    assert calls.has_relay(shared_secret_ice(["turn:t.example:3478"], "s", "a", 600, 0))
    assert calls.has_relay(clean_ice_servers(CF_ANSWER["iceServers"]))
    assert not calls.has_relay([{"urls": [BUILT_IN]}])
    assert not calls.has_relay([{"urls": ["turn:t.example:3478"]}])  # (no credentials: Chrome refuses it)
    assert not calls.has_relay(None) and not calls.has_relay([])


def test_admin_says_how_calls_connect() -> None:
    # (the page shows this line: test_settings.test_a_save_changes_the_relay_and_the_copy_cache_at_once)
    stun_too = Turn(key_id="", key_token="", urls=["stun:s.example:3478"], secret="")
    mine = Turn(key_id="", key_token="", urls=["turn:t.example:3478"], secret="s")
    for turn, stun, wants in (
        (None, [BUILT_IN], ["Callers find each other through %s." % BUILT_IN, "No relay (TURN)"]),
        (None, [], ["No STUN server: calls connect on a tailnet or a LAN only.", "No relay (TURN)"]),
        (stun_too, [BUILT_IN], ["through %s, stun:s.example:3478." % BUILT_IN, "No relay (TURN)"]),
        (mine, [BUILT_IN], ["Relay: your TURN server (turn:t.example:3478)."]),
    ):
        status = calls.ice_status(default_cfg() | {"callStun": stun}, turn)
        assert all(want in status for want in wants), status
    force = default_cfg() | {"turnForce": True}
    assert "Every call goes through it" in calls.ice_status(force, mine)
    assert "no relay to use: calls connect directly" in calls.ice_status(force, None)
    assert "Always use the relay" not in calls.ice_status(default_cfg(), mine)


def test_the_stun_list_is_admins_and_an_empty_one_means_none() -> None:
    async def scenario() -> None:
        for stun, turn, want in (
            ([], None, None),  # emptied in /admin: a tailnet or a LAN only, and no server is contacted
            (["stun:mine.example:3478"], None, [{"urls": ["stun:mine.example:3478"]}]),
            # one the environment also names is handed out once
            (
                ["stun:s.example:3478", BUILT_IN],
                Turn(key_id="", key_token="", urls=["stun:s.example:3478"], secret=""),
                [{"urls": [BUILT_IN]}, {"urls": ["stun:s.example:3478"]}],
            ),
            # (a config.json edited by hand: only stun: URLs leave the server)
            (["turn:x.example", "stun:ok.example", 7, "stun:bad host"], None, [{"urls": ["stun:ok.example"]}]),
        ):
            runner, base = await _start(turn, default_cfg() | {"callStun": cast("list[str]", stun)})
            async with websockets.connect(chat_ws(base)) as a:
                await join(a, "room:group0", "Alice")
                ok = await call_join(a, A)
                assert ok["type"] == "call-ok" and ok.get("ice") == want
            await runner.cleanup()

    asyncio.run(scenario())


def test_client_ip_takes_the_configured_headers_last_entry() -> None:
    app = web.Application()
    app[keys.CONFIG] = default_cfg()

    def ip(headers: Mapping[str, str]) -> str:
        return wire.client_ip(make_mocked_request("GET", "/", headers=headers, app=app))

    assert ip({"X-Forwarded-For": "100.64.0.7"}) == "100.64.0.7"  # tailscale serve
    assert ip({"X-Forwarded-For": "6.6.6.6, 203.0.113.9"}) == "203.0.113.9"  # (the first is the client's word)
    two = CIMultiDict([("X-Forwarded-For", "6.6.6.6"), ("X-Forwarded-For", "203.0.113.9")])
    assert ip(two) == "203.0.113.9"  # (a proxy that adds a line of its own after the client's)
    app[keys.CONFIG]["clientIpHeader"] = "CF-Connecting-IP"  # (/admin > Advanced)
    assert ip({"CF-Connecting-IP": "198.51.100.4", "X-Forwarded-For": "6.6.6.6"}) == "198.51.100.4"
    assert ip({"CF-Connecting-IP": "1.2.3.4\n[forged]"}) == "1.2.3.4[forged]"  # (no line breaks in a log)


def test_admin_says_when_turn_is_withheld() -> None:
    t = Turn(key_id="", key_token="", urls=[], secret="")
    t.withheld = True
    assert "NOT handed out" in t.status() and "Jellyfin sign-in is off" in t.status()


def test_turn_defaults_are_off_and_the_settings_make_the_relay() -> None:
    # a plain install sets none of these: no relay, and the STUN server is /admin's
    cfg = default_cfg()
    assert calls.turn_from_config(cfg) is None and cfg["turnTtlS"] >= 600
    assert Turn().status().startswith("No relay (TURN)")
    assert cfg["callStun"] == [BUILT_IN]
    cfg.update(turnUrls=["turn:t.example:3478"], turnSecret="s3cret", turnTtlS=3600)
    t = calls.turn_from_config(cfg)
    assert t is not None and t.kind == "secret" and t.ttl == 3600 and not t.withheld
    cfg.update(turnKeyId="kid", turnKeyToken="tok")
    t = calls.turn_from_config(cfg)
    assert t is not None and t.kind == "cloudflare"  # (wins over a server of your own)
    # Jellyfin sign-in off: anyone could ask, so no credentials are handed out
    cfg["jellyfinAuth"] = False
    t = calls.turn_from_config(cfg)
    assert t is not None and t.withheld and t.kind is None and "NOT handed out" in t.status()
