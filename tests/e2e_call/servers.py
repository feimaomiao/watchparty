"""Servers for e2e_call.js: the REAL watchparty app on 127.0.0.1:8797 (fresh temp config), or with the
argument "shells", a stand-in Jellyfin origin on :8810 whose pages load the overlay cross-origin."""

import sys
import tempfile
import os
import asyncio
import json

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from aiohttp import web
from watchparty import config as c
from watchparty.app import create_app
from watchparty.call import calls
from watchparty.identity import jellyfin_whoami
from watchparty.media import copies

# :8797 = the real watchparty app. :8810 = a stand-in "Jellyfin" origin serving shell pages
# (cross-origin to :8797, like production), with argv "shells" (run as its OWN process, so killing the app keeps the page origin up).
# WP_E2E_HOST=0.0.0.0 lets a browser on another machine join (relay_bench.js); default loopback.
HOST = os.environ.get("WP_E2E_HOST", "127.0.0.1")
SHELL = """<!doctype html><html><head><meta charset="utf-8"><title>e2e %(u)s</title></head><body style="margin:0;background:#222">
<video id="movie" muted></video>
<script>
  window.ApiClient = { _currentUser: { Name: %(uj)s }, getUrl: function (p) { return '/' + p; },
    accessToken: function () { return 'e2etok-' + %(uj)s; },
    getJSON: function () { return Promise.resolve([{ GroupId: 'e2e-group', Participants: ['Alice', 'Bob', 'Cara', 'Dan', 'Eve'] }]); } };
  // the app lives on the same host as this page (127.0.0.1 locally; the laptop's address when a
  // browser on another machine loads it — relay_bench.js)
  window.__WATCHPARTY_BASE = 'http://' + location.hostname + ':8797';
  var s = document.createElement('script'); s.src = window.__WATCHPARTY_BASE + '/chat-overlay.js'; document.head.appendChild(s);
</script></body></html>"""


async def shell(req):
    u = req.query.get("u", "guest")
    return web.Response(text=SHELL % {"u": u, "uj": json.dumps(u)}, content_type="text/html")


# The hello's Jellyfin token, checked the production way (identity_check) by a stand-in for
# Jellyfin's /Users/Me: each shell page's token is "e2etok-<its user>".
# WP_E2E_JF_AUTH=1 (localcopy.js): any other token is asked of the REAL Jellyfin at
# WATCHPARTY_JELLYFIN_URL (the throwaway), like production.
async def whoami(token):
    if token.startswith("e2etok-"):
        return token[len("e2etok-") :]
    return await jellyfin_whoami(token) if os.environ.get("WP_E2E_JF_AUTH") == "1" else ""


async def main():
    d = tempfile.mkdtemp()
    if "shells" in sys.argv:
        a2 = web.Application()
        a2.router.add_get("/", shell)
        r2 = web.AppRunner(a2)
        await r2.setup()
        await web.TCPSite(r2, HOST, 8810).start()
        await asyncio.Event().wait()
    # admin on (password WP_E2E_ADMIN, default "e2e") so the test can read /admin/calls.json; a
    # telemetry file that outlives a restart (WP_E2E_TEL) so the rebuilt history can be checked
    tel = os.environ.get("WP_E2E_TEL") or os.path.join(d, "telemetry.jsonl")
    # WP_E2E_PROBE=1: the relay probe on (relayprobe.py; e2e_call.js then checks its numbers arrive)
    # WP_E2E_COPIES=1: party copies allowed (tests/e2e_syncplay/localcopy.js)
    # WP_E2E_COPY_CACHE=1: the copy cache on (in this run's temp dir; no disk reserve: a laptop)
    # WP_E2E_TURN=1: direct calls get STUN/TURN from the server (calls.Turn, shared secret). Default
    # URL = a closed local port: the call must still connect over its own addresses. Point
    # WP_E2E_TURN_URLS / WP_E2E_TURN_SECRET at a real coturn (use-auth-secret) to see it relay.
    turn = None
    if os.environ.get("WP_E2E_TURN") == "1":
        turn = calls.Turn(
            key_id="",
            key_token="",
            urls=os.environ.get("WP_E2E_TURN_URLS", "turn:127.0.0.1:3479"),
            secret=os.environ.get("WP_E2E_TURN_SECRET", "e2e-secret"),
        )
    cache = os.environ.get("WP_E2E_COPY_CACHE") == "1"
    if cache:
        copies.COPY_CACHE_RESERVE = 0
    r1 = web.AppRunner(
        create_app(
            c.validate_config(
                {
                    # no STUN: the test's browsers are on one machine, and it must not need the internet
                    "callStun": [],
                    "relayProbe": os.environ.get("WP_E2E_PROBE") == "1",
                    "partyCopies": os.environ.get("WP_E2E_COPIES") == "1",
                }
            )[0],
            os.path.join(d, "config.json"),
            os.environ.get("WP_E2E_ADMIN", "e2e"),
            telemetry_path=tel,
            identity_check=whoami,
            turn=turn,
            copy_cache_dir=os.path.join(d, "copies") if cache else None,
            copy_cache_bytes=5e9 if cache else None,
        )
    )
    await r1.setup()
    await web.TCPSite(r1, HOST, 8797).start()
    await asyncio.Event().wait()


asyncio.run(main())
