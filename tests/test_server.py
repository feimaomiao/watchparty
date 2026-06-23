import asyncio, json
import pytest
import websockets
from watchparty_server import Hub

async def _start(hub):
    server = await websockets.serve(hub.handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    return server, f"ws://127.0.0.1:{port}"

async def _join(ws, group, user):
    await ws.send(json.dumps({"type": "hello", "groupId": group, "user": user}))
    return await _recv_type(ws, "joined")

async def _recv_type(ws, t):
    while True:
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout=2))
        if m["type"] == t:
            return m

def test_broadcast_within_room():
    async def scenario():
        hub = Hub()
        server, url = await _start(hub)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "hi"}))
            got = await _recv_type(b, "msg")
            assert got["user"] == "Alice" and got["text"] == "hi" and isinstance(got["ts"], int)
        server.close(); await server.wait_closed()
    asyncio.run(scenario())

def test_rooms_are_isolated():
    async def scenario():
        hub = Hub()
        server, url = await _start(hub)
        async with websockets.connect(url) as a, websockets.connect(url) as c:
            await _join(a, "G1", "Alice")
            await _join(c, "G2", "Carol")
            await a.send(json.dumps({"type": "msg", "text": "secret"}))
            with pytest.raises(asyncio.TimeoutError):
                await asyncio.wait_for(c.recv(), timeout=0.5)
        server.close(); await server.wait_closed()
    asyncio.run(scenario())

def test_history_replayed_to_late_joiner():
    async def scenario():
        hub = Hub()
        server, url = await _start(hub)
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            await a.send(json.dumps({"type": "msg", "text": "one"}))
            await a.send(json.dumps({"type": "msg", "text": "two"}))
            await _recv_type(a, "msg"); await _recv_type(a, "msg")
            async with websockets.connect(url) as b:
                joined = await _join(b, "G1", "Bob")
                texts = [m["text"] for m in joined["history"]]
                assert texts[-2:] == ["one", "two"]
        server.close(); await server.wait_closed()
    asyncio.run(scenario())

def test_presence_updates_on_join_and_leave():
    async def scenario():
        hub = Hub()
        server, url = await _start(hub)
        async with websockets.connect(url) as a:
            await _join(a, "G1", "Alice")
            b = await websockets.connect(url)
            await _join(b, "G1", "Bob")
            p = await _recv_type(a, "present")
            assert set(p["users"]) == {"Alice", "Bob"}
            await b.close()
            p2 = await _recv_type(a, "present")
            assert p2["users"] == ["Alice"]
        server.close(); await server.wait_closed()
    asyncio.run(scenario())

def test_user_is_pinned_not_client_claimed():
    async def scenario():
        hub = Hub()
        server, url = await _start(hub)
        async with websockets.connect(url) as a, websockets.connect(url) as b:
            await _join(a, "G1", "Alice")
            await _join(b, "G1", "Bob")
            await a.send(json.dumps({"type": "msg", "text": "x", "user": "Eve"}))
            got = await _recv_type(b, "msg")
            assert got["user"] == "Alice"
        server.close(); await server.wait_closed()
    asyncio.run(scenario())
