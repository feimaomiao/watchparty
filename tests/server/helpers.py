"""What the server's tests share.

A real AppRunner on port 0, a blocking HTTP helper, 7TV stubs, and the chat socket's first steps (hello, a call
join, waiting for a frame).
"""

from __future__ import annotations

import asyncio
import atexit
import itertools
import json
import os
import re
import subprocess
import tempfile
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from email.message import Message
from pathlib import Path
from typing import TYPE_CHECKING, NotRequired, cast, get_args, get_origin, get_type_hints

from aiohttp import web

from watchparty import config as cfgmod
from watchparty import settings
from watchparty.messages import CallErrorOut, CallOkOut, CallStateOut, JoinedOut, ServerMessage, message_types

if TYPE_CHECKING:
    from websockets.asyncio.client import ClientConnection

    from watchparty.admin import AdminPage
    from watchparty.chat.emotes import Fetcher
    from watchparty.config import Config
    from watchparty.jsonfile import Json

_SCRATCH = tempfile.TemporaryDirectory(prefix="wp-tests-")
atexit.register(_SCRATCH.cleanup)


def vendored_scripts() -> set[str]:
    """Other people's files in web/, by name: the ones prettier leaves alone."""
    return set(re.findall(r"^web/(\S+\.js)$", Path(settings.ROOT, ".prettierignore").read_text(encoding="utf-8"), re.M))


def own_scripts() -> list[Path]:
    """The browser code that is ours, as it is written."""
    return [p for p in Path(settings.ROOT, "web/src").rglob("*") if p.suffix in (".ts", ".tsx")]


def node_scripts() -> list[Path]:
    """What runs in Node: the tests, the build, the lint's own settings, the git guard and the screenshots' script."""
    root = Path(settings.ROOT)
    folders = (root / "tests", root / ".claude" / "hooks", root / "docs")
    return [root / "build-web.ts", root / "eslint.config.ts", *(p for d in folders for p in d.rglob("*.ts"))]


def admin_page(html: str) -> AdminPage:
    """What /admin's page is drawn from, out of its HTML (admin.render_admin)."""
    page: AdminPage = json.loads(html.split('id="adminData">')[1].split("</script>")[0])
    return page


def link_folder(at: Path, to: Path) -> None:
    """A link to a folder, of the kind Windows lets anyone make."""
    make = "require('fs').symlinkSync(process.argv[1], process.argv[2], 'junction')"
    subprocess.run(["node", "-e", make, str(to), str(at)], check=True)


def web_file(name: str) -> str:
    """A served file, as built."""
    with open(os.path.join(settings.WEB_DIR, name), encoding="utf-8") as f:
        return f.read()


def scratch_path(name: str = "config.json") -> str:
    """A fresh path in a per-run temp dir — never a fixed /tmp name shared between runs."""
    return tempfile.mkdtemp(dir=_SCRATCH.name) + "/" + name


def checked_cfg(settings: Mapping[str, object]) -> Config:
    """The whole config, with these settings in it."""
    cfg, why = cfgmod.validate_config(settings)
    assert cfg is not None, why
    return cfg


def default_cfg() -> Config:
    return checked_cfg({})


async def start(runner: web.AppRunner) -> str:
    """Serve an AppRunner on an ephemeral loopback port -> "http://127.0.0.1:<port>"."""
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 0).start()
    return "http://127.0.0.1:%d" % runner.addresses[0][1]


async def serve(app: web.Application) -> tuple[web.AppRunner, str]:
    """start() for a bare app -> (runner, base url)."""
    # aiohttp waits 10 s for the rest of a body it refused, and closing the runner waits for that
    runner = web.AppRunner(app, lingering_time=0.5)
    return runner, await start(runner)


def chat_ws(base: str) -> str:
    """The chat socket of a server started above."""
    return base.replace("http://", "ws://", 1) + "/ws"


def http(
    url: str, data: bytes | None = None, headers: dict[str, str] | None = None, method: str | None = None
) -> tuple[int, Message, str]:
    """Blocking request -> (status, headers, body text); HTTP errors are returned, not raised.

    Call it via run_in_executor from inside a scenario.
    """
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        r = urllib.request.urlopen(req)
        return r.status, r.headers, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read().decode()


def emote_entry(name: str, eid: str) -> Json:
    return {"name": name, "id": eid, "flags": 0, "data": {"flags": 0}}


def stub_fetcher(mapping: Mapping[str, list[Json]]) -> Fetcher:
    async def fetch(set_id: str) -> list[Json]:
        return mapping.get(set_id, [])

    return fetch


SHAPES = {t: shape for shape in get_args(ServerMessage.__value__) for t in message_types(shape)}


async def recv(ws: ClientConnection, timeout: float = 2) -> ServerMessage:
    """The next frame, whatever it is. Its keys must be those of its shape (watchparty/messages.py)."""
    m = json.loads(await asyncio.wait_for(ws.recv(), timeout=timeout))
    # (from the hints: __required_keys__ is wrong for a class in a module whose annotations are strings)
    hints = get_type_hints(SHAPES[m["type"]], include_extras=True)
    missing = {k for k, hint in hints.items() if get_origin(hint) is not NotRequired} - set(m)
    extra = set(m) - set(hints)
    assert not missing and not extra, "%s: missing %s, not in its shape %s" % (m["type"], missing, extra)
    return m


async def recv_type[M: ServerMessage](ws: ClientConnection, shape: type[M], timeout: float = 2) -> M:
    """The next frame of this shape on a websockets client, skipping the others."""
    want = set(message_types(shape))
    while True:
        m = await recv(ws, timeout)
        if m["type"] in want:
            return cast(M, m)


async def join(ws: ClientConnection, group: str, user: str) -> JoinedOut:
    """Say hello -> the `joined` frame."""
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
    return await recv_type(ws, JoinedOut)


async def try_call_join(ws: ClientConnection, cid: str, **extra: object) -> CallOkOut | CallErrorOut:
    """Join the room's call -> its `call-ok` or `call-error`."""
    await ws.send(json.dumps({"type": "call-join", "id": cid, **extra}))
    while True:
        m = await recv(ws)
        if m["type"] == "call-ok" or m["type"] == "call-error":
            return m


async def call_join(ws: ClientConnection, cid: str, **extra: object) -> CallOkOut:
    """Join the room's call, which lets them in -> its `call-ok`."""
    m = await try_call_join(ws, cid, **extra)
    assert m["type"] == "call-ok", m
    return m


_marks = itertools.count()


async def until_mark(ws: ClientConnection, sender: ClientConnection | None = None) -> list[ServerMessage]:
    """Every frame `ws` gets before a chat message that `sender` (default: ws itself) sends now.

    The server handles a socket's frames in order and sends each socket its frames in order, so whatever an
    earlier frame made it send is in the list: "nothing came" needs no timeout. (The other sockets in the room
    get the message too; each mark is its own text.)
    """
    text = "mark-%d" % next(_marks)
    await (sender or ws).send(json.dumps({"type": "msg", "text": text}))
    out: list[ServerMessage] = []
    while True:
        m = await recv(ws)
        if m["type"] == "msg" and m["text"] == text:
            return out
        out.append(m)


async def state_where(ws: ClientConnection, pred: Callable[[CallStateOut], bool]) -> CallStateOut:
    """The next `call-state` that `pred` accepts."""
    st = await recv_type(ws, CallStateOut)
    while not pred(st):
        st = await recv_type(ws, CallStateOut)
    return st
