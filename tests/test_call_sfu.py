"""Calls routed through LiveKit (spec 2026-09-28 §3-4): the room's mode (sfu | mesh) picked by the
first join, the fallbacks to the mesh, the join tokens, the /sfu/* proxy and the admin switch."""
import asyncio, base64, hashlib, hmac, json
import aiohttp
import websockets
from aiohttp import web, WSMsgType
from helpers import default_cfg, scratch_path, serve
from watchparty_server import create_app
from sfu import Sfu, livekit_token
import sfu

A, B, C = "call-aaaa1111", "call-bbbb2222", "call-cccc3333"
KEY, SECRET = "APItest", "s3cret-s3cret-s3cret-s3cret-s3cret"


def _sfu(healthy=True, url="http://127.0.0.1:9"):
    async def h():
        return healthy() if callable(healthy) else healthy
    return Sfu(url=url, key=KEY, secret=SECRET, health=h)


async def _start(sfu_on=True, sfu=None):
    cfg = default_cfg()
    cfg["callSfu"] = sfu_on
    app = create_app(cfg, scratch_path(), "pw", sfu=sfu if sfu is not None else _sfu(),
                     telemetry_path=scratch_path("telemetry.jsonl"))
    runner, base = await serve(app)
    return runner, base, base.replace("http://", "ws://", 1) + "/ws", app


async def _recv_type(ws, t, timeout=2):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


async def _join(ws, group, user):
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
    return await _recv_type(ws, "joined")


async def _call_join(ws, cid, **extra):
    await ws.send(json.dumps(dict({"type": "call-join", "id": cid}, **extra)))
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] in ("call-ok", "call-full", "call-error"):
            return m


async def _state_where(ws, pred):
    st = await _recv_type(ws, "call-state")
    while not pred(st):
        st = await _recv_type(ws, "call-state")
    return st


