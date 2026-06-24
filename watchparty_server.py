#!/usr/bin/env python3
"""Watch Party chat server (aiohttp): one port for overlay assets, WebSocket, and admin."""
import base64, hmac, json, logging, os, time
from collections import deque

from aiohttp import web, WSMsgType

import config as cfgmod

PORT = int(os.environ.get("WATCHPARTY_PORT", "8770"))
HOST = os.environ.get("WATCHPARTY_HOST", "127.0.0.1")   # Docker sets 0.0.0.0
WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
CONFIG_PATH = os.environ.get(
    "WATCHPARTY_CONFIG", os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json"))
ADMIN_PW = os.environ.get("WATCHPARTY_ADMIN_PASSWORD", "")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")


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
    def __init__(self, history):
        self.clients = {}              # ws -> username
        self.history = deque(maxlen=int(history))
        self._seq = 0

    def next_id(self):
        self._seq += 1
        return str(self._seq)


class Hub:
    """Transport-agnostic room routing. `config` is the live config dict (read each use)."""
    def __init__(self, config):
        self.config = config
        self.rooms = {}

    def room(self, group):
        r = self.rooms.get(group)
        if r is None:
            r = self.rooms[group] = Room(self.config.get("historySize", 50))
        return r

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
                await ws.send_str(data)
            except Exception:
                room.clients.pop(ws, None)

    async def handle(self, ws):
        group = user = None
        room = None
        try:
            first = await ws.receive()
            if first.type != WSMsgType.TEXT:
                return
            hello = json.loads(first.data)
            if hello.get("type") != "hello" or not hello.get("groupId"):
                await ws.send_str(json.dumps({"type": "error", "reason": "bad-hello"}))
                return
            group = str(hello["groupId"])
            user = (str(hello.get("user") or "guest")).strip()[:64] or "guest"
            room = self.room(group)
            room.clients[ws] = user
            await ws.send_str(json.dumps({
                "type": "joined", "room": group, "you": user,
                "history": [hist_wire(e) for e in room.history],
                "present": self._present(room),
                "reactionSet": list(self.config.get("reactionSet", [])),
            }))
            await self._broadcast(room, {"type": "present", "users": self._present(room)}, exclude=ws)
            log.info("join group=%s user=%s clients=%d", group, user, len(room.clients))
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    m = json.loads(msg.data)
                except Exception:
                    continue
                mtype = m.get("type")
                if mtype == "react":
                    emoji = m.get("emoji")
                    mid = str(m.get("id") or "")
                    if emoji not in self.config.get("reactionSet", []):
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
                text = str(m.get("text", "")).strip()[:2000]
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


# ---- HTTP routes ----
async def ws_handler(request):
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    await request.app["hub"].handle(ws)
    return ws


async def config_json(request):
    return web.json_response(cfgmod.public_subset(request.app["config"]))


async def healthz(request):
    return web.Response(text="ok")


async def overlay_js(request):
    return web.FileResponse(os.path.join(WEB_DIR, "chat-overlay.js"))


async def overlay_css(request):
    return web.FileResponse(os.path.join(WEB_DIR, "chat-overlay.css"))


def _admin_state(request):
    pw = request.app["admin_pw"]
    if not pw:
        return "disabled"
    hdr = request.headers.get("Authorization", "")
    if hdr.startswith("Basic "):
        try:
            supplied = base64.b64decode(hdr[6:]).decode("utf-8", "replace")
            supplied = supplied.split(":", 1)[1] if ":" in supplied else supplied
        except Exception:
            supplied = ""
        if hmac.compare_digest(supplied, pw):
            return "ok"
    return "unauth"


def _admin_guard(request):
    """Return an error Response if not authorized, else None."""
    state = _admin_state(request)
    if state == "disabled":
        return web.Response(status=503, text="Admin disabled: set WATCHPARTY_ADMIN_PASSWORD to enable it.")
    if state != "ok":
        return web.Response(status=401, headers={"WWW-Authenticate": 'Basic realm="watchparty"'}, text="Unauthorized")
    return None


async def admin_get(request):
    guard = _admin_guard(request)
    if guard is not None:
        return guard
    return web.Response(text=render_admin(request.app["config"]), content_type="text/html")


async def admin_post(request):
    guard = _admin_guard(request)
    if guard is not None:
        return guard
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "invalid JSON"}, status=400)
    cfg, err = cfgmod.validate_config(data)
    if err:
        return web.json_response({"error": err}, status=400)
    cfgmod.save_config(request.app["config_path"], cfg)
    request.app["config"].clear()
    request.app["config"].update(cfg)   # live apply (Hub holds the same dict)
    return web.json_response({"ok": True})


def render_admin(cfg):
    # NOTE: the admin form HTML is added in Task 3. Placeholder kept minimal here so Task 2 routes import cleanly.
    return "<!doctype html><title>admin</title><p>admin form added in Task 3</p>"


def create_app(cfg, config_path, admin_pw):
    app = web.Application()
    app["config"] = cfg
    app["config_path"] = config_path
    app["admin_pw"] = admin_pw
    app["hub"] = Hub(cfg)
    app.add_routes([
        web.get("/healthz", healthz),
        web.get("/config.json", config_json),
        web.get("/ws", ws_handler),
        web.get("/admin", admin_get),
        web.post("/admin", admin_post),
        web.get("/chat-overlay.js", overlay_js),
        web.get("/chat-overlay.css", overlay_css),
    ])
    return app


def make_app():
    cfg = cfgmod.load_config(CONFIG_PATH)
    if not os.path.exists(CONFIG_PATH):
        cfgmod.save_config(CONFIG_PATH, cfg)
    else:
        try:
            with open(CONFIG_PATH, encoding="utf-8") as f:
                _, err = cfgmod.validate_config(json.load(f))
            if err:
                log.warning("config.json rejected (%s); running with defaults until fixed/saved", err)
        except Exception:
            log.warning("config.json unreadable/invalid JSON; running with defaults until fixed/saved")
    return create_app(cfg, CONFIG_PATH, ADMIN_PW)


def main():
    log.info("watchparty server on %s:%d (config=%s, admin=%s)",
             HOST, PORT, CONFIG_PATH, "on" if ADMIN_PW else "DISABLED")
    web.run_app(make_app(), host=HOST, port=PORT, print=None)


if __name__ == "__main__":
    main()
