"""Shared test plumbing: a real AppRunner on port 0, a blocking HTTP helper, 7TV stubs."""
import atexit, tempfile, urllib.error, urllib.request

from aiohttp import web

import config as cfgmod

_SCRATCH = tempfile.TemporaryDirectory(prefix="wp-tests-")
atexit.register(_SCRATCH.cleanup)


def scratch_path(name="config.json"):
    """A fresh path in a per-run temp dir — never a fixed /tmp name shared between runs."""
    return tempfile.mkdtemp(dir=_SCRATCH.name) + "/" + name


def default_cfg():
    return cfgmod.validate_config({})[0]


async def start(runner):
    """Serve an AppRunner on an ephemeral loopback port -> "http://127.0.0.1:<port>"."""
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 0).start()
    return "http://127.0.0.1:%d" % runner.addresses[0][1]


async def serve(app):
    """start() for a bare app -> (runner, base url)."""
    runner = web.AppRunner(app)
    return runner, await start(runner)


def http(url, data=None, headers=None, method=None):
    """Blocking request -> (status, headers, body text); HTTP errors are returned, not raised.
    Call it via run_in_executor from inside a scenario."""
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        r = urllib.request.urlopen(req)
        return r.status, r.headers, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read().decode()


def emote_entry(name, eid):
    return {"name": name, "id": eid, "flags": 0, "data": {"flags": 0}}


def stub_fetcher(mapping):
    async def fetch(set_id):
        return mapping.get(set_id, [])
    return fetch
