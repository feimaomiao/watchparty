#!/usr/bin/env python3
"""Post-deploy smoke test for watchparty server-side identity + replies.

Drives a real WebSocket against the live server: sets a nickname and a deliberately
dark color (to prove the server's legibility lift), sends a message, replies to it,
and reports what came back, in a throwaway party room (room:deploycheck<random>, deleted again at the end,
so the homepage doesn't keep it). Exits non-zero (assert) if the join handshake, the color lift,
or the reply quote is wrong.

With Jellyfin sign-in checks on (WATCHPARTY_JELLYFIN_AUTH, the default) a hello needs a real
Jellyfin user's access token. Without WP_SMOKE_TOKEN the script checks that a hello WITHOUT
one is refused, and stops there. With it, the full check runs as that user: no nickname seed,
and their color is put back afterwards.

Usage:
  .venv/bin/python tests/deploy_smoke.py                          # the live server on :8770
  .venv/bin/python tests/deploy_smoke.py http://127.0.0.1:9999/ws  # any other instance
  WP_SMOKE_TOKEN=<a Jellyfin access token> .venv/bin/python tests/deploy_smoke.py
"""

import asyncio
import json
import os
import random
import string
import sys
import aiohttp

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8770/ws"
# a party room id ([a-z0-9]{6,32}: the server refuses any other group), new each run: a deleted room's
# id is refused for 10 minutes (rooms.ROOM_DELETED_HOLD_S), and this one is deleted at the end
RID = "deploycheck" + "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(6))
GROUP = "room:" + RID
USER = "__deploycheck__"
TOKEN = os.environ.get("WP_SMOKE_TOKEN", "")


async def recv(ws, want, timeout=5):
    while True:
        msg = await asyncio.wait_for(ws.receive(), timeout=timeout)
        if msg.type != aiohttp.WSMsgType.TEXT:
            raise RuntimeError("non-text frame: %s" % msg.type)
        m = json.loads(msg.data)
        if m.get("type") == want:
            return m


async def main():
    out = {}
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(URL) as ws:
            if TOKEN:  # a real user: no seeds, so nothing of theirs is adopted or changed
                await ws.send_str(json.dumps({"type": "hello", "groupId": GROUP, "user": USER, "token": TOKEN}))
            else:  # with a localStorage-style seed, as a freshly-reloaded browser sends
                await ws.send_str(
                    json.dumps(
                        {"type": "hello", "groupId": GROUP, "user": USER, "nick": "DeployCheck", "color": "#101018"}
                    )
                )
            msg = await asyncio.wait_for(ws.receive(), timeout=5)
            j = json.loads(msg.data) if msg.type == aiohttp.WSMsgType.TEXT else {}
            if not TOKEN and j.get("type") == "error":
                assert j.get("reason") == "auth", j
                print(
                    "auth on: a hello without a Jellyfin token is refused. Set WP_SMOKE_TOKEN to "
                    "a Jellyfin user's access token to run the full check as that user."
                )
                print("SMOKE OK (auth only)")
                return
            assert j.get("type") == "joined" and j.get("room") == GROUP, j
            assert TOKEN or j.get("you") == USER, j
            own_color = j.get("color", "")
            out["you"] = j.get("you")
            out["joined_nick"] = j.get("nick")
            out["joined_color"] = j.get("color")

            # a control-frame color change, deliberately below the legibility floor
            await ws.send_str(json.dumps({"type": "color", "color": "#000010"}))
            p = await recv(ws, "profile")
            out["profile_color"] = p.get("color")

            # parent message, then a reply to it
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

            # an unknown parent id must still deliver the message, quote dropped
            await ws.send_str(json.dumps({"type": "msg", "text": "orphan", "replyTo": "999999"}))
            orphan = await recv(ws, "msg")
            while orphan.get("text") != "orphan":
                orphan = await recv(ws, "msg")
            out["orphan_replyTo"] = orphan.get("replyTo")
            if TOKEN:  # their own color back
                await ws.send_str(json.dumps({"type": "color", "color": own_color}))
                await recv(ws, "profile")
        # the room goes again (its first hello made this user its creator, who may delete it)
        who = {"X-Jellyfin-Token": TOKEN} if TOKEN else {"X-Watchparty-User": USER}
        base = URL.replace("ws://", "http://", 1).replace("wss://", "https://", 1).rsplit("/ws", 1)[0]
        async with s.delete(base + "/rooms/" + RID, headers=who) as r:
            out["room_deleted"] = r.status
    print(json.dumps(out, indent=2, ensure_ascii=False))
    assert out["profile_color"] not in ("", "#000010"), "dark color was not lifted"
    assert out["replyTo"] and out["replyTo"]["id"] == out["parent_id"], "reply lost its quote"
    assert out["orphan_replyTo"] is None, "unknown parent id produced a quote"
    assert out["room_deleted"] == 204, "the throwaway room was not deleted"
    print("SMOKE OK")


asyncio.run(main())
