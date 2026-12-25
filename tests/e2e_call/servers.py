"""Servers for e2e_call.js: the REAL watchparty app on 127.0.0.1:$WP_E2E_PORT (fresh temp config).

Plus a stand-in party room page at its /e2e that loads the app's overlay (no player of their own); with the
argument "shells", :$WP_E2E_SHELLS_PORT, the address the scripts open, which sends each browser on to that page.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from typing import NoReturn

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
from aiohttp import web

from watchparty import config as c
from watchparty.app import create_app
from watchparty.call import calls

# WP_E2E_PORT = the real watchparty app, which also serves /e2e: shell pages, each a party room page as far as the
# overlay can tell (window.__wpHost, the contract web/src/room/page/page-host.ts keeps), all in one room, on the app's
# own origin as a room is (the app sends no CORS headers: the overlay's /config.json, call.js's RNNoise worklet
# and wasm). WP_E2E_SHELLS_PORT, argv "shells", is its OWN process that only redirects there: a page already open
# survives the app being killed (the overlay reconnects to the restarted app).
HOST = "127.0.0.1"
PORT, SHELLS_PORT = int(os.environ["WP_E2E_PORT"]), int(os.environ["WP_E2E_SHELLS_PORT"])  # addresses.js
SHELL = """<!doctype html><html><head><meta charset="utf-8"><title>e2e %(u)s</title><link rel="stylesheet" href="/ui-base.css">
<link rel="stylesheet" href="/e2e.css"></head><body>
<video id="movie" muted></video>
<aside id="wp-settings" hidden>
<button id="wp-settings-close" type="button">Close</button><div id="wp-set-overlay"></div></aside>
<script src="/ui-base.js"></script>
<script>
  window.__WATCHPARTY_BASE = location.origin;   // the app serves this page
  var U = %(uj)s, movie = document.getElementById('movie');
  // the room's Settings sheet (web/src/home/side.tsx), as much of it as the overlay sees: a slot for its parts, opened
  // at one (the dock's gear) with its wp-settings event, closed by its Close
  function sheet(up, part) {
    document.getElementById('wp-settings').hidden = !up;
    document.body.classList.toggle('wp-settings-open', up);
    var at = up && part && document.getElementById('wp-set-' + part);
    if (at) at.scrollIntoView();
    window.dispatchEvent(new CustomEvent('wp-settings', { detail: { open: up } }));
  }
  document.getElementById('wp-settings-close').onclick = function () { sheet(false); };
  window.__wpHost = {
    group: function () { return 'room:e2egroup'; },
    user: function () { return U; },
    token: function () { return 'e2etok-' + U; },  // whoami below
    // the overlay's own socket to the app (room.js hands it a channel on the room's socket instead)
    socket: function () { return new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws'); },
    nowItem: function () { return null; },
    config: function () { return fetch('/config.json').then(function (r) { return r.json(); }); },
    deviceId: function () { return 'e2e-' + U; },
    streamOnly: function () { return false; },
    source: function () { return null; },
    callSlot: function () { return null; },
    infoUp: function () { return false; },
    picture: function () { return null; },
    pause: function () { movie.pause(); },  // pure call's pause (a room's goes through its timeline)
    settingsSlot: function () { return document.getElementById('wp-set-overlay'); },
    openSettings: function (part) { sheet(true, part); },
    settingsChanged: function () {}
  };
  var s = document.createElement('script'); s.src = '/chat-overlay.js'; document.head.appendChild(s);
</script></body></html>"""


async def shell(req: web.Request) -> web.Response:
    u = req.query.get("u", "guest")
    return web.Response(text=SHELL % {"u": u, "uj": json.dumps(u)}, content_type="text/html")


async def style(req: web.Request) -> web.FileResponse:
    return web.FileResponse(os.path.join(os.path.dirname(os.path.abspath(__file__)), "e2e.css"))


# SHELLS_PORT/?u=X -> the app's /e2e?u=X, on the host the browser asked for
async def to_shell(req: web.Request) -> NoReturn:
    raise web.HTTPFound("http://%s:%d/e2e?%s" % (req.url.host, PORT, req.query_string))


# The hello's Jellyfin token, checked the production way (identity_check) by a stand-in for
# Jellyfin's /Users/Me: each shell page's token is "e2etok-<its user>".
async def whoami(token: str) -> str:
    return token[len("e2etok-") :] if token.startswith("e2etok-") else ""


async def main() -> None:
    d = tempfile.mkdtemp()
    if "shells" in sys.argv:
        a2 = web.Application()
        a2.router.add_get("/", to_shell)
        r2 = web.AppRunner(a2)
        await r2.setup()
        await web.TCPSite(r2, HOST, SHELLS_PORT).start()
        await asyncio.Event().wait()
    # admin on (password WP_E2E_ADMIN, default "e2e") so the test can read /admin/calls.json; a
    # telemetry file that outlives a restart (WP_E2E_TEL) so the rebuilt history can be checked
    tel = os.environ.get("WP_E2E_TEL") or os.path.join(d, "telemetry.jsonl")
    # WP_E2E_PROBE=1: the relay probe on (relayprobe.py; e2e_call.js then checks its numbers arrive)
    # WP_E2E_TURN=1: direct calls get STUN/TURN from the server (calls.Turn, shared secret). Default
    # URL = a closed local port: the call must still connect over its own addresses. Point
    # WP_E2E_TURN_URLS / WP_E2E_TURN_SECRET at a real coturn (use-auth-secret) to see it relay.
    turn = None
    if os.environ.get("WP_E2E_TURN") == "1":
        turn = calls.Turn(
            key_id="",
            key_token="",
            urls=os.environ.get("WP_E2E_TURN_URLS", "turn:127.0.0.1:3479").split(","),
            secret=os.environ.get("WP_E2E_TURN_SECRET", "e2e-secret"),
        )
    cfg, why = c.validate_config(
        {
            # no STUN: the test's browsers are on one machine, and it must not need the internet
            "callStun": [],
            "relayProbe": os.environ.get("WP_E2E_PROBE") == "1",
            # WP_E2E_TURN_FORCE=1: "Always use the relay" (call-ok relay; e2e_call.js checks the pairs)
            "turnForce": os.environ.get("WP_E2E_TURN_FORCE") == "1",
            "partyCopies": False,
        }
    )
    assert cfg is not None, why
    app = create_app(
        cfg,
        os.path.join(d, "config.json"),
        os.environ.get("WP_E2E_ADMIN", "e2e"),
        telemetry_path=tel,
        identity_check=whoami,
        turn=turn,
    )
    app.router.add_get("/e2e", shell)
    app.router.add_get("/e2e.css", style)
    r1 = web.AppRunner(app)
    await r1.setup()
    await web.TCPSite(r1, HOST, PORT).start()
    await asyncio.Event().wait()


asyncio.run(main())
