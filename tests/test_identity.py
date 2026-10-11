"""Who a chat socket is: the Jellyfin account its access token belongs to (review 2026-10-10 #3).

With identity checking on (production: make_app), the hello must carry the page's Jellyfin token;
the server asks Jellyfin who it is and pins that account name, whatever `user` the hello asserts.
No token, a token Jellyfin rejects, or Jellyfin unreachable: the hello is refused. create_app
without identity_check trusts the hello (every other test relies on that)."""
import asyncio, json, logging
import websockets
from helpers import default_cfg, scratch_path, serve
from watchparty_server import create_app

TOKENS = {"tok-alice-0001": "Alice", "tok-bob-00002": "Bob", "tok-mallory-3": "Mallory"}


def _checker(calls, down=False):
    async def check(token):
        calls.append(token)
        if down:
            return None                     # Jellyfin unreachable
        return TOKENS.get(token, "")        # "" = Jellyfin says the token is no user's
    return check


async def _start(check):
    app = create_app(default_cfg(), scratch_path(), "", identity_check=check)
    runner, base = await serve(app)
    return runner, base.replace("http://", "ws://", 1) + "/ws", app


async def _recv_type(ws, t, timeout=2):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


async def _hello(ws, user, token=None, group="G1"):
    h = {"type": "hello", "groupId": group, "user": user}
    if token is not None:
        h["token"] = token
    await ws.send(json.dumps(h))
    return json.loads(await asyncio.wait_for(ws.recv(), timeout=2))


def test_the_verified_account_name_wins_over_the_asserted_user():
    async def scenario():
        calls = []
        runner, url, _ = await _start(_checker(calls))
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            j = await _hello(a, "Mallory", "tok-alice-0001")
            assert j["type"] == "joined" and j["you"] == "Alice"
            await _hello(b, "Bob", "tok-bob-00002")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            got = await _recv_type(b, "msg")
            assert got["user"] == "Alice"
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_hello_without_a_valid_token_is_refused():
    async def scenario():
        calls = []
        runner, url, app = await _start(_checker(calls))
        for token in (None, "", "tok-unknown-99", "short", "has space in it!", 12345678, ["tok-alice-0001"]):
            async with websockets.connect(url) as a:
                r = await _hello(a, "Alice", token)
                assert r == {"type": "error", "reason": "auth"}, (token, r)
        # malformed tokens never reach Jellyfin; only the well-formed unknown one was asked
        assert calls == ["tok-unknown-99"]
        assert not app["hub"].rooms.get("G1") or not app["hub"].rooms["G1"].clients
        await runner.cleanup()
    asyncio.run(scenario())


def test_jellyfin_down_refuses_and_is_not_cached():
    async def scenario():
        calls = []
        runner, url, _ = await _start(_checker(calls, down=True))
        for _ in range(2):
            async with websockets.connect(url) as a:
                r = await _hello(a, "Alice", "tok-alice-0001")
                assert r == {"type": "error", "reason": "auth-unavailable"}
        assert calls == ["tok-alice-0001", "tok-alice-0001"]     # asked again: no verdict was cached
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_verdict_is_cached_per_token():
    async def scenario():
        calls = []
        runner, url, _ = await _start(_checker(calls))
        for _ in range(3):
            async with websockets.connect(url) as a:
                assert (await _hello(a, "Alice", "tok-alice-0001"))["you"] == "Alice"
        async with websockets.connect(url) as a:
            assert (await _hello(a, "Alice", "tok-unknown-99"))["reason"] == "auth"
        async with websockets.connect(url) as a:
            assert (await _hello(a, "Alice", "tok-unknown-99"))["reason"] == "auth"
        assert calls == ["tok-alice-0001", "tok-unknown-99"]
        await runner.cleanup()
    asyncio.run(scenario())


def test_another_account_cannot_take_over_a_call_slot():
    # The finding: call ids are in every call-state, and a takeover was authorized by the
    # asserted username alone. Now the name is the verified account's.
    async def scenario():
        calls = []
        runner, url, app = await _start(_checker(calls))
        async with websockets.connect(url) as alice, websockets.connect(url) as bob, \
                websockets.connect(url) as mallory:
            await _hello(alice, "Alice", "tok-alice-0001")
            await _hello(bob, "Bob", "tok-bob-00002")
            await _hello(mallory, "Alice", "tok-mallory-3")          # claims to be Alice
            await alice.send(json.dumps({"type": "call-join", "id": "call-alice-01"}))
            await _recv_type(alice, "call-ok")
            await mallory.send(json.dumps({"type": "call-join", "id": "call-alice-01"}))
            r = await _recv_type(mallory, "call-error")
            assert r["reason"] == "id-taken"
            # the slot still routes to Alice
            await bob.send(json.dumps({"type": "call-join", "id": "call-bob-0002"}))
            await _recv_type(bob, "call-ok")
            await bob.send(json.dumps({"type": "rtc", "to": "call-alice-01", "kind": "offer", "data": {"sdp": "v=0"}}))
            got = await _recv_type(alice, "rtc")
            assert got["from"] == "call-bob-0002"
        await runner.cleanup()
    asyncio.run(scenario())


def test_the_token_never_reaches_the_log(caplog):
    async def scenario():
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
    assert "join group=G1 user=Alice" in text        # the records were captured at all
    assert "tok-alice-0001" not in text and "tok-unknown-99" not in text


def test_without_identity_check_the_hello_is_trusted():
    async def scenario():
        app = create_app(default_cfg(), scratch_path(), "")
        runner, base = await serve(app)
        async with websockets.connect(base.replace("http://", "ws://", 1) + "/ws") as a:
            assert (await _hello(a, "Alice"))["you"] == "Alice"
        await runner.cleanup()
    asyncio.run(scenario())