def _claims(tok):
    head, body, sig = tok.split(".")
    want = base64.urlsafe_b64encode(hmac.new(SECRET.encode(), (head + "." + body).encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
    assert sig == want, "bad signature"
    pad = lambda s: s + "=" * (-len(s) % 4)
    assert json.loads(base64.urlsafe_b64decode(pad(head))) == {"alg": "HS256", "typ": "JWT"}
    return json.loads(base64.urlsafe_b64decode(pad(body)))


def test_token_is_a_signed_livekit_grant():
    c = _claims(livekit_token(KEY, SECRET, A, "Alice", "wp-G", ttl=60, now=1000))
    assert c["iss"] == KEY and c["sub"] == A and c["name"] == "Alice"
    assert c["nbf"] == 990 and c["exp"] == 1060
    assert c["video"] == {"room": "wp-G", "roomJoin": True, "canPublish": True, "canSubscribe": True}


def test_sfu_room_when_switched_on_healthy_and_capable():
    async def scenario():
        runner, _, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            ok = await _call_join(a, A, sfu=True)
            assert ok["mode"] == "sfu" and ok["sfu"]["path"] == "/sfu"
            c = _claims(ok["sfu"]["token"])
            assert c["sub"] == A and c["video"]["room"] == "wp-G"
            ok_b = await _call_join(b, B, sfu=True)
            assert ok_b["mode"] == "sfu" and _claims(ok_b["sfu"]["token"])["sub"] == B
            st = await _state_where(b, lambda s: len(s["members"]) == 2)
            assert st["mode"] == "sfu"
        await runner.cleanup()
    asyncio.run(scenario())


def test_mesh_when_switch_off_unhealthy_unconfigured_or_client_cannot():
    async def scenario():
        for kw, extra in [({"sfu_on": False}, {"sfu": True}),
                          ({"sfu": _sfu(healthy=False)}, {"sfu": True}),
                          ({"sfu": Sfu(url="http://127.0.0.1:9", key="", secret="")}, {"sfu": True}),
                          ({}, {})]:                                      # an old client: no sfu flag
            runner, _, url, _ = await _start(**kw)
            async with websockets.connect(url) as a:
                await _join(a, "G", "Alice")
                ok = await _call_join(a, A, **extra)
                assert ok["mode"] == "mesh" and "sfu" not in ok, (kw, ok)
            await runner.cleanup()
    asyncio.run(scenario())


def test_old_client_joining_an_sfu_room_moves_it_to_the_mesh():
    async def scenario():
        runner, _, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            assert (await _call_join(a, A, sfu=True))["mode"] == "sfu"
            ok = await _call_join(b, B)                                     # mesh-only client
            assert ok["mode"] == "mesh"
            st = await _state_where(a, lambda s: len(s["members"]) == 2)
            assert st["mode"] == "mesh"
            ev = [e for e in app["hub"].calllog.events if e["ev"] == "sfu-fallback"]
            assert ev and ev[-1]["user"] == "Bob"
        await runner.cleanup()
    asyncio.run(scenario())


def test_one_member_reporting_sfu_trouble_moves_the_room_to_the_mesh():
    async def scenario():
        runner, _, url, app = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b, websockets.connect(url) as c:
            for ws, u in ((a, "Alice"), (b, "Bob"), (c, "Carl")):
                await _join(ws, "G", u)
            await _call_join(a, A, sfu=True); await _call_join(b, B, sfu=True)
            await c.send(json.dumps({"type": "call-sfu-fail", "reason": "not a member"}))   # not in the call: ignored
            await b.send(json.dumps({"type": "call-sfu-fail", "reason": "media timeout"}))
            st = await _state_where(a, lambda s: s["mode"] == "mesh")
            assert len(st["members"]) == 2
            ev = [e for e in app["hub"].calllog.events if e["ev"] == "sfu-fallback"]
            assert len(ev) == 1 and ev[0]["user"] == "Bob" and ev[0]["detail"] == "media timeout"
            # a later join into the fallen-back room is mesh, even from a capable client
            assert (await _call_join(c, C, sfu=True))["mode"] == "mesh"
        await runner.cleanup()
    asyncio.run(scenario())


def test_mode_resets_when_the_call_empties():
    async def scenario():
        runner, _, url, _ = await _start()
        async with websockets.connect(url) as a:
            await _join(a, "G", "Alice")
            await _call_join(a, A, sfu=True)
            await a.send(json.dumps({"type": "call-sfu-fail", "reason": "x"}))
            await _state_where(a, lambda s: s["mode"] == "mesh")
            await a.send(json.dumps({"type": "call-leave"}))
            await _state_where(a, lambda s: not s["members"])
            assert (await _call_join(a, A, sfu=True))["mode"] == "sfu"      # a new call starts over
        await runner.cleanup()
    asyncio.run(scenario())


def test_after_a_server_restart_the_rejoining_clients_mode_is_kept():
    async def scenario():
        # the room is empty (fresh server); the client resumes saying which mode it was in
        runner, _, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "H", "Bob")
            assert (await _call_join(a, A, sfu=True, mode="mesh"))["mode"] == "mesh"
            ok = await _call_join(b, B, sfu=True, mode="sfu")
            assert ok["mode"] == "sfu" and _claims(ok["sfu"]["token"])["video"]["room"] == "wp-H"
        await runner.cleanup()
    asyncio.run(scenario())


def test_takeover_by_the_same_client_does_not_flip_or_redecide():
    async def scenario():
        runner, _, url, _ = await _start()
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            await _call_join(a, A, sfu=True); await _call_join(b, B, sfu=True)
        # both sockets closed: grace; Alice's tab reconnects with the same id
        async with websockets.connect(url) as a2:
            await _join(a2, "G", "Alice")
            ok = await _call_join(a2, A, sfu=True, mode="sfu")
            assert ok["mode"] == "sfu"
        await runner.cleanup()
    asyncio.run(scenario())


# ---- /sfu/* proxy ----
async def _fake_livekit():
    """A stand-in LiveKit: GET /rtc/v1/validate echoes the query; /rtc/v1 is a WebSocket echo."""
    async def validate(request):
        return web.Response(text="ok " + request.query.get("access_token", ""))

    async def rtc(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        async for msg in ws:
            if msg.type == WSMsgType.BINARY:
                await ws.send_bytes(b"echo:" + msg.data)
            elif msg.type == WSMsgType.TEXT:
                await ws.send_str("echo:" + msg.data)
        return ws
    app = web.Application()
    app.add_routes([web.get("/rtc/v1/validate", validate), web.get("/rtc/v1", rtc), web.get("/", lambda r: web.Response(text="OK"))])
    return await serve(app)


def test_proxy_passes_http_and_websocket_through_with_the_query():
    async def scenario():
        lk_runner, lk_base = await _fake_livekit()
        runner, base, _, _ = await _start(sfu=Sfu(url=lk_base, key=KEY, secret=SECRET))
        async with aiohttp.ClientSession() as s:
            async with s.get(base + "/sfu/rtc/v1/validate?access_token=T0K") as r:
                assert r.status == 200 and await r.text() == "ok T0K"
                assert r.headers["Access-Control-Allow-Origin"] == "*"
            async with s.ws_connect(base.replace("http", "ws", 1) + "/sfu/rtc/v1?access_token=T0K") as ws:
                await ws.send_bytes(b"\x00\x01protobuf")
                assert (await ws.receive(timeout=2)).data == b"echo:\x00\x01protobuf"
                await ws.send_str("hi")
                assert (await ws.receive(timeout=2)).data == "echo:hi"
            async with s.get(base + "/sfu/a%2F..%2F..%2Fadmin") as r:
                assert r.status == 404
        await runner.cleanup(); await lk_runner.cleanup()
    asyncio.run(scenario())


def test_proxy_is_404_without_livekit_keys_and_healthy_really_asks():
    async def scenario():
        lk_runner, lk_base = await _fake_livekit()
        assert await Sfu(url=lk_base, key=KEY, secret=SECRET).healthy() is True
        assert await Sfu(url="http://127.0.0.1:9", key=KEY, secret=SECRET).healthy() is False
        assert await Sfu(url=lk_base, key="", secret="").healthy() is False
        runner, base, _, _ = await _start(sfu=Sfu(url=lk_base, key="", secret=""))
        async with aiohttp.ClientSession() as s:
            async with s.get(base + "/sfu/rtc/v1/validate") as r:
                assert r.status == 404
        await runner.cleanup(); await lk_runner.cleanup()
    asyncio.run(scenario())


# ---- admin switch ----
def test_call_sfu_config_default_validation_and_admin_keep():
    import config as cfgmod
    assert cfgmod.validate_config({})[0]["callSfu"] is False
    assert cfgmod.validate_config({"callSfu": True})[0]["callSfu"] is True
    assert cfgmod.validate_config({"callSfu": "yes"})[1]

    async def scenario():
        runner, base, _, app = await _start(sfu_on=True)
        auth = aiohttp.BasicAuth("admin", "pw")
        async with aiohttp.ClientSession(auth=auth) as s:
            async with s.get(base + "/admin") as r:
                page = await r.text()
                assert 'id="callSfu"' in page and "checked" in page.split('id="callSfu"')[1][:40]
                assert "LiveKit at" in page
            # a form from before the switch existed omits the key: keep the current value
            async with s.post(base + "/admin", json={"instanceName": "WP", "reactionSet": ["👍"],
                                                    "sevenTv": {"enabled": False, "setIds": ["global"]},
                                                    "historySize": 50}) as r:
                assert r.status == 200
            assert app["config"]["callSfu"] is True
            async with s.post(base + "/admin", json={"instanceName": "WP", "reactionSet": ["👍"],
                                                    "sevenTv": {"enabled": False, "setIds": ["global"]},
                                                    "historySize": 50, "callSfu": False}) as r:
                assert r.status == 200
            assert app["config"]["callSfu"] is False
        await runner.cleanup()
    asyncio.run(scenario())


def test_a_routed_member_asking_again_while_livekit_is_down_moves_the_room_to_the_mesh():
    async def scenario():
        up = {"ok": True}
        runner, _, url, app = await _start(sfu=_sfu(healthy=lambda: up["ok"]))
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G", "Alice"); await _join(b, "G", "Bob")
            await _call_join(a, A, sfu=True); await _call_join(b, B, sfu=True)
            # healthy: asking again just returns a fresh token
            ok = await _call_join(a, A, sfu=True, mode="sfu")
            assert ok["mode"] == "sfu" and ok["sfu"]["token"]
            up["ok"] = False
            ok = await _call_join(a, A, sfu=True, mode="sfu")
            assert ok["mode"] == "mesh" and "sfu" not in ok
            st = await _state_where(b, lambda s: s["mode"] == "mesh")
            assert len(st["members"]) == 2
            ev = [e for e in app["hub"].calllog.events if e["ev"] == "sfu-fallback"]
            assert ev and ev[-1]["detail"] == "LiveKit unreachable"
        await runner.cleanup()
    asyncio.run(scenario())


# ---- review 2026-10-10: proxy failures, the SDK's probe, tokens in logs, the limit race ----
async def _refusing_livekit(status):
    """A LiveKit that refuses the signaling WebSocket the way the real one does (an HTTP error,
    never an upgrade): 401 for a bad token, 404 for an unknown path."""
    async def rtc(request):
        return web.Response(status=status, text="no")
    app = web.Application()
    app.add_routes([web.get("/rtc/v1", rtc), web.get("/", lambda r: web.Response(text="OK"))])
    return await serve(app)


def test_proxy_answers_an_upstream_refusal_with_its_status_not_a_clean_close():
    # Upgrading the browser first turned LiveKit's 401/404 into a successful handshake and a
    # close 1000, so the SDK never saw NotAllowed (and never fell back from /rtc/v1 to /rtc).
    async def scenario():
        for status in (401, 404):
            lk_runner, lk_base = await _refusing_livekit(status)
            runner, base, _, _ = await _start(sfu=Sfu(url=lk_base, key=KEY, secret=SECRET))
            async with aiohttp.ClientSession() as s:
                try:
                    async with s.ws_connect(base.replace("http", "ws", 1) + "/sfu/rtc/v1?access_token=T0K"):
                        raise AssertionError("the browser side was upgraded")
                except aiohttp.WSServerHandshakeError as e:
                    assert e.status == status
            await runner.cleanup(); await lk_runner.cleanup()
    asyncio.run(scenario())


def test_proxy_gives_up_on_a_livekit_that_never_answers(monkeypatch):
    import watchparty_server as wps
    monkeypatch.setattr(sfu, "SFU_HANDSHAKE_TIMEOUT_S", 0.5)

    async def scenario():
        async def hang(reader, writer):
            await asyncio.sleep(30)
        srv = await asyncio.start_server(hang, "127.0.0.1", 0)
        port = srv.sockets[0].getsockname()[1]
        runner, base, _, _ = await _start(sfu=Sfu(url="http://127.0.0.1:%d" % port, key=KEY, secret=SECRET))
        loop = asyncio.get_running_loop()
        t0 = loop.time()
        async with aiohttp.ClientSession() as s:
            try:
                async with s.ws_connect(base.replace("http", "ws", 1) + "/sfu/rtc/v1?access_token=T0K",
                                        timeout=aiohttp.ClientWSTimeout(ws_receive=10)):
                    raise AssertionError("the browser side was upgraded")
            except aiohttp.WSServerHandshakeError as e:
                assert e.status == 504
        assert loop.time() - t0 < 5
        srv.close()
        await runner.cleanup()
    asyncio.run(scenario())


def test_head_on_the_sfu_root_answers_the_sdks_online_probe():
    # livekit-client HEADs the signaling URL's http form (/sfu) to decide "back online" before a
    # fast reconnect; a 404 there meant it never tried one.
    async def scenario():
        runner, base, _, _ = await _start(sfu=Sfu(url="http://127.0.0.1:9", key=KEY, secret=SECRET))
        async with aiohttp.ClientSession() as s:
            async with s.head(base + "/sfu") as r:
                assert r.status == 200 and r.headers["Access-Control-Allow-Origin"] == "*"
        await runner.cleanup()
        runner, base, _, _ = await _start(sfu=Sfu(url="http://127.0.0.1:9", key="", secret=""))
        async with aiohttp.ClientSession() as s:
            async with s.head(base + "/sfu") as r:
                assert r.status == 404
        await runner.cleanup()
    asyncio.run(scenario())


def test_livekit_tokens_never_reach_the_log(caplog):
    import logging
    async def scenario():
        lk_runner, lk_base = await _refusing_livekit(401)
        runner, base, _, _ = await _start(sfu=Sfu(url=lk_base, key=KEY, secret=SECRET))
        with caplog.at_level(logging.INFO):
            async with aiohttp.ClientSession() as s:
                async with s.get(base + "/sfu/rtc/v1/validate?access_token=SECRETJWT.abc.def") as r:
                    await r.read()
                try:
                    async with s.ws_connect(base.replace("http", "ws", 1) + "/sfu/rtc/v1?access_token=SECRETJWT.abc.def"):
                        pass
                except aiohttp.WSServerHandshakeError:
                    pass
            await asyncio.sleep(0.1)
        await runner.cleanup(); await lk_runner.cleanup()
    asyncio.run(scenario())
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "/sfu/rtc/v1" in text                  # the access log lines were captured at all
    assert "SECRETJWT" not in text


def test_simultaneous_first_joins_cannot_exceed_the_limit():
    # The limit was checked before the (awaited) LiveKit health probe a first join makes, so joins
    # racing into an empty routed call all passed it.
    async def scenario():
        async def slow_health():
            await asyncio.sleep(0.3)
            return True
        cfg = default_cfg()
        cfg["callSfu"] = True
        cfg["callMaxMembers"] = 2
        app = create_app(cfg, scratch_path(), "pw", sfu=Sfu(url="http://127.0.0.1:9", key=KEY, secret=SECRET,
                                                               health=slow_health),
                         telemetry_path=scratch_path("telemetry.jsonl"))
        runner, base = await serve(app)
        url = base.replace("http://", "ws://", 1) + "/ws"
        async with websockets.connect(url) as a, websockets.connect(url) as b, websockets.connect(url) as c:
            for ws, u in ((a, "Alice"), (b, "Bob"), (c, "Cara")):
                await _join(ws, "G", u)
            got = await asyncio.gather(_call_join(a, A, sfu=True), _call_join(b, B, sfu=True),
                                       _call_join(c, C, sfu=True))
            kinds = sorted(m["type"] for m in got)
            assert kinds == ["call-full", "call-ok", "call-ok"], kinds
            assert len(app["hub"].rooms["G"].call) == 2
        await runner.cleanup()
    asyncio.run(scenario())
