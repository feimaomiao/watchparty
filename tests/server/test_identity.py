"""Who a chat socket is: the Jellyfin account its access token belongs to (review 2026-10-10 #3).

With identity checking on (production: make_app), the hello must carry the page's Jellyfin token;
the server asks Jellyfin who it is and pins that account name, whatever `user` the hello asserts.
No token, a token Jellyfin rejects, or Jellyfin unreachable: the hello is refused. create_app
without identity_check trusts the hello (every other test relies on that).
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import TYPE_CHECKING

import aiohttp
import pytest
import websockets
from aiohttp import web
from helpers import chat_ws, default_cfg, scratch_path, serve
from helpers import recv_type as _recv_type

from watchparty import keys
from watchparty.app import create_app
from watchparty.messages import CallErrorOut, CallOkOut, ErrorOut, JoinedOut, MsgOut, RtcOut

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

    from watchparty.identity import Whoami

TOKENS = {"tok-alice-0001": "Alice", "tok-bob-00002": "Bob", "tok-mallory-3": "Mallory"}


def _checker(calls: list[str], down: bool = False) -> Whoami:
    async def check(token: str) -> str | None:
        calls.append(token)
        if down:
            return None  # Jellyfin unreachable
        return TOKENS.get(token, "")  # "" = Jellyfin says the token is no user's

    return check


async def _start(check: Whoami) -> tuple[web.AppRunner, str, web.Application]:
    app = create_app(default_cfg(), scratch_path(), "", identity_check=check)
    runner, base = await serve(app)
    return runner, chat_ws(base), app


async def _hello(
    ws: ClientConnection, user: str, token: object = None, group: str = "room:group1"
) -> JoinedOut | ErrorOut:
    h: dict[str, object] = {"type": "hello", "groupId": group, "user": user}
    if token is not None:
        h["token"] = token
    await ws.send(json.dumps(h))
    return json.loads(await asyncio.wait_for(ws.recv(), timeout=2))


def test_the_verified_account_name_wins_over_the_asserted_user() -> None:
    async def scenario() -> None:
        calls = []
        runner, url, _ = await _start(_checker(calls))
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            j = await _hello(a, "Mallory", "tok-alice-0001")
            assert j["type"] == "joined" and j["you"] == "Alice"
            await _hello(b, "Bob", "tok-bob-00002")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            got = await _recv_type(b, MsgOut)
            assert got["user"] == "Alice"
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_hello_without_a_valid_token_is_refused() -> None:
    async def scenario() -> None:
        calls = []
        runner, url, app = await _start(_checker(calls))
        for token in (None, "", "tok-unknown-99", "short", "has space in it!", 12345678, ["tok-alice-0001"]):
            async with websockets.connect(url) as a:
                r = await _hello(a, "Alice", token)
                assert r == {"type": "error", "reason": "auth"}, (token, r)
        # malformed tokens never reach Jellyfin; only the well-formed unknown one was asked
        assert calls == ["tok-unknown-99"]
        assert not app[keys.HUB].rooms.get("room:group1") or not app[keys.HUB].rooms["room:group1"].clients
        await runner.cleanup()

    asyncio.run(scenario())


def test_jellyfin_down_refuses_and_is_not_cached() -> None:
    async def scenario() -> None:
        calls = []
        runner, url, _ = await _start(_checker(calls, down=True))
        for _ in range(2):
            async with websockets.connect(url) as a:
                r = await _hello(a, "Alice", "tok-alice-0001")
                assert r == {"type": "error", "reason": "auth-unavailable"}
        assert calls == ["tok-alice-0001", "tok-alice-0001"]  # asked again: no verdict was cached
        await runner.cleanup()

    asyncio.run(scenario())


def test_a_verdict_is_cached_per_token() -> None:
    async def scenario() -> None:
        calls = []
        runner, url, _ = await _start(_checker(calls))
        for _ in range(3):
            async with websockets.connect(url) as a:
                j = await _hello(a, "Alice", "tok-alice-0001")
                assert j["type"] == "joined" and j["you"] == "Alice"
        async with websockets.connect(url) as a:
            j = await _hello(a, "Alice", "tok-unknown-99")
            assert j["type"] == "error" and j["reason"] == "auth"
        async with websockets.connect(url) as a:
            j = await _hello(a, "Alice", "tok-unknown-99")
            assert j["type"] == "error" and j["reason"] == "auth"
        assert calls == ["tok-alice-0001", "tok-unknown-99"]
        await runner.cleanup()

    asyncio.run(scenario())


def test_another_account_cannot_take_over_a_call_slot() -> None:
    # The finding: call ids are in every call-state, and a takeover was authorized by the
    # asserted username alone. Now the name is the verified account's.
    async def scenario() -> None:
        calls = []
        runner, url, app = await _start(_checker(calls))
        async with websockets.connect(url) as alice, websockets.connect(url) as bob, websockets.connect(url) as mallory:
            await _hello(alice, "Alice", "tok-alice-0001")
            await _hello(bob, "Bob", "tok-bob-00002")
            await _hello(mallory, "Alice", "tok-mallory-3")  # claims to be Alice
            await alice.send(json.dumps({"type": "call-join", "id": "call-alice-01"}))
            await _recv_type(alice, CallOkOut)
            await mallory.send(json.dumps({"type": "call-join", "id": "call-alice-01"}))
            r = await _recv_type(mallory, CallErrorOut)
            assert r["reason"] == "id-taken"
            # the slot still routes to Alice
            await bob.send(json.dumps({"type": "call-join", "id": "call-bob-0002"}))
            await _recv_type(bob, CallOkOut)
            await bob.send(json.dumps({"type": "rtc", "to": "call-alice-01", "kind": "offer", "data": {"sdp": "v=0"}}))
            got = await _recv_type(alice, RtcOut)
            assert got["from"] == "call-bob-0002"
        await runner.cleanup()

    asyncio.run(scenario())


def test_the_token_never_reaches_the_log(caplog: pytest.LogCaptureFixture) -> None:
    async def scenario() -> None:
        calls = []
        runner, url, _ = await _start(_checker(calls))
        with caplog.at_level(logging.DEBUG):
            async with websockets.connect(url) as a:
                await _hello(a, "Alice", "tok-alice-0001")
            async with websockets.connect(url) as a:
                await _hello(a, "Alice", "tok-unknown-99")
            await asyncio.sleep(0.1)
        await runner.cleanup()

    asyncio.run(scenario())
    # the server's loggers (the test's own websockets client logs its frames at DEBUG)
    text = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith(("watchparty", "aiohttp")))
    assert "join group=room:group1 user=Alice" in text  # the records were captured at all
    assert "tok-alice-0001" not in text and "tok-unknown-99" not in text


def test_callers_asking_about_one_token_at_once_share_one_question() -> None:
    from watchparty.identity import Identity

    async def scenario() -> None:
        calls, gate = [], asyncio.Event()

        async def check(token: str) -> str:
            calls.append(token)
            await gate.wait()
            return TOKENS.get(token, "")

        ident = Identity(check)
        waiting = [asyncio.ensure_future(ident.whoami("tok-alice-0001")) for _ in range(5)]
        other = asyncio.ensure_future(ident.whoami("tok-bob-00002"))
        await asyncio.sleep(0)
        waiting[0].cancel()  # one caller gone: the question goes on for the others
        gate.set()
        assert [await w for w in waiting[1:]] == ["Alice"] * 4 and await other == "Bob"
        assert sorted(calls) == ["tok-alice-0001", "tok-bob-00002"] and not ident._pending
        assert await ident.whoami("tok-alice-0001") == "Alice" and len(calls) == 2  # (cached)

        # forgotten while being asked (Jellyfin moved): the answer reaches its caller, but isn't kept
        gate.clear()
        late = asyncio.ensure_future(ident.whoami("tok-mallory-3"))
        while "tok-mallory-3" not in calls:  # (asked of Jellyfin, and waiting on it)
            await asyncio.sleep(0)
        ident.forget()
        gate.set()
        assert await late == "Mallory"
        assert not ident._cache and not ident._pending

        # a check that raises: every waiter hears it, and nothing is left pending
        async def broken(token: str) -> None:
            await asyncio.sleep(0)
            raise RuntimeError("boom")

        ident.check = broken
        got = await asyncio.gather(*(ident.whoami("tok-bob-00002") for _ in range(3)), return_exceptions=True)
        assert all(isinstance(g, RuntimeError) for g in got) and not ident._pending

    asyncio.run(scenario())


def test_the_room_list_asks_jellyfin_once_per_token_for_name_and_admin(monkeypatch: pytest.MonkeyPatch) -> None:
    """/Users/Me says who a token is and whether they are an administrator in one answer.

    The room list's admin link costs no second question.
    """
    from watchparty import identity

    async def scenario() -> None:
        hits = []
        answers = {
            "tok-admin-0001": (200, {"Name": "Ann", "Policy": {"IsAdministrator": True}}),
            "tok-viewer-002": (200, {"Name": "Vic", "Policy": {}}),
        }

        async def me(request: web.Request) -> web.Response:
            tok = request.headers.get("Authorization", "").removeprefix('MediaBrowser Token="').rstrip('"')
            hits.append(tok)
            status, body = answers.get(tok, (401, None))
            return web.json_response(body, status=status) if body is not None else web.Response(status=status)

        jf = web.Application()
        jf.router.add_get("/Users/Me", me)
        jf_runner, jf_base = await serve(jf)
        monkeypatch.setattr(identity, "JELLYFIN_URL", jf_base)
        app = create_app(default_cfg(), scratch_path(), "", identity_check=identity.jellyfin_whoami)
        runner, base = await serve(app)
        async with aiohttp.ClientSession() as s:
            for tok, admin in (("tok-admin-0001", True), ("tok-viewer-002", False)):
                for _ in range(2):
                    r = await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": tok})
                    assert r.status == 200 and (await r.json())["admin"] is admin
                assert hits.count(tok) == 1, hits
            r = await s.get(base + "/rooms.json", headers={"X-Jellyfin-Token": "tok-nobody-03"})
            assert r.status == 401
        # a definite no is kept as long as a yes; a "can't say" never is
        assert identity.ADMIN_CACHE_BAD_S == identity.ADMIN_CACHE_OK_S == 60
        await runner.cleanup()
        await jf_runner.cleanup()

    asyncio.run(scenario())


def test_jellyfin_questions_share_one_session_while_the_app_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    from watchparty import identity

    async def scenario() -> None:
        async def info(request: web.Request) -> web.Response:
            return web.json_response({"Id": "abc", "ServerName": "JF", "Version": "10"})

        jf = web.Application()
        jf.router.add_get("/System/Info/Public", info)
        jf_runner, jf_base = await serve(jf)
        cfg = default_cfg()
        cfg["jellyfinServerUrl"] = jf_base
        finder = identity.JellyfinFinder(cfg)
        keep = identity.JELLYFIN_URL
        try:
            app = create_app(cfg, scratch_path(), "", jellyfin_finder=finder)
            runner, _ = await serve(app)
            session = identity.SESSION
            assert session is not None and not session.closed and finder.state["url"] == jf_base
            got = await identity.jellyfin_public_info(jf_base)
            assert got is not None and got["name"] == "JF"
            await runner.cleanup()
            assert identity.SESSION is None and session.closed
            # with none open, each question opens its own
            got = await identity.jellyfin_public_info(jf_base)
            assert got is not None and got["id"] == "abc"
        finally:
            identity.JELLYFIN_URL = keep
            await jf_runner.cleanup()

    asyncio.run(scenario())
