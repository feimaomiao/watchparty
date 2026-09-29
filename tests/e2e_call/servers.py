"""Servers for e2e_call.js: the REAL watchparty app on 127.0.0.1:8797 (fresh temp config), or with the
argument "shells", a stand-in Jellyfin origin on :8810 whose pages load the overlay cross-origin."""
import sys, tempfile, os, asyncio, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
from aiohttp import web
import config as c
from watchparty_server import create_app
# :8797 = the real watchparty app. :8810 = a stand-in "Jellyfin" origin serving shell pages
# (cross-origin to :8797, like production), with argv "shells" (run as its OWN process, so killing the app keeps the page origin up).
SHELL = """<!doctype html><html><head><meta charset="utf-8"><title>e2e %(u)s</title></head><body style="margin:0;background:#222">
<video id="movie" muted></video>
<script>
  window.ApiClient = { _currentUser: { Name: %(uj)s }, getUrl: function (p) { return '/' + p; },
    getJSON: function () { return Promise.resolve([{ GroupId: 'e2e-group', Participants: ['Alice', 'Bob', 'Cara'] }]); } };
  window.__WATCHPARTY_BASE = 'http://127.0.0.1:8797';
  var s = document.createElement('script'); s.src = 'http://127.0.0.1:8797/chat-overlay.js'; document.head.appendChild(s);
</script></body></html>"""
async def shell(req):
    u = req.query.get("u", "guest")
    return web.Response(text=SHELL % {"u": u, "uj": json.dumps(u)}, content_type="text/html")
async def main():
    d = tempfile.mkdtemp()
    if "shells" in sys.argv:
        a2 = web.Application(); a2.router.add_get("/", shell)
        r2 = web.AppRunner(a2); await r2.setup(); await web.TCPSite(r2, "127.0.0.1", 8810).start()
        await asyncio.Event().wait()
    # admin on (password WP_E2E_ADMIN, default "e2e") so the test can read /admin/calls.json; a
    # telemetry file that outlives a restart (WP_E2E_TEL) so the rebuilt history can be checked
    tel = os.environ.get("WP_E2E_TEL") or os.path.join(d, "telemetry.jsonl")
    r1 = web.AppRunner(create_app(c.validate_config({})[0], os.path.join(d, "config.json"),
                                  os.environ.get("WP_E2E_ADMIN", "e2e"), telemetry_path=tel))
    await r1.setup(); await web.TCPSite(r1, "127.0.0.1", 8797).start()
    await asyncio.Event().wait()
asyncio.run(main())
