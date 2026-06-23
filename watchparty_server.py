#!/usr/bin/env python3
"""Watch Party chat WS server: ephemeral per-SyncPlay-group rooms, soft scoping."""
import asyncio, json, os, time, logging
from collections import defaultdict, deque

import websockets

PORT = int(os.environ.get("WATCHPARTY_PORT", "8770"))
HOST = os.environ.get("WATCHPARTY_HOST", "127.0.0.1")
HISTORY = int(os.environ.get("WATCHPARTY_HISTORY", "50"))

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")


class Room:
    def __init__(self, history=HISTORY):
        self.clients = {}              # ws -> username
        self.history = deque(maxlen=history)


class Hub:
    def __init__(self, history=HISTORY):
        self.rooms = defaultdict(lambda: Room(history))

    def _present(self, room):
        out = []
        for u in room.clients.values():
            if u not in out:
                out.append(u)
        return out

    async def _broadcast(self, room, obj, exclude=None):
        data = json.dumps(obj)
        for ws in list(room.clients):
            if ws is exclude:
                continue
            try:
                await ws.send(data)
            except Exception:
                room.clients.pop(ws, None)

    async def handler(self, ws):
        group = user = None
        room = None
        try:
            hello = json.loads(await ws.recv())
            if hello.get("type") != "hello" or not hello.get("groupId"):
                await ws.send(json.dumps({"type": "error", "reason": "bad-hello"}))
                return
            group = str(hello["groupId"])
            user = (str(hello.get("user") or "guest")).strip()[:64] or "guest"
            room = self.rooms[group]
            room.clients[ws] = user
            await ws.send(json.dumps({
                "type": "joined", "room": group, "you": user,
                "history": list(room.history), "present": self._present(room),
            }))
            await self._broadcast(room, {"type": "present", "users": self._present(room)}, exclude=ws)
            log.info("join group=%s user=%s clients=%d", group, user, len(room.clients))
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                if msg.get("type") != "msg":
                    continue
                text = str(msg.get("text", "")).strip()[:2000]
                if not text:
                    continue
                evt = {"type": "msg", "user": user, "text": text, "ts": int(time.time())}
                room.history.append({"user": user, "text": text, "ts": evt["ts"]})
                await self._broadcast(room, evt)
        except Exception as e:
            log.info("conn closed/err: %s", e)
        finally:
            if room is not None and ws in room.clients:
                room.clients.pop(ws, None)
                await self._broadcast(room, {"type": "present", "users": self._present(room)})
                log.info("leave group=%s user=%s clients=%d", group, user, len(room.clients))
                if not room.clients:
                    self.rooms.pop(group, None)


async def main():
    hub = Hub()
    log.info("watchparty server on %s:%d", HOST, PORT)
    async with websockets.serve(hub.handler, HOST, PORT, ping_interval=20):
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
