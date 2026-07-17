import asyncio, base64, json, os, tempfile, urllib.request, urllib.error
from aiohttp import web
import config as cfgmod
from watchparty_server import create_app

def _serve(admin_pw, cfg=None, cfgpath=None):
    cfg = cfg if cfg is not None else cfgmod.validate_config({})[0]
    app = create_app(cfg, cfgpath or "/tmp/wp-admin-test.json", admin_pw)
    runner = web.AppRunner(app)
    return app, runner

async def _start(runner):
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    return "http://127.0.0.1:%d" % runner.addresses[0][1]

def _get(url, pw=None):
    req = urllib.request.Request(url)
    if pw is not None:
        req.add_header("Authorization", "Basic " + base64.b64encode(("admin:" + pw).encode()).decode())
    try:
        r = urllib.request.urlopen(req)
        return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()

def _post(url, payload, pw=None, content_type="application/json"):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method="POST")
    req.add_header("Content-Type", content_type)
    if pw is not None:
        req.add_header("Authorization", "Basic " + base64.b64encode(("admin:" + pw).encode()).decode())
    try:
        r = urllib.request.urlopen(req)
        return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()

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
            good = await loop.run_in_executor(None, lambda: _post(base + "/admin", {"instanceName": "Friday", "historySize": 25}, "pw"))
            assert good[0] == 200
            with open(p) as _f:
                assert json.load(_f)["instanceName"] == "Friday"
            assert app["config"]["historySize"] == 25     # live applied
            pub = json.loads((await loop.run_in_executor(None, lambda: _get(base + "/config.json")))[1])
            assert pub["instanceName"] == "Friday"
            await runner.cleanup()
    asyncio.run(scenario())

def test_admin_post_rejects_non_json_content_type():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            code, body = await loop.run_in_executor(
                None, lambda: _post(base + "/admin", {"instanceName": "Friday"}, "pw", content_type="text/plain"))
            assert code == 415
            assert not os.path.exists(p)   # config untouched
            await runner.cleanup()
    asyncio.run(scenario())

def test_refresh_emotes_bumps_rev_and_persists():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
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
    async def noauth():
        _, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        assert (await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {})))[0] == 401
        await runner.cleanup()
    asyncio.run(noauth())

def test_admin_form_has_setids_and_refresh():
    async def scenario():
        _, runner = _serve(admin_pw="pw")
        base = await _start(runner)
        loop = asyncio.get_running_loop()
        code, body = await loop.run_in_executor(None, lambda: _get(base + "/admin", "pw"))
        assert code == 200
        assert 'id="sevenSetIds"' in body and 'id="refreshEmotes"' in body
        assert 'id="sevenIncludeGlobal"' not in body   # legacy control removed
        await runner.cleanup()
    asyncio.run(scenario())

def test_config_save_preserves_emoterev_and_applies_setids():
    async def scenario():
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "config.json")
            app, runner = _serve(admin_pw="pw", cfgpath=p)
            base = await _start(runner)
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, lambda: _post(base + "/admin/refresh-emotes", {}, "pw"))  # rev -> 1
            await loop.run_in_executor(None, lambda: _post(base + "/admin",
                {"instanceName": "X", "sevenTv": {"enabled": True, "setIds": ["setA", "global"]}}, "pw"))
            assert app["config"]["emoteRev"] == 1                          # preserved, not reset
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
        assert "aaa\nbbb" in body   # newline-joined inside the textarea
        await runner.cleanup()
    asyncio.run(scenario())
