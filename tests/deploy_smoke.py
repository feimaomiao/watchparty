#!/usr/bin/env python3
"""Post-deploy smoke test for watchparty server-side identity + replies.

Drives a real WebSocket against the live server: sets a nickname and a deliberately
dark color (to prove the server's legibility lift), sends a message, replies to it,
and reports what came back. Uses a throwaway group and username. Exits non-zero (assert)
if the join handshake, the color lift, or the reply quote is wrong.

Usage:
  .venv/bin/python tests/deploy_smoke.py                          # the live server on :8770
  .venv/bin/python tests/deploy_smoke.py http://127.0.0.1:9999/ws  # any other instance
"""
import asyncio, json, sys
import aiohttp

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8770/ws"
GROUP = "__deploycheck__"
USER = "__deploycheck__"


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
            # hello with a localStorage-style seed, as a freshly-reloaded browser sends
            await ws.send_str(json.dumps({"type": "hello", "groupId": GROUP, "user": USER,
                                          "nick": "DeployCheck", "color": "#101018"}))
            j = await recv(ws, "joined")
            assert j.get("room") == GROUP and j.get("you") == USER, j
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

            await ws.send_str(json.dumps({"type": "msg", "text": "reply line",
                                          "replyTo": parent["id"]}))
            child = await recv(ws, "msg")
            while child.get("text") != "reply line":
                child = await recv(ws, "msg")
            out["replyTo"] = child.get("replyTo")

            # an unknown parent id must still deliver the message, quote dropped
            await ws.send_str(json.dumps({"type": "msg", "text": "orphan",
                                          "replyTo": "999999"}))
            orphan = await recv(ws, "msg")
            while orphan.get("text") != "orphan":
                orphan = await recv(ws, "msg")
            out["orphan_replyTo"] = orphan.get("replyTo")
    print(json.dumps(out, indent=2, ensure_ascii=False))
    assert out["profile_color"] not in ("", "#000010"), "dark color was not lifted"
    assert out["replyTo"] and out["replyTo"]["id"] == out["parent_id"], "reply lost its quote"
    assert out["orphan_replyTo"] is None, "unknown parent id produced a quote"
    print("SMOKE OK")


asyncio.run(main())
