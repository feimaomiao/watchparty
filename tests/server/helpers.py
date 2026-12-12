"""Shared test plumbing: a real AppRunner on port 0, a blocking HTTP helper, 7TV stubs, and the chat
socket's first steps (hello, a call join, waiting for a frame)."""

import asyncio
import atexit
import itertools
import json
import tempfile
import urllib.error
import urllib.request

from aiohttp import web

from watchparty import config as cfgmod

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


def chat_ws(base):
    """The chat socket of a server started above."""
    return base.replace("http://", "ws://", 1) + "/ws"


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


async def recv_type(ws, t, timeout=2):
    """The next frame of type `t` on a websockets client, skipping the others."""
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
        if m["type"] == t:
            return m


async def join(ws, group, user, nick=None):
    """Say hello -> the `joined` frame."""
    hello = {"type": "hello", "groupId": group, "user": user}
    if nick:
        hello["nick"] = nick
    await ws.send(json.dumps(hello))
    return await recv_type(ws, "joined")


async def call_join(ws, cid, **extra):
    """Join the room's call -> its `call-ok` or `call-error`."""
    await ws.send(json.dumps(dict({"type": "call-join", "id": cid}, **extra)))
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] in ("call-ok", "call-error"):
            return m


_marks = itertools.count()


async def until_mark(ws, sender=None):
    """Every frame `ws` gets before a chat message `sender` (default: ws itself) sends now. The server
    handles a socket's frames in order and sends each socket its frames in order, so whatever an
    earlier frame made it send is in the list: "nothing came" needs no timeout. (The other sockets
    in the room get the message too; each mark is its own text.)"""
    text = "mark-%d" % next(_marks)
    await (sender or ws).send(json.dumps({"type": "msg", "text": text}))
    out = []
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] == "msg" and m.get("text") == text:
            return out
        out.append(m)


async def state_where(ws, pred):
    """The next `call-state` that `pred` accepts."""
    st = await recv_type(ws, "call-state")
    while not pred(st):
        st = await recv_type(ws, "call-state")
    return st
