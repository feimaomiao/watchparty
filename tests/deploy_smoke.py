from __future__ import annotations

import asyncio
import json
import os
import random
import string
import sys
from typing import TYPE_CHECKING

import aiohttp

if TYPE_CHECKING:
    from watchparty.jsonfile import Json

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8770/ws"
RID = "deploycheck" + "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(6))
GROUP = "room:" + RID
USER = "__deploycheck__"
TOKEN = os.environ.get("WP_SMOKE_TOKEN", "")
PARTIAL = 3


async def recv(ws: aiohttp.ClientWebSocketResponse, want: str, timeout: float = 5) -> dict[str, Json]:
    while True:
        msg = await asyncio.wait_for(ws.receive(), timeout=timeout)
        if msg.type != aiohttp.WSMsgType.TEXT:
            raise RuntimeError("non-text frame: %s" % msg.type)
        m = json.loads(msg.data)
        if m.get("type") == want:
            return m


async def main() -> int:
    out = {}
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(URL) as ws:
            hello = {"type": "hello", "groupId": GROUP, "user": USER}
            await ws.send_str(json.dumps(dict(hello, token=TOKEN) if TOKEN else hello))
            msg = await asyncio.wait_for(ws.receive(), timeout=5)
            j = json.loads(msg.data) if msg.type == aiohttp.WSMsgType.TEXT else {}
            if not TOKEN and j.get("type") == "error":
                assert j.get("reason") == "auth", j
                print("ok: a hello without a Jellyfin token is refused")
                print(
                    "SMOKE PARTIAL: join, color, replies and deleting a room were NOT checked. Set "
                    "WP_SMOKE_TOKEN to a Jellyfin user's access token to check them as that user."
                )
                return PARTIAL
            assert j.get("type") == "joined" and j.get("room") == GROUP, j
            assert TOKEN or j.get("you") == USER, j
            own_color = j.get("color", "")
            out["you"] = j.get("you")
            out["joined_nick"] = j.get("nick")
            out["joined_color"] = j.get("color")

            await ws.send_str(json.dumps({"type": "color", "color": "#000010"}))
            p = await recv(ws, "profile")
            out["profile_color"] = p.get("color")

            await ws.send_str(json.dumps({"type": "msg", "text": "parent line"}))
            parent = await recv(ws, "msg")
            out["parent_id"] = parent.get("id")
            out["stamped_nick"] = parent.get("nick")
            out["stamped_color"] = parent.get("color")

            await ws.send_str(json.dumps({"type": "msg", "text": "reply line", "replyTo": parent["id"]}))
            child = await recv(ws, "msg")
            while child.get("text") != "reply line":
                child = await recv(ws, "msg")
            out["replyTo"] = child.get("replyTo")

            await ws.send_str(json.dumps({"type": "msg", "text": "orphan", "replyTo": "999999"}))
            orphan = await recv(ws, "msg")
            while orphan.get("text") != "orphan":
                orphan = await recv(ws, "msg")
            out["orphan_replyTo"] = orphan.get("replyTo")
            if TOKEN:
                await ws.send_str(json.dumps({"type": "color", "color": own_color}))
                await recv(ws, "profile")
        who = {"X-Jellyfin-Token": TOKEN} if TOKEN else {"X-Watchparty-User": USER}
        base = URL.replace("ws://", "http://", 1).replace("wss://", "https://", 1).rsplit("/ws", 1)[0]
        async with s.delete(base + "/rooms/" + RID, headers=who) as r:
            out["room_deleted"] = r.status
    print(json.dumps(out, indent=2, ensure_ascii=False))
    assert out["profile_color"] not in ("", "#000010"), "dark color was not lifted"
    assert isinstance(out["replyTo"], dict) and out["replyTo"]["id"] == out["parent_id"], "reply lost its quote"
    assert out["orphan_replyTo"] is None, "unknown parent id produced a quote"
    assert out["room_deleted"] == 204, "the throwaway room was not deleted"
    print("SMOKE OK")
    return 0


sys.exit(asyncio.run(main()))
