#!/usr/bin/env python3
import asyncio, websockets

async def handler(ws):
    async for msg in ws:
        await ws.send("echo:" + msg)

async def main():
    async with websockets.serve(handler, "127.0.0.1", 8770):
        print("spike echo on 127.0.0.1:8770")
        await asyncio.Future()

asyncio.run(main())
