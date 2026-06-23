#!/usr/bin/env python3
"""Connect to the live deployed server over WSS and assert a join handshake.

Usage:
  ./venv/bin/python tests/wss_smoke.py                          # default: wss endpoint
  ./venv/bin/python tests/wss_smoke.py ws://127.0.0.1:8770     # override URL (local check)
"""
import asyncio, json, sys
import websockets

URL = sys.argv[1] if len(sys.argv) > 1 else "wss://server.example.ts.net/watchparty"


async def main():
    async with websockets.connect(URL) as ws:
        await ws.send(json.dumps({"type": "hello", "groupId": "SMOKE", "user": "smoke"}))
        msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
        assert msg["type"] == "joined" and msg["room"] == "SMOKE", msg
        print("WSS OK:", msg)


asyncio.run(main())
