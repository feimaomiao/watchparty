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

HOST = "127.0.0.1"
PORT, SHELLS_PORT = int(os.environ["WP_E2E_PORT"]), int(os.environ["WP_E2E_SHELLS_PORT"])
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


async def to_shell(req: web.Request) -> NoReturn:
    raise web.HTTPFound("http://%s:%d/e2e?%s" % (req.url.host, PORT, req.query_string))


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
    tel = os.environ.get("WP_E2E_TEL") or os.path.join(d, "telemetry.jsonl")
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
            "callStun": [],
            "relayProbe": os.environ.get("WP_E2E_PROBE") == "1",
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
