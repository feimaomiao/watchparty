# local-copy.js (party copies) is loaded by the overlay from the watchparty origin like call.js;
# the server serves web/ from an allowlist and every browser test loads it some other way, so
# only this test notices a 404.
import asyncio
import aiohttp
from helpers import default_cfg, scratch_path, serve
from watchparty_server import create_app


def test_local_copy_js_is_served_like_the_other_overlay_assets():
    async def scenario():
        runner, base = await serve(create_app(default_cfg(), scratch_path(), ""))
        async with aiohttp.ClientSession() as s:
            r = await s.get(base + "/local-copy.js")
            assert r.status == 200
            assert "no-cache" in r.headers.get("Cache-Control", "")
            assert r.headers.get("Access-Control-Allow-Origin") == "*"
            assert "__wpLcStarted" in await r.text()
        await runner.cleanup()
    asyncio.run(scenario())
