from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import logging
import re
import time
from collections.abc import Awaitable, Callable, Iterable
from typing import TYPE_CHECKING, NotRequired, TypedDict

import aiohttp
from aiohttp import web

from watchparty.call.relayprobe import PROBE_PATH
from watchparty.messages import CallOkOut, CallStateOut, IceServer, PhotoEndOut, PhotoNoOut, PhotoReqOut, dump
from watchparty.wire import _clean_field, _display_name

if TYPE_CHECKING:
    from watchparty.chat.hub import Client, Conn, Hub, Room
    from watchparty.config import Config
    from watchparty.jsonfile import Json
    from watchparty.messages import CallIn, CallJoinIn, CallView, MemberView, PhotoIn

log = logging.getLogger("watchparty")
RTC_MAX_BYTES = 32768
RTC_KINDS = ("offer", "answer", "ice", "restart")
CALL_GRACE_S = 15
# 1001 also comes from a proxy that restarts (Caddy does at every change of its settings).
AWAY_GRACE_S = 5
_UNLIKE_ANY_JS_BUILTIN_NAME = r"(?=.*-)"
CALL_ID_RE = re.compile(r"^" + _UNLIKE_ANY_JS_BUILTIN_NAME + r"[A-Za-z0-9-]{8,64}$")
PHOTO_RID_RE = re.compile(r"^[A-Za-z0-9-]{4,40}$")
PHOTO_B64_RE = re.compile(r"^[A-Za-z0-9+/=]*$")
PHOTO_PART_MAX_CHARS = 262144
PHOTO_TOTAL_MAX = 12 << 20
PHOTO_TTL_S = 30
PHOTO_EVERY_S = 2
PHOTO_OPEN_MAX = 2

CF_TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys/%s/credentials/generate-ice-servers"
TURN_MINT_TIMEOUT_S = 3
TURN_RETRY_S = 60
_ICE_URL_RE = re.compile(r"^(stun|turns?):[^\s,]{1,200}$")


type Mint = Callable[[str, str, int], Awaitable[Json]]


class CallMember(TypedDict):
    ws: web.WebSocketResponse | None
    user: str
    nick: str
    cam: bool
    mic: bool
    photos: bool
    grace: bool
    timer: asyncio.TimerHandle | None
    away: NotRequired[bool]
    photo_t: NotRequired[float]


PhotoRequest = TypedDict("PhotoRequest", {"from": str, "to": str, "t": float, "seq": int, "bytes": int})


class RosterEntry(TypedDict):
    user: str
    nick: str
    cam: bool
    mic: bool
    grace: bool


def clean_stun(v: object) -> list[str]:
    if not isinstance(v, list):
        return []
    return [u for u in v if isinstance(u, str) and u.startswith("stun:") and _ICE_URL_RE.match(u)][:4]


def clean_ice_servers(v: object) -> list[IceServer] | None:
    """A list of RTCIceServer dicts fit to hand a browser, or None.

    TURN without credentials is dropped: it can't allocate.
    """
    if not isinstance(v, list):
        return None
    out: list[IceServer] = []
    for s in v[:8]:
        if not isinstance(s, dict):
            continue
        urls = s.get("urls")
        urls = [urls] if isinstance(urls, str) else urls
        if not isinstance(urls, list):
            continue
        urls = [u for u in urls[:12] if isinstance(u, str) and _ICE_URL_RE.match(u)]
        if not urls:
            continue
        name, word = s.get("username"), s.get("credential")
        if isinstance(name, str) and 0 < len(name) <= 512 and isinstance(word, str) and 0 < len(word) <= 512:
            out.append({"urls": urls, "username": name, "credential": word})
            continue
        stun = [u for u in urls if u.startswith("stun:")]
        if stun:
            out.append({"urls": stun})
    return out or None


def shared_secret_ice(urls: list[str], secret: str, user: str, ttl: int, now: float) -> list[IceServer]:
    """TURN REST credentials for one name (coturn use-auth-secret).

    username "<expiry>:<name>", password base64(HMAC-SHA1(secret, username)); coturn splits the username on ":".
    """
    name = re.sub(r"[^A-Za-z0-9_.-]", "_", str(user or ""))[:32] or "viewer"
    username = "%d:%s" % (int(now) + int(ttl), name)
    cred = base64.b64encode(hmac.new(secret.encode("utf-8"), username.encode("utf-8"), hashlib.sha1).digest())
    stun = [u for u in urls if u.startswith("stun:")]
    turn = [u for u in urls if not u.startswith("stun:")]
    out: list[IceServer] = [{"urls": stun}] if stun else []
    if turn:
        out.append({"urls": turn, "username": username, "credential": cred.decode("ascii")})
    return out


