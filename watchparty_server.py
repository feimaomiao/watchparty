#!/usr/bin/env python3
"""Watch Party chat WS server: ephemeral per-SyncPlay-group rooms, soft scoping."""
import asyncio, json, os, time, logging
import threading, functools
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from collections import defaultdict, deque

import websockets

PORT = int(os.environ.get("WATCHPARTY_PORT", "8770"))
HOST = os.environ.get("WATCHPARTY_HOST", "127.0.0.1")
HISTORY = int(os.environ.get("WATCHPARTY_HISTORY", "50"))

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")

REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🔥"]  # server-authoritative; sent to clients


def toggle_reaction(reactions, emoji, user):
    """Toggle `user` in reactions[emoji] (dict[str, set]); empty sets are removed. Returns reactions."""
    users = reactions.setdefault(emoji, set())
    if user in users:
        users.discard(user)
        if not users:
            reactions.pop(emoji, None)
    else:
        users.add(user)
    return reactions


def hist_wire(entry):
    """History entry -> JSON-safe dict (reaction sets -> sorted lists)."""
    return {"id": entry["id"], "user": entry["user"], "text": entry["text"],
            "ts": entry["ts"],
            "reactions": {e: sorted(u) for e, u in entry["reactions"].items()}}


class Room:
    def __init__(self, history=HISTORY):
        self.clients = {}              # ws -> username
        self.history = deque(maxlen=history)
        self._seq = 0

    def next_id(self):
        self._seq += 1
        return str(self._seq)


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
                "history": [hist_wire(e) for e in room.history],
                "present": self._present(room),
                "reactionSet": REACTIONS,
            }))
            await self._broadcast(room, {"type": "present", "users": self._present(room)}, exclude=ws)
            log.info("join group=%s user=%s clients=%d", group, user, len(room.clients))
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                mtype = msg.get("type")
                if mtype == "react":
                    emoji = msg.get("emoji")
                    mid = str(msg.get("id") or "")
                    if emoji not in REACTIONS:
                        continue
                    entry = next((e for e in room.history if e["id"] == mid), None)
                    if entry is None:
                        continue
                    toggle_reaction(entry["reactions"], emoji, user)
                    await self._broadcast(room, {
                        "type": "react", "id": mid, "emoji": emoji,
                        "users": sorted(entry["reactions"].get(emoji, set())),
                    })
                    continue
                if mtype != "msg":
                    continue
                text = str(msg.get("text", "")).strip()[:2000]
                if not text:
                    continue
                entry = {"id": room.next_id(), "user": user, "text": text,
                         "ts": int(time.time()), "reactions": {}}
                room.history.append(entry)
                await self._broadcast(room, {"type": "msg", **hist_wire(entry)})
        except Exception as e:
            log.info("conn closed/err: %s", e)
        finally:
            if room is not None and ws in room.clients:
                room.clients.pop(ws, None)
                await self._broadcast(room, {"type": "present", "users": self._present(room)})
                log.info("leave group=%s user=%s clients=%d", group, user, len(room.clients))
                if not room.clients:
                    self.rooms.pop(group, None)


WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
STATIC_PORT = int(os.environ.get("WATCHPARTY_STATIC_PORT", "8771"))


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *a):  # don't spam watchparty.log with one line per asset GET
        pass


def serve_static():
    handler = functools.partial(_QuietHandler, directory=WEB_DIR)
    ThreadingHTTPServer(("127.0.0.1", STATIC_PORT), handler).serve_forever()


async def main():
    threading.Thread(target=serve_static, daemon=True).start()
    log.info("static assets on 127.0.0.1:%d (%s)", STATIC_PORT, WEB_DIR)
    hub = Hub()
    log.info("watchparty server on %s:%d", HOST, PORT)
    async with websockets.serve(hub.handler, HOST, PORT, ping_interval=20):
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