async def cloudflare_mint(key_id: str, key_token: str, ttl: int) -> Json:
    timeout = aiohttp.ClientTimeout(total=TURN_MINT_TIMEOUT_S)
    async with aiohttp.ClientSession(timeout=timeout) as s:
        async with s.post(
            CF_TURN_API % key_id, json={"ttl": int(ttl)}, headers={"Authorization": "Bearer " + key_token}
        ) as r:
            if r.status not in (200, 201):
                raise RuntimeError("Cloudflare answered %s" % r.status)
            return await r.json(content_type=None)


class Turn:
    def __init__(
        self,
        key_id: str = "",
        key_token: str = "",
        urls: Iterable[str] = (),
        secret: str = "",
        ttl: int = 86400,
        mint: Mint | None = None,
    ) -> None:
        self.urls = [u.strip() for u in urls if u.strip() and _ICE_URL_RE.match(u.strip())]
        self.key_id, self.key_token, self.secret = key_id, key_token, secret
        self.ttl = max(600, int(ttl))
        self._mint = mint or cloudflare_mint
        if key_id and key_token:
            self.kind = "cloudflare"
        elif secret and any(not u.startswith("stun:") for u in self.urls):
            self.kind = "secret"
        elif any(u.startswith("stun:") for u in self.urls):
            self.kind = "stun"
        else:
            self.kind = None
        self.withheld = False
        self._cache: dict[str, tuple[list[IceServer], float]] = {}
        self._fail_until = 0.0
        self.last_error = ""
        self.last_ok = 0.0

    @property
    def configured(self) -> bool:
        return self.kind is not None

    async def ice(self, user: str, now: float | None = None) -> list[IceServer] | None:
        if self.kind is None:
            return None
        now = time.time() if now is None else now
        if self.kind == "stun":
            return [{"urls": [u for u in self.urls if u.startswith("stun:")]}]
        hit = self._cache.get(user)
        if hit is not None and hit[1] - now > self.ttl / 2:
            return hit[0]
        if self.kind == "secret":
            servers = shared_secret_ice(self.urls, self.secret, user, self.ttl, now)
        else:
            if now < self._fail_until:
                return None
            try:
                data = await self._mint(self.key_id, self.key_token, self.ttl)
                servers = clean_ice_servers(data.get("iceServers") if isinstance(data, dict) else None)
                if not servers:
                    raise RuntimeError("no usable iceServers in Cloudflare's answer")
            except Exception as e:
                why = str(e) or type(e).__name__
                if why != self.last_error or now >= self._fail_until:
                    log.warning("TURN: no credentials from Cloudflare (%s); calls go without TURN", why[:200])
                self.last_error, self._fail_until = why[:200], now + TURN_RETRY_S
                return None
        if len(self._cache) > 256:
            self._cache = {u: v for u, v in self._cache.items() if v[1] > now}
        self._cache[user] = (servers, now + self.ttl)
        self.last_ok, self.last_error = now, ""
        return servers

    def status(self, now: float | None = None) -> str:
        now = time.time() if now is None else now
        if self.withheld:
            return "TURN is set up but NOT handed out: Jellyfin sign-in is off, so anyone could ask for it."
        if self.kind in (None, "stun"):
            return NO_TURN
        if self.kind == "secret":
            return "Relay: your TURN server (%s)." % ", ".join(u for u in self.urls if not u.startswith("stun:"))
        if self.last_error and now < self._fail_until:
            return "Relay: Cloudflare TURN, last request FAILED (%s); calls go without it until it works." % (
                self.last_error
            )
        if self.last_ok:
            return "Relay: Cloudflare TURN, credentials last issued %d min ago." % ((now - self.last_ok) // 60)
        return "Relay: Cloudflare TURN, set up; no call has asked yet."


NO_TURN = (
    "No relay (TURN): a pair that can't reach each other directly (some office, campus and phone networks) "
    "won't connect unless both are on a tailnet. Optional: a relay below (README: A relay for strict networks)."
)


def has_relay(ice: list[IceServer] | None) -> bool:
    return any(
        s.get("username") and s.get("credential") and any(not u.startswith("stun:") for u in s.get("urls", []))
        for s in ice or []
    )


def turn_from_config(cfg: Config, mint: Mint | None = None) -> Turn | None:
    turn = Turn(
        key_id=cfg.get("turnKeyId", ""),
        key_token=cfg.get("turnKeyToken", ""),
        urls=cfg.get("turnUrls", []),
        secret=cfg.get("turnSecret", ""),
        ttl=cfg.get("turnTtlS", 86400),
        mint=mint,
    )
    if turn.configured and turn.kind != "stun" and not cfg.get("jellyfinAuth", True):
        turn = Turn(urls=[u for u in turn.urls if u.startswith("stun:")], mint=mint)
        turn.withheld = True
    return turn if turn.configured or turn.withheld else None


def ice_status(config: Config, turn: Turn | None) -> str:
    stun = clean_stun(config.get("callStun"))
    if turn is not None:
        stun = stun + [u for u in turn.urls if u.startswith("stun:") and u not in stun]
    if stun:
        how = "Callers find each other through %s." % ", ".join(stun)
    else:
        how = "No STUN server: calls connect on a tailnet or a LAN only."
    out = how + " " + (turn.status() if turn is not None else NO_TURN)
    if config.get("turnForce"):
        if turn is not None and turn.kind in ("secret", "cloudflare"):
            out += " Every call goes through it (Always use the relay): callers never see each other's addresses."
        else:
            out += " Always use the relay is on, but there is no relay to use: calls connect directly."
    return out


class CallRelay:
    def __init__(self, hub: Hub) -> None:
        self.hub = hub

    def view(self, room: Room) -> CallView:
        members: list[MemberView] = []
        for cid, m in room.call.items():
            rec = room.clients.get(m["ws"]) if m["ws"] is not None else None
            nick = rec["nick"] if rec is not None else m["nick"]
            members.append(
                {
                    "id": cid,
                    "user": m["user"],
                    "nick": nick,
                    "cam": m["cam"],
                    "mic": m["mic"],
                    "grace": m["grace"],
                    "photos": bool(m.get("photos")),
                }
            )
        return {
            "members": members,
            "pure": room.call_pure,
            "pureBy": room.call_pure_by,
            "purePaused": room.call_pure_paused,
        }

    async def send_state(self, room: Room) -> None:
        await self.hub._broadcast(room, CallStateOut(**self.view(room), type="call-state"))

    @staticmethod
    def owned(room: Room, ws: web.WebSocketResponse) -> str | None:
        return next((cid for cid, m in room.call.items() if m["ws"] is ws), None)

    @staticmethod
    def peers(room: Room, cid: str) -> list[str]:
        return [c for c, x in room.call.items() if c != cid and not x["grace"]]

    async def frame(self, c: Conn, m: CallIn, raw: str) -> None:
        room, ws = c.room, c.ws
        rec = room.clients.get(ws)
        if rec is None:
            return
        mine = self.owned(room, ws)
        if m["type"] == "rtc":
            kind, to_id = m.get("kind"), m.get("to")
            if len(raw.encode("utf-8")) > RTC_MAX_BYTES or not isinstance(kind, str) or kind not in RTC_KINDS:
                return
            to = room.call.get(to_id) if isinstance(to_id, str) else None
            if mine is None or to is None or to["ws"] is None or to_id == mine:
                return
            await self.hub._send(to["ws"], dump({"type": "rtc", "from": mine, "kind": kind, "data": m.get("data")}))
            return
        if m["type"] == "call-leave":
            if mine is not None:
                self._remove(room, mine)
                await self.send_state(room)
            return
        if m["type"] == "call-pure":
            on = bool(m.get("on"))
            if mine is not None and on != room.call_pure:
                room.call_pure, room.call_pure_by = on, _display_name(rec)
                room.call_pure_paused = on and bool(m.get("paused"))
                self.hub.calllog.pure(room.group, rec["user"], on, room.call_pure_paused)
                await self.send_state(room)
            return
        if m["type"] == "call-media":
            if mine is not None:
                room.call[mine]["cam"], room.call[mine]["mic"] = bool(m.get("cam")), bool(m.get("mic"))
                room.call[mine]["photos"] = bool(m.get("photos"))
                self.hub.calllog.media(
                    room.group, room.call[mine]["user"], room.call[mine]["cam"], room.call[mine]["mic"]
                )
                await self.send_state(room)
            return
        if m["type"] == "call-join":
            await self.join(room, ws, m)

    async def join(self, room: Room, ws: web.WebSocketResponse, m: CallJoinIn) -> None:
        await self._warm_turn_cache(room, ws)
        async with room.join_lock:
            await self._join_locked(room, ws, m)

    async def _warm_turn_cache(self, room: Room, ws: web.WebSocketResponse) -> None:
        rec = room.clients.get(ws)
        if rec is not None and self.hub.turn is not None:
            await self.hub.turn.ice(rec["user"])

    async def _join_locked(self, room: Room, ws: web.WebSocketResponse, m: CallJoinIn) -> None:
        rec = room.clients.get(ws)
        if rec is None:
            return
        mine = self.owned(room, ws)
        cid = m.get("id")
        if not isinstance(cid, str) or not CALL_ID_RE.match(cid):
            await self.hub._send(ws, dump({"type": "call-error", "reason": "bad-id"}))
            return
        if mine == cid:
            await self.hub._send(ws, dump(await self.ok(room, cid, rec)))
            return
        existing = room.call.get(cid)
        if existing is not None and existing["user"] != rec["user"]:
            await self.hub._send(ws, dump({"type": "call-error", "reason": "id-taken"}))
            return
        if existing is None:
            for old, e in list(room.call.items()):
                if e["user"] == rec["user"] and e["grace"] and e.get("away"):
                    self._remove(room, old)
        switched = mine is not None
        resumed_pure = not room.call and m.get("resume") is True and m.get("pure") is True
        if resumed_pure:
            room.call_pure, room.call_pure_by, room.call_pure_paused = True, "", False
        if switched:
            room.call.pop(mine, None)
        cam, mic, photos = bool(m.get("cam")), bool(m.get("mic", True)), bool(m.get("photos"))
        if existing is not None:
            if existing["timer"] is not None:
                existing["timer"].cancel()
            existing.update(ws=ws, nick=rec["nick"], cam=cam, mic=mic, photos=photos, grace=False, timer=None)
            self.hub.calllog.reconnected(room.group, rec["user"])
        else:
            room.call[cid] = {
                "ws": ws,
                "user": rec["user"],
                "nick": rec["nick"],
                "cam": cam,
                "mic": mic,
                "photos": photos,
                "grace": False,
                "timer": None,
            }
            if switched:
                self.hub.calllog.reconnected(room.group, rec["user"])
            else:
                self.hub.calllog.joined(room.group, rec["user"], cam, mic, len(room.call))
        if resumed_pure:
            self.hub.calllog.pure(room.group, rec["user"], True, why="resume")
        await self.hub._send(ws, dump(await self.ok(room, cid, rec)))
        await self.send_state(room)

    @staticmethod
    def photos_all_on(room: Room) -> bool:
        return len(room.call) >= 2 and all(e.get("photos") for e in room.call.values())

    async def photo_frame(self, c: Conn, m: PhotoIn) -> None:
        """Relay a call photo's frames between the photographer and the subject.

        call-photo-req {to, rid} goes to the subject, else call-photo-no comes back. The subject answers with
        call-photo-part {rid, seq, data}... and call-photo-end {rid, w, h}, or call-photo-no {rid, reason}. p2p: the
        bytes go on the pair's data channel, and only call-photo-end {p2p} passes here.
        """
        room, ws = c.room, c.ws
        mine = self.owned(room, ws)
        rid = m.get("rid")
        if mine is None or not isinstance(rid, str) or not PHOTO_RID_RE.match(rid):
            return
        now = time.monotonic()
        for old in [r for r, p in room.photos.items() if now - p["t"] > PHOTO_TTL_S]:
            room.photos.pop(old, None)
        if m["type"] == "call-photo-req":
            to = m.get("to")
            to = to if isinstance(to, str) else ""
            me, target = room.call[mine], room.call.get(to)

            async def no(reason: str) -> None:
                await self.hub._send(ws, dump({"type": "call-photo-no", "from": to, "rid": rid, "reason": reason}))

            if target is None or to == mine or target["ws"] is None:
                return await no("gone")
            if not self.photos_all_on(room):
                return await no("not-everyone")
            if (
                rid in room.photos
                or now - me.get("photo_t", -1e9) < PHOTO_EVERY_S
                or sum(1 for p in room.photos.values() if p["from"] == mine) >= PHOTO_OPEN_MAX
            ):
                return await no("slow-down")
            me["photo_t"] = now
            room.photos[rid] = {"from": mine, "to": to, "t": now, "seq": 0, "bytes": 0}
            rec = room.clients.get(ws)
            fwd: PhotoReqOut = {
                "type": "call-photo-req",
                "from": mine,
                "rid": rid,
                "user": me["user"],
                "nick": (rec["nick"] if rec else "") or me["nick"],
            }
            if m.get("p2p") is True:
                fwd["p2p"] = True
            await self.hub._send(target["ws"], dump(fwd))
            return
        p = room.photos.get(rid)
        if p is None or p["to"] != mine:
            return
        req = room.call.get(p["from"])
        if req is None or req["ws"] is None:
            room.photos.pop(rid, None)
            return
        if m["type"] == "call-photo-part":
            data, seq = m.get("data"), m.get("seq")
            if (
                type(seq) is not int
                or seq != p["seq"]
                or not isinstance(data, str)
                or len(data) > PHOTO_PART_MAX_CHARS
                or p["bytes"] + len(data) > PHOTO_TOTAL_MAX
                or not PHOTO_B64_RE.match(data)
            ):
                room.photos.pop(rid, None)
                await self.hub._send(
                    req["ws"], dump({"type": "call-photo-no", "from": mine, "rid": rid, "reason": "garbled"})
                )
                return
            p["seq"] += 1
            p["bytes"] += len(data)
            p["t"] = now
            await self.hub._send(
                req["ws"], dump({"type": "call-photo-part", "from": mine, "rid": rid, "seq": seq, "data": data})
            )
            return
        room.photos.pop(rid, None)
        if m["type"] == "call-photo-end":

            def dim(v: object) -> int:
                return v if type(v) is int and 0 < v <= 20000 else 0

            end: PhotoEndOut = {
                "type": "call-photo-end",
                "from": mine,
                "rid": rid,
                "w": dim(m.get("w")),
                "h": dim(m.get("h")),
            }
            if m.get("p2p") is True:
                end["p2p"] = True
            await self.hub._send(req["ws"], dump(end))
        else:
            no_photo: PhotoNoOut = {
                "type": "call-photo-no",
                "from": mine,
                "rid": rid,
                "reason": _clean_field(m.get("reason"), 40) or "declined",
            }
            await self.hub._send(req["ws"], dump(no_photo))

    async def ok(self, room: Room, cid: str, rec: Client) -> CallOkOut:
        ok: CallOkOut = {"type": "call-ok", "id": cid, "peers": self.peers(room, cid)}
        ice = await self.ice(rec["user"])
        if ice:
            ok["ice"] = ice
            if self.hub.config.get("turnForce") and has_relay(ice):
                ok["relay"] = True
        probe = self.hub.probe
        if probe is not None and self.hub.config.get("relayProbe"):
            ok["probe"] = {"path": PROBE_PATH, "ticket": probe.ticket(rec["user"])}
        return ok

    async def ice(self, user: str) -> list[IceServer]:
        turn = self.hub.turn
        more = (await turn.ice(user) if turn is not None else None) or []
        have = {u for s in more for u in s["urls"]}
        stun = [u for u in clean_stun(self.hub.config.get("callStun")) if u not in have]
        ours: list[IceServer] = [{"urls": stun}] if stun else []
        return ours + more

    async def disconnect(self, room: Room, ws: web.WebSocketResponse) -> None:
        """The chat socket went away; the member keeps its slot for a grace, as the media may still be flowing.

        Firefox closes the socket of a page that reloads (1001) before that page can send its call-leave.
        """
        cid = self.owned(room, ws)
        if cid is None:
            return
        entry = room.call[cid]
        entry["ws"], entry["grace"] = None, True
        entry["away"] = away = ws.close_code == aiohttp.WSCloseCode.GOING_AWAY

        def expire() -> None:
            asyncio.ensure_future(self.expire(room, cid, entry))

        entry["timer"] = asyncio.get_running_loop().call_later(AWAY_GRACE_S if away else CALL_GRACE_S, expire)
        await self.send_state(room)

    async def expire(self, room: Room, cid: str, entry: CallMember) -> None:
        if room.call.get(cid) is entry and entry["grace"]:
            self._remove(room, cid, dropped=not entry.get("away"))
            await self.send_state(room)

    def _remove(self, room: Room, cid: str, dropped: bool = False) -> None:
        gone = room.call.pop(cid)
        if gone["timer"] is not None:
            gone["timer"].cancel()
        if not room.call:
            room.end_call()
        self.hub.calllog.left(room.group, gone["user"], len(room.call), dropped)

    def rosters(self) -> dict[str, list[RosterEntry]]:
        out: dict[str, list[RosterEntry]] = {}
        for g, room in self.hub.rooms.items():
            if room.call:
                out[g] = [
                    {"user": m["user"], "nick": m["nick"], "cam": m["cam"], "mic": m["mic"], "grace": m["grace"]}
                    for m in room.call.values()
                ]
        return out
