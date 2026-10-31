"""The chat hub: rooms, their sockets, history on disk, and the frames clients send."""
import asyncio, hashlib, json, logging, os, time
from collections import deque
import aiohttp
from aiohttp import web, WSMsgType
import config as cfgmod
import calltel
import profiles as profilesmod
import timeline as tlmod

from calls import CALL_GRACE_S, CALL_ID_RE, PHOTO_B64_RE, PHOTO_EVERY_S, PHOTO_FRAMES, PHOTO_OPEN_MAX, PHOTO_PART_MAX, PHOTO_RID_RE, PHOTO_TOTAL_MAX, PHOTO_TTL_S, RTC_KINDS, RTC_MAX_BYTES
from identity import IDENTITY_CACHE_BAD_S, IDENTITY_CACHE_MAX, IDENTITY_CACHE_OK_S, _TOKEN_RE
from rooms import _ROOM_ID_RE, room_allowed, room_lets_in, room_meta, room_name
from sfu import SFU_PATH
from stickers import clamp01, plan_sticker, prune_stickers, snap_scale, sticker_gate, sticker_note, sticker_ok, sticker_wire
from telemetry import rtt_new, rtt_next_ping, rtt_note_pong, rtt_summary
from wire import _CTRL_CHARS, _ITEM_ID_RE, _clean_field, _clean_text, _coerce_pos, _display_name, _normalize_color, _restore_entry, hist_wire, now_ms, reply_wire, sub_offset, toggle_reaction

log = logging.getLogger("watchparty")
ROOM_EMPTY_GRACE_S = 120
HISTORY_SAVE_DELAY_S = 1.0             # a burst of messages/reactions is one write
GROUP_ID_MAX = 128           # a SyncPlay GroupId is a 36-char GUID
# Each chat socket's frames go out through its own queue (Outbox), so a receiver that reads slowly
# or not at all delays only itself. Sizes are in characters, about bytes: every frame is ASCII
# JSON. The cap holds every photo a viewer may have open at once, plus everything else.
OUTBOX_MAX_BYTES = PHOTO_OPEN_MAX * PHOTO_TOTAL_MAX + (8 << 20)
OUTBOX_SEND_TIMEOUT_S = 30   # one frame not taken this long: the receiver is gone
PROFILE_SAVE_DELAY_S = 1.0   # a burst of /nick and /color is one profiles.json write
# Chat-socket round trip: the server pings each chat WebSocket and times the browser's
# protocol-level pong (automatic in every browser, so cached overlays need no change).
# It rides the same path as the media (tailscale serve -> this port), with no tailscale API.
WS_RTT_PING_S = 10
SUB_OFFSETS_MAX = 32            # items a room remembers an offset for
TIMELINE_FRAMES = ("tl-load", "tl-cmd", "tl-ready", "tl-wait", "tl-ended", "tl-player", "tl-shows")


class Room:
    def __init__(self, history):
        self.clients = {}              # ws -> {"user": str, "nick": str}
        self.history = deque(maxlen=int(history))
        self.typing = set()            # ws currently composing
        self._seq = 0
        # call id -> {ws, user, nick, cam, mic, grace, timer}. One entry per tab (a user with
        # two tabs is two peers); ws is None while the member is in grace.
        self.call = {}
        self.call_mode = None      # None (no call) | 'mesh' | 'sfu', decided by the first join
        self.photos = {}           # open photo request id -> {from, to, t, seq, bytes} (_photo_frame)
        # pure call (spec 2026-10-10 §2): the WHOLE call's screen mode -- anyone in the call turns it
        # on or off for everyone; who did it last and whether that paused the movie, for the notice
        self.call_pure = False
        self.call_pure_by = ""
        self.call_pure_paused = False
        self.group = ""                # set by Hub.room(); call telemetry is keyed by it
        self.expire = None             # TimerHandle while empty: wipes the room (Hub._arm_expire)
        self.stickers = []             # live stickers, oldest first (see plan_sticker)
        self.suboffsets = {}           # item id -> subtitle offset (s), one for the room; oldest first
        self.timeline = None           # timeline.Timeline for a party room (`room:` id), else None
        # a party room's name ({name, by, created}): a NAMED room is kept until someone deletes it (the
        # homepage lists it); an unnamed one (Watch together's) goes after roomGraceMin empty
        self.meta = {}
        self.active_at = time.time()   # last join/leave/play/chat: the homepage sorts by it
        self._sticker_seq = 0
        # call-joins one at a time: a first join awaits LiveKit's health check, and joins racing
        # through that await all passed the member limit
        self.join_lock = asyncio.Lock()

    def end_call(self):
        """The last member left: the next call starts fresh (mode decided again, not pure)."""
        self.call_mode = None
        self.call_pure, self.call_pure_by, self.call_pure_paused = False, "", False

    def next_id(self):
        self._seq += 1
        return str(self._seq)

    def find(self, mid):
        """History entry with this id, or None once it has aged out of the buffer."""
        return next((e for e in self.history if e["id"] == mid), None)


class HistoryStore:
    """history.json = {group: {"seq": n, "entries": [hist_wire(e), ...]}}; path None = memory only.
    seq is kept so ids keep counting up: a reply quote or reaction held by a client never
    points at a different message after a restart."""
    def __init__(self, path):
        self.path = path
        self._warned = False

    def load(self):
        if not self.path:
            return {}
        try:
            with open(self.path, encoding="utf-8") as f:
                data = json.load(f)
        except FileNotFoundError:
            return {}
        except Exception as e:
            log.warning("history.json unreadable (%s); starting with empty chat", e)
            return {}
        return data if isinstance(data, dict) else {}

    def write(self, rooms):
        if not self.path:
            return
        data = {}
        for g, r in rooms.items():
            tl = getattr(r, "timeline", None)
            tl = tl.to_json(now_ms()) if tl is not None else None
            meta = getattr(r, "meta", None) or {}
            if r.history or tl or meta.get("name"):
                data[g] = {"seq": r._seq, "entries": [hist_wire(e) for e in r.history]}
                if tl:
                    data[g]["timeline"] = tl
                if meta.get("name"):
                    data[g]["meta"] = meta
                    data[g]["active"] = getattr(r, "active_at", 0)
        tmp = self.path + ".tmp"
        try:
            # backslashreplace: a lone surrogate (UTF-8 can't encode one) is written as its JSON
            # escape and loads back as the same string; it used to fail every write, all rooms'
            with open(tmp, "w", encoding="utf-8", errors="backslashreplace") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, self.path)
            self._warned = False
        except (OSError, ValueError) as e:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            if not self._warned:
                log.warning("cannot write %s (%s); chat history will not survive a restart", self.path, e)
                self._warned = True


class Outbox:
    """One chat socket's outgoing frames, sent in order by their own task. A receiver that reads
    slowly (a call photo on a thin link) or not at all (a frozen tab, a wedged proxy) used to park
    the SENDER's read loop inside send_str, and with it every broadcast to the rest of the room.
    Now only this queue waits. Past OUTBOX_MAX_BYTES queued, or a frame not taken in
    OUTBOX_SEND_TIMEOUT_S, the socket is aborted -- abort, not close: close() waits for a write
    buffer that will never drain -- and its handler cleans up as for any other disconnect."""

    def __init__(self, ws, abort, label=""):
        self.ws, self._abort, self.label = ws, abort, label
        self.q = deque()
        self.size = 0                  # chars queued (frames are ASCII JSON: about bytes)
        self.dead = False
        self._wake = asyncio.Event()
        self.task = asyncio.create_task(self._run())

    def put(self, data):
        if self.dead:
            return
        self.size += len(data)
        if self.size > OUTBOX_MAX_BYTES:
            self.kill("its send queue passed %d" % OUTBOX_MAX_BYTES)
            return
        self.q.append(data)
        self._wake.set()

    async def _run(self):
        while not self.dead:
            if not self.q:
                self._wake.clear()
                await self._wake.wait()
                continue
            data = self.q.popleft()
            try:
                await asyncio.wait_for(self.ws.send_str(data), OUTBOX_SEND_TIMEOUT_S)
            except asyncio.TimeoutError:
                self.kill("a frame waited %d s to be taken" % OUTBOX_SEND_TIMEOUT_S)
                return
            except Exception:
                self.kill("")              # already closing: its handler is on the way out
                return
            self.size -= len(data)

    def kill(self, why):
        if self.dead:
            return
        self.dead = True
        self.q.clear()
        self.size = 0
        if why:
            log.info("dropping a chat socket (%s): %s", self.label, why)
        try:
            self._abort()
        except Exception:
            pass

    def close(self):
        self.dead = True
        self.q.clear()
        self.task.cancel()

    async def flush(self, timeout):
        """Wait (up to timeout s) until everything queued has been sent (size counts a frame until
        its send returns)."""
        end = time.monotonic() + timeout
        while self.size > 0 and not self.dead and time.monotonic() < end:
            await asyncio.sleep(0.02)


class Hub:
    """Transport-agnostic room routing. `config` is the live config dict (read each use)."""
    def __init__(self, config, profiles=None, calllog=None, sfu=None, history=None, identify=None):
        self.config = config
        self.rooms = {}
        self.history = history if history is not None else HistoryStore(None)
        self._save_timer = None
        self._profile_timer = None
        self.outboxes = {}               # ws -> Outbox, for every chat socket past its hello
        # async token -> the Jellyfin account's name ("" = not a user's token, None = Jellyfin
        # can't be asked now). None: the hello's own user name is trusted (tests; JELLYFIN_AUTH off).
        self.identify = identify
        self._id_cache = {}              # sha256(token) -> (name, expires)
        self._refused_logged = {}        # (ip, reason) -> when a refused hello was last logged
        self.sfu = sfu                   # Sfu, or None: calls are always the mesh
        # Call sessions/stats/events for the admin page (calltel.py); a throwaway in tests.
        self.calllog = calllog if calllog is not None else calltel.CallLog(None)
        # Nickname + color, persisted. Replaces the old process-lifetime `nicks` dict: a
        # deploy kickstarts the agent, and losing everyone's identity on every ship was the
        # whole reason this exists.
        self.profiles = profiles if profiles is not None else profilesmod.ProfileStore(None)
        self._profile_warned_unpersisted = False  # mirrors config_state.warned_unpersisted below
        self.emotes = None               # EmoteCache (set by make_app): sticker names are checked against it
        self.build = ""                  # web_build() of the files served (create_app): tabs on older code offer a reload
        self.sticker_rate = {}           # user -> sticker_gate state; per USER so extra tabs don't help
        self.deleted = {}                # party room group -> monotonic time its "deleted" stands until
        self._bg = set()                 # background tasks (let_go), held so they aren't collected

    def _note_profile_persist(self):
        """Warn once on the transition into a failing profiles.json -- not on every nick/color
        write, or an unwritable path floods the log. Mirrors refresh_emotes' use of
        config_state["warned_unpersisted"]. This failure is otherwise silent: each browser
        re-seeds nick/color from localStorage on every hello, so a single-device session looks
        and survives restarts fine either way -- the only real symptom is that cross-device
        sync, the entire point of profiles.json, never happens."""
        if self.profiles.last_error:
            if not self._profile_warned_unpersisted:
                log.warning("cannot persist profiles (%s); nickname/color changes will not "
                            "survive a restart or sync to other devices", self.profiles.last_error)
                self._profile_warned_unpersisted = True
        else:
            self._profile_warned_unpersisted = False

    def save_profiles(self):
        """profiles.json once a burst of /nick, /color and hello seeds has settled: each used to
        rewrite the whole file synchronously on the event loop, as fast as frames arrived."""
        if self._profile_timer is None:
            self._profile_timer = asyncio.get_running_loop().call_later(PROFILE_SAVE_DELAY_S,
                                                                        self.flush_profiles)

    def flush_profiles(self):
        if self._profile_timer is not None:
            self._profile_timer.cancel()
            self._profile_timer = None
        self.profiles.save()
        self._note_profile_persist()

    def _log_refusal(self, reason, group, ip):
        """Once a minute per address and reason: a tab still running an overlay from before
        identity checks retries every couple of seconds until it is reloaded."""
        now, key = time.monotonic(), (ip, reason)
        if now - self._refused_logged.get(key, -1e9) < 60:
            return
        if len(self._refused_logged) > 256:
            self._refused_logged.clear()
        self._refused_logged[key] = now
        log.info("hello refused (%s) group=%s ip=%s", reason, group, ip)

    async def _whoami(self, token):
        """The Jellyfin account a hello's token belongs to (cached per token hash): its name, ""
        to refuse, or None when Jellyfin can't be asked -- never cached, so the next try asks."""
        if not isinstance(token, str) or not _TOKEN_RE.match(token):
            return ""
        now = time.monotonic()
        key = hashlib.sha256(token.encode("utf-8")).hexdigest()
        hit = self._id_cache.get(key)
        if hit is not None and hit[1] > now:
            return hit[0]
        name = await self.identify(token)
        if name is None:
            return None
        name = _clean_field(name, 64)
        self._id_cache.pop(key, None)
        if len(self._id_cache) >= IDENTITY_CACHE_MAX:
            for k in [k for k, v in self._id_cache.items() if v[1] <= now]:
                del self._id_cache[k]
            while len(self._id_cache) >= IDENTITY_CACHE_MAX:
                del self._id_cache[next(iter(self._id_cache))]       # the oldest entry
        self._id_cache[key] = (name, now + (IDENTITY_CACHE_OK_S if name else IDENTITY_CACHE_BAD_S))
        return name

    async def _send_profile(self, room, user):
        """Push the authoritative profile to every connection of `user` in this room, and
        re-sync their per-connection records so the roster and later messages agree."""
        prof = self.profiles.get(user)
        data = json.dumps({"type": "profile", "nick": prof["nick"], "color": prof["color"]})
        for ws, rec in list(room.clients.items()):
            if rec["user"] != user:
                continue
            rec["nick"] = prof["nick"]
            rec["color"] = prof["color"]
            await self._send(ws, data)

    # ---- chat history on disk (HistoryStore) and the empty-room wipe ----
    def restore_history(self):
        """Rooms from history.json, each armed to be wiped if nobody comes back to it."""
        for group, d in self.history.load().items():
            if not isinstance(d, dict) or not isinstance(d.get("entries"), list):
                continue
            r = self.room(str(group))
            for e in d["entries"]:
                ent = _restore_entry(e)
                if ent is not None:
                    r.history.append(ent)
            try:
                r._seq = max(int(d.get("seq") or 0), r._seq)
            except (TypeError, ValueError):
                pass
            if r.timeline is not None and d.get("timeline"):
                r.timeline = tlmod.Timeline.from_json(d["timeline"])
            if tlmod.is_room(r.group):
                r.meta = room_meta(d.get("meta"))
                if isinstance(d.get("active"), (int, float)):
                    r.active_at = float(d["active"])
            self._arm_expire(r.group, r)         # (nobody's in a room just restored; a named one isn't armed)

    def save_history(self):
        if self._save_timer is None:
            self._save_timer = asyncio.get_running_loop().call_later(HISTORY_SAVE_DELAY_S, self.flush_history)

    def flush_history(self):
        if self._save_timer is not None:
            self._save_timer.cancel()
            self._save_timer = None
        self.history.write(self.rooms)

    def _arm_expire(self, group, room):
        if room.expire is not None:
            room.expire.cancel()
            room.expire = None
        if room.meta.get("name"):
            return                                   # a named party room stays until it's deleted
        def expire():
            room.expire = None
            if not room.clients and self.rooms.get(group) is room:
                self.rooms.pop(group, None)
                self.save_history()
        grace = ROOM_EMPTY_GRACE_S
        if tlmod.is_room(group):
            grace = 60 * self.config.get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])
        room.expire = asyncio.get_running_loop().call_later(grace, expire)

    async def _suboffset_frame(self, room, ws, user, m):
        """One subtitle offset per item for the whole room: kept (for a page that joins later) and sent
        to everyone, the sender too -- two people tuning at once both end on the server's last word."""
        item, s = m.get("item"), sub_offset(m.get("s"))
        if not (isinstance(item, str) and _ITEM_ID_RE.match(item)) or s is None:
            return
        room.suboffsets.pop(item, None)
        room.suboffsets[item] = s
        while len(room.suboffsets) > SUB_OFFSETS_MAX:
            room.suboffsets.pop(next(iter(room.suboffsets)))
        rec = room.clients.get(ws) or {}
        await self._broadcast(room, {"type": "suboffset", "item": item, "s": s, "user": user,
                                     "nick": _display_name(rec) if rec else user})

    async def _sticker_frame(self, room, ws, user, mtype, m):
        now = time.monotonic()
        prune_stickers(room.stickers, now)
        if mtype == "unsticker":
            sid = str(m.get("id") or "")
            st = next((x for x in room.stickers if x["id"] == sid), None)
            if st is not None and st["user"] == user:
                room.stickers.remove(st)
                await self._broadcast(room, {"type": "unsticker", "id": sid})
            return
        names = self.emotes.merged if self.emotes is not None else {}
        e = m.get("e")
        scale = snap_scale(m.get("s"))

        async def no(reason, retry_ms=0):
            await self._send(ws, json.dumps({"type": "sticker-no", "reason": reason,
                                                   "retry_ms": retry_ms}))
        if scale is None or not sticker_ok(e, names, self.config.get("reactionSet", [])):
            return await no("bad")
        rate = self.sticker_rate.setdefault(user, {"times": [], "until": 0.0})
        wait = sticker_gate(rate, now)
        if wait:
            return await no("cooldown", wait)
        ok, evict = plan_sticker(room.stickers, user, scale * scale)
        if not ok:
            return await no("full")
        sticker_note(rate, now)
        room.stickers = [x for x in room.stickers if x["id"] not in evict]
        room._sticker_seq += 1
        rec = room.clients.get(ws) or {}
        st = {"id": "s%d" % room._sticker_seq, "e": e, "x": clamp01(m.get("x")),
              "y": clamp01(m.get("y")), "s": scale, "cost": scale * scale, "user": user,
              "nick": rec.get("nick", ""), "color": rec.get("color", ""), "t": now}
        room.stickers.append(st)
        await self._broadcast(room, dict(sticker_wire(st, now), type="sticker", evicted=evict))

    def room(self, group):
        r = self.rooms.get(group)
        if r is None:
            r = self.rooms[group] = Room(self.config.get("historySize", 50))
            r.group = group
            if tlmod.is_room(group):
                r.timeline = tlmod.Timeline()
        return r

    # ---- party room timeline (timeline.py; spec 2026-10-30 §5) ----
    def _players(self, room):
        return {id(w) for w, rec in room.clients.items() if rec.get("player")}

    async def _send_timeline(self, room):
        room.active_at = time.time()
        self.save_history()          # a restart (deploy) mid-party keeps the place
        await self._broadcast(room, dict(room.timeline.wire(), type="timeline", now=now_ms()))

    async def _room_meta_frame(self, room, user, m):
        """room-meta: Edit room. Anyone in it renames it (a name keeps it until it's deleted; no name
        makes it a passing one again, wiped once empty for roomGraceMin, and open to anyone). Only its
        creator changes who may join (access, allowed); anyone no longer allowed is let go."""
        if room.timeline is None:
            return
        old = dict(room.meta)
        meta = dict(room.meta)
        if "name" in m:
            meta["name"] = room_name(m.get("name"))
        creator = meta.get("by") or user
        if "access" in m and user == creator:
            if m.get("access") == "list":
                meta["access"], meta["allowed"] = "list", room_allowed(m.get("allowed"))
            else:
                meta.pop("access", None)
                meta.pop("allowed", None)
        meta = room_meta(dict(meta, by=creator, created=meta.get("created") or int(time.time())))
        if meta == old:
            return
        room.meta = meta
        self.save_history()
        await self._broadcast(room, {"type": "room-meta", "meta": room.meta, "user": user})
        for ws, rec in list(room.clients.items()):
            if not room_lets_in(room, rec["user"]):
                self.let_go(ws, {"type": "error", "reason": "not-invited", "by": meta.get("by", ""), "name": meta.get("name", "")})

    def let_go(self, ws, frame):
        """Send one last frame, then close the socket: in a task of its own, so whoever caused it (an
        editor's read loop, an HTTP handler) isn't held while the frame drains (review R6)."""
        box = self.outboxes.get(ws)
        if box is not None:
            box.put(json.dumps(frame))
        async def close():
            if box is not None:
                await box.flush(1.0)
            try:
                await ws.close()
            except Exception:
                pass
        task = asyncio.create_task(close())
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    async def _timeline_frame(self, room, ws, user, mtype, m):
        tl = room.timeline
        rec = room.clients.get(ws)
        if tl is None or rec is None:
            return
        if mtype == "tl-player":
            # a page whose player gave up stops counting (like leaving), and counts again on Retry
            rec["player"] = m.get("on") is True
            if not rec["player"] and tl.leave(now_ms(), self._players(room), id(ws)):
                await self._send_timeline(room)
            return
        if mtype == "tl-shows":
            # the room's shows aren't playback: any member edits them, a page whose player failed too
            # (review R2: a non-player's edits were dropped, so Edit room half-saved)
            if tl.shows_edit(m.get("op"), m.get("series"), m.get("next"), m.get("index"), user, m.get("shows")):
                await self._send_timeline(room)
            return
        if not rec.get("player"):
            return
        now, players, who, rev = now_ms(), self._players(room), (user, _display_name(rec)), m.get("rev")
        if mtype == "tl-load":
            changed = tl.load(now, players, who, m.get("item"), m.get("pos"), m.get("audio"), m.get("sub"),
                              m.get("queue"), m.get("play", True) is not False)
        elif mtype == "tl-cmd":
            changed = tl.command(now, players, who, m.get("op"), m.get("pos"), rev)
        elif mtype == "tl-ready":
            changed = tl.mark_ready(now, players, id(ws), rev)
        elif mtype == "tl-wait":
            changed = tl.wait(now, players, id(ws), who, rev, m.get("on") is True)
        else:                                    # tl-ended
            changed = tl.ended(now, players, who, rev)
        if changed:
            await self._send_timeline(room)
        elif mtype in ("tl-load", "tl-cmd"):
            # dropped (stale seek, nothing to do): the sender gets the room's real state back
            await self._send(ws, json.dumps(dict(tl.wire(), type="timeline", now=now)))

    def _present(self, room):
        out, seen = [], set()
        for rec in room.clients.values():
            u = rec["user"]
            if u in seen:
                continue
            seen.add(u)
            out.append(_display_name(rec))
        return out

    # ---- voice/video call roster + signaling relay ----
    def _call_view(self, room):
        members = []
        for cid, m in room.call.items():
            rec = room.clients.get(m["ws"]) if m["ws"] is not None else None
            nick = rec["nick"] if rec is not None else m["nick"]
            members.append({"id": cid, "user": m["user"], "nick": nick,
                            "cam": m["cam"], "mic": m["mic"], "grace": m["grace"],
                            "photos": bool(m.get("photos"))})
        return {"members": members, "limit": self.config.get("callMaxMembers"),
                "mode": room.call_mode or "mesh",
                "pure": room.call_pure, "pureBy": room.call_pure_by, "purePaused": room.call_pure_paused,
                # routing is on here: clients warm the SDK on Join only then
                "sfu": bool(self.config.get("callSfu") and self.sfu is not None and self.sfu.configured)}

    async def _call_state(self, room):
        await self._broadcast(room, dict({"type": "call-state"}, **self._call_view(room)))

    @staticmethod
    def _call_owned(room, ws):
        return next((cid for cid, m in room.call.items() if m["ws"] is ws), None)

    @staticmethod
    def _call_peers(room, cid):
        return [c for c, x in room.call.items() if c != cid and not x["grace"]]

    async def _call_frame(self, room, ws, mtype, m, raw):
        rec = room.clients.get(ws)
        if rec is None:
            return
        mine = self._call_owned(room, ws)
        if mtype == "rtc":
            if len(raw.encode("utf-8")) > RTC_MAX_BYTES or m.get("kind") not in RTC_KINDS:
                return
            to = room.call.get(m.get("to")) if isinstance(m.get("to"), str) else None
            if mine is None or to is None or to["grace"] or m.get("to") == mine:
                return
            await self._send(to["ws"], json.dumps(
                {"type": "rtc", "from": mine, "kind": m["kind"], "data": m.get("data")}))
            return
        if mtype == "call-leave":
            if mine is not None:
                gone = room.call.pop(mine, None)
                if not room.call:
                    room.end_call()
                self.calllog.left(room.group, gone["user"] if gone else rec["user"], len(room.call))
                await self._call_state(room)
            return
        if mtype == "call-sfu-fail":
            # A member can't use the SFU (media unreachable, SDK failed, LiveKit gone): the whole
            # room moves to the mesh -- one person who can't reach it is enough, it's their path.
            if mine is not None and room.call_mode == "sfu":
                await self._call_fallback(room, rec["user"], m.get("reason"))
            return
        if mtype == "call-pure":
            # pure call on/off for everyone in the call (only a member may switch it); paused =
            # whether the switcher's page paused the group's playback (said in everyone's notice)
            on = bool(m.get("on"))
            if mine is not None and on != room.call_pure:
                room.call_pure, room.call_pure_by = on, _display_name(rec)
                room.call_pure_paused = on and bool(m.get("paused"))
                await self._call_state(room)
            return
        if mtype == "call-media":
            if mine is not None:
                room.call[mine]["cam"], room.call[mine]["mic"] = bool(m.get("cam")), bool(m.get("mic"))
                if "photos" in m:                    # older clients never send it: they stay off
                    room.call[mine]["photos"] = bool(m.get("photos"))
                self.calllog.media(room.group, room.call[mine]["user"], room.call[mine]["cam"], room.call[mine]["mic"])
                await self._call_state(room)
            return
        if mtype == "call-join":
            async with room.join_lock:
                await self._call_join(room, ws, m)

    async def _call_join(self, room, ws, m):
        """call-join {id, cam?, mic?}, under room.join_lock."""
        rec = room.clients.get(ws)
        if rec is None:
            return
        mine = self._call_owned(room, ws)
        cid = m.get("id")
        if not isinstance(cid, str) or not CALL_ID_RE.match(cid):
            await self._send(ws, json.dumps({"type": "call-error", "reason": "bad-id"}))
            return
        if mine == cid:                                      # already in with this id
            # A routed member asking again (its LiveKit connection was lost): if LiveKit itself is
            # gone, move the room to the mesh now instead of letting everyone time out.
            if room.call_mode == "sfu" and m.get("mode") == "sfu" and not await self.sfu.healthy():
                await self._call_fallback(room, rec["user"], "LiveKit unreachable")
            await self._send(ws, json.dumps(self._call_ok(room, cid, rec)))
            return
        existing = room.call.get(cid)
        if existing is not None and existing["user"] != rec["user"]:
            await self._send(ws, json.dumps({"type": "call-error", "reason": "id-taken"}))
            return
        if existing is None:
            limit = self.config.get("callMaxMembers")
            # grace members still count: their media may be flowing, the slot is theirs
            if limit is not None and len(room.call) - (1 if mine is not None else 0) >= limit:
                await self._send(ws, json.dumps({"type": "call-full", "limit": limit}))
                return
        switched = mine is not None
        # a resume into an empty call (the server restarted) brings the call's pure mode back
        if not room.call and m.get("mode") is not None and m.get("pure") is True:
            room.call_pure, room.call_pure_by, room.call_pure_paused = True, "", False
        if switched:                                         # this tab switched ids: one entry per tab
            room.call.pop(mine, None)
        fell_back = await self._call_pick_mode(room, m, rec["user"], existing is not None)
        cam, mic, photos = bool(m.get("cam")), bool(m.get("mic", True)), bool(m.get("photos"))
        if existing is not None:
            # Takeover by the same user (reconnect, in grace or with the old socket not yet
            # noticed dead): repoint in place, so roster order and the slot are kept.
            if existing["timer"] is not None:
                existing["timer"].cancel()
            existing.update(ws=ws, nick=rec["nick"], cam=cam, mic=mic, photos=photos, grace=False, timer=None)
            self.calllog.reconnected(room.group, rec["user"])      # a reconnect, not a join
        else:
            room.call[cid] = {"ws": ws, "user": rec["user"], "nick": rec["nick"], "cam": cam,
                              "mic": mic, "photos": photos, "grace": False, "timer": None}
            if switched:
                self.calllog.reconnected(room.group, rec["user"])
            else:
                self.calllog.joined(room.group, rec["user"], cam, mic, len(room.call))
        await self._send(ws, json.dumps(self._call_ok(room, cid, rec)))
        await self._call_state(room)
        if fell_back:
            self.calllog.client_event(None, room.group, rec["user"],
                                      {"ev": "sfu-fallback", "detail": "joined without SFU support"})

    @staticmethod
    def _photos_all_on(room):
        return len(room.call) >= 2 and all(e.get("photos") for e in room.call.values())

    async def _photo_frame(self, room, ws, mtype, m):
        """Call photos. call-photo-req {to, rid} from the photographer: forwarded to the subject
        (with the photographer's server-stamped name) only when both are in the call, the subject
        isn't in grace and EVERYONE in the call has photos on, within a per-photographer rate;
        else call-photo-no back. The subject answers with call-photo-part {rid, seq, data}... and
        call-photo-end {rid, w, h}, or call-photo-no {rid, reason}: relayed only for a request
        this server forwarded, from its subject, in sequence and size-capped, to the requester.
        p2p (both on current code, mesh): the requester's req says it takes the bytes on the pair's
        own data channel; the subject then sends them there and only call-photo-end {p2p} here."""
        mine = self._call_owned(room, ws)
        rid = m.get("rid")
        if mine is None or not isinstance(rid, str) or not PHOTO_RID_RE.match(rid):
            return
        now = time.monotonic()
        for old in [r for r, p in room.photos.items() if now - p["t"] > PHOTO_TTL_S]:
            room.photos.pop(old, None)
        if mtype == "call-photo-req":
            to = m.get("to") if isinstance(m.get("to"), str) else ""
            me, target = room.call[mine], room.call.get(to)
            reason = None
            if target is None or to == mine or target["grace"]:
                reason = "gone"
            elif not self._photos_all_on(room):
                reason = "not-everyone"
            elif (rid in room.photos or now - me.get("photo_t", -1e9) < PHOTO_EVERY_S
                  or sum(1 for p in room.photos.values() if p["from"] == mine) >= PHOTO_OPEN_MAX):
                reason = "slow-down"
            if reason is not None:
                await self._send(ws, json.dumps({"type": "call-photo-no", "from": to, "rid": rid, "reason": reason}))
                return
            me["photo_t"] = now
            room.photos[rid] = {"from": mine, "to": to, "t": now, "seq": 0, "bytes": 0}
            rec = room.clients.get(ws) or {}
            fwd = {"type": "call-photo-req", "from": mine, "rid": rid, "user": me["user"],
                   "nick": rec.get("nick") or me.get("nick") or ""}
            if m.get("p2p") is True:          # the requester takes the bytes on the pair's photo channel
                fwd["p2p"] = True
            await self._send(target["ws"], json.dumps(fwd))
            return
        p = room.photos.get(rid)
        if p is None or p["to"] != mine:
            return
        req = room.call.get(p["from"])
        if req is None or req["ws"] is None:              # the photographer left or dropped
            room.photos.pop(rid, None)
            return
        if mtype == "call-photo-part":
            data, seq = m.get("data"), m.get("seq")
            if (type(seq) is not int or seq != p["seq"] or not isinstance(data, str)
                    or len(data) > PHOTO_PART_MAX or p["bytes"] + len(data) > PHOTO_TOTAL_MAX
                    or not PHOTO_B64_RE.match(data)):
                room.photos.pop(rid, None)
                await self._send(req["ws"], json.dumps({"type": "call-photo-no", "from": mine, "rid": rid, "reason": "garbled"}))
                return
            p["seq"] += 1
            p["bytes"] += len(data)
            p["t"] = now                                  # a slow uplink keeps it open while it moves
            await self._send(req["ws"], json.dumps({"type": "call-photo-part", "from": mine, "rid": rid,
                                                          "seq": seq, "data": data}))
            return
        room.photos.pop(rid, None)
        if mtype == "call-photo-end":
            dim = lambda v: v if type(v) is int and 0 < v <= 20000 else 0
            out = {"type": "call-photo-end", "from": mine, "rid": rid, "w": dim(m.get("w")), "h": dim(m.get("h"))}
            if m.get("p2p") is True:          # the bytes went peer to peer: this only closes the request
                out["p2p"] = True
        else:
            out = {"type": "call-photo-no", "from": mine, "rid": rid, "reason": _clean_field(m.get("reason"), 40) or "declined"}
        await self._send(req["ws"], json.dumps(out))

    def _call_ok(self, room, cid, rec):
        ok = {"type": "call-ok", "id": cid, "peers": self._call_peers(room, cid),
              "mode": room.call_mode or "mesh"}
        if room.call_mode == "sfu":
            ok["sfu"] = {"path": SFU_PATH,
                         "token": self.sfu.token(cid, _display_name(rec), "wp-" + str(room.group))}
        return ok

    async def _call_pick_mode(self, room, m, user, takeover):
        """Set room.call_mode for a join. The FIRST member decides (SFU when switched on, set up,
        healthy and the client can do it; after a server restart the rejoining client's own
        mode is kept, so a room that already fell back stays on the mesh). A later member who
        can't do SFU moves the room to the mesh. Returns True when this join caused that."""
        can = m.get("sfu") is True
        if not room.call or room.call_mode is None:
            hint = m.get("mode")
            use = (can and hint != "mesh" and self.sfu is not None and bool(self.config.get("callSfu"))
                   and await self.sfu.healthy())
            # several first joins can race through the health check (everyone resuming after a
            # restart): the first to finish decides, the others follow it
            if room.call_mode is None:
                room.call_mode = "sfu" if use else "mesh"
            if room.call_mode == "sfu" and not can:
                room.call_mode = "mesh"
                return True
            return False
        if room.call_mode == "sfu" and not can and not takeover:
            room.call_mode = "mesh"
            return True
        return False

    async def _call_fallback(self, room, user, reason):
        room.call_mode = "mesh"
        self.calllog.client_event(None, room.group, user,
                                  {"ev": "sfu-fallback", "detail": str(reason or "client report")[:200]})
        await self._call_state(room)

    async def _call_disconnect(self, room, ws):
        """The chat socket went away. Media may still be flowing peer-to-peer, so the member
        keeps its slot (and counts toward the limit) for CALL_GRACE_S, awaiting a rejoin with
        the same id. A socket whose entry was already taken over owns nothing: no-op."""
        cid = self._call_owned(room, ws)
        if cid is None:
            return
        entry = room.call[cid]
        entry["ws"], entry["grace"] = None, True

        def expire():
            asyncio.ensure_future(self._call_expire(room, cid, entry))
        entry["timer"] = asyncio.get_running_loop().call_later(CALL_GRACE_S, expire)
        await self._call_state(room)

    async def _call_expire(self, room, cid, entry):
        if room.call.get(cid) is entry and entry["grace"]:
            room.call.pop(cid, None)
            if not room.call:
                room.end_call()
            self.calllog.left(room.group, entry["user"], len(room.call), dropped=True)
            await self._call_state(room)

    def _typing_payload(self, room):
        users = []
        for ws in room.typing:
            rec = room.clients.get(ws)
            if rec is not None:
                users.append({"user": rec["user"], "name": _display_name(rec)})
        return {"type": "typing", "users": users}

    async def _send(self, ws, data):
        """Queue one frame for `ws` on its Outbox: never waits for the receiver. A socket that
        can't take its frames is aborted there, and its own handler removes it from the room."""
        box = self.outboxes.get(ws)
        if box is not None:
            box.put(data)

    async def _broadcast(self, room, obj, exclude=None):
        data = json.dumps(obj)
        for ws in list(room.clients):
            if ws is not exclude:
                await self._send(ws, data)

    async def broadcast_all(self, obj):
        """Send to every client in every room. Used for emote-map invalidation, which is
        room-independent — unlike chat, which is always scoped to one room."""
        for room in list(self.rooms.values()):
            await self._broadcast(room, obj)

    def call_rosters(self):
        """{group: [{user, nick, cam, mic, grace}]} for rooms with a call (admin Calls section)."""
        out = {}
        for g, room in self.rooms.items():
            if room.call:
                out[g] = [{"user": m["user"], "nick": m["nick"], "cam": m["cam"], "mic": m["mic"],
                           "grace": m["grace"]} for m in room.call.values()]
        return out

    def latency_rows(self):
        """Per chat connection: {user, ip, rttMs, jitterMs, lastMs, n} (for /live.json)."""
        rows = []
        for room in self.rooms.values():
            for rec in room.clients.values():
                summ = rtt_summary(rec.get("lat", {}).get("rtts", ()))
                if summ:
                    rows.append(dict(summ, user=rec.get("user", ""), ip=rec.get("ip", "")))
        rows.sort(key=lambda r: (r["user"], r["ip"]))
        return rows

    async def _rtt_ping_loop(self, ws, lat):
        await asyncio.sleep(1)          # first number quickly, then every WS_RTT_PING_S
        while not ws.closed:
            try:
                await ws.ping(rtt_next_ping(lat, time.monotonic()))
            except Exception:           # socket went away between the check and the send
                return
            await asyncio.sleep(WS_RTT_PING_S)

    async def handle(self, ws, ip="", abort=None):
        """One chat socket, hello to goodbye. abort: drops the connection at once (the Outbox's
        last resort for a socket that stopped reading)."""
        group = user = None
        room = None
        lat = rtt_new()
        pinger = None
        try:
            first = await ws.receive()
            while first.type in (WSMsgType.PING, WSMsgType.PONG):   # autoping is off
                if first.type == WSMsgType.PING:
                    await ws.pong(first.data)
                first = await ws.receive()
            if first.type != WSMsgType.TEXT:
                return
            hello = json.loads(first.data)
            if isinstance(hello, dict):
                group = _clean_field(hello.get("groupId"), GROUP_ID_MAX)
            if not isinstance(hello, dict) or hello.get("type") != "hello" or not group:
                await ws.send_str(json.dumps({"type": "error", "reason": "bad-hello"}))
                return
            if self.identify is not None:
                # The page's own Jellyfin sign-in decides who this is; the hello's `user` is
                # only what the page believes (and anyone can type any name there).
                user = await self._whoami(hello.get("token"))
                if not user:
                    reason = "auth" if user == "" else "auth-unavailable"
                    self._log_refusal(reason, group, ip)
                    await ws.send_str(json.dumps({"type": "error", "reason": reason}))
                    return
            else:
                user = _clean_field(hello.get("user"), 64) or "guest"
            if tlmod.is_room(group):
                rid = group[len(tlmod.ROOM_PREFIX):]
                if not _ROOM_ID_RE.match(rid):              # (review R4: only ids the rest of the server takes)
                    await ws.send_str(json.dumps({"type": "error", "reason": "bad-hello"}))
                    return
                gone = self.deleted.get(group)
                if gone is not None and gone > time.monotonic():   # (review R5: a late reconnect brought it back)
                    await ws.send_str(json.dumps({"type": "error", "reason": "room-deleted"}))
                    return
            existing = self.rooms.get(group)
            if existing is not None and not room_lets_in(existing, user):
                self._log_refusal("not-invited", group, ip)
                await ws.send_str(json.dumps({"type": "error", "reason": "not-invited",
                                              "by": existing.meta.get("by", ""), "name": existing.meta.get("name", "")}))
                return
            prof = self.profiles.get(user)
            nick, color = prof["nick"], prof["color"]
            seed_nick = _clean_field(hello.get("nick"), 64)
            seed_color = _normalize_color(hello.get("color"))
            # One-time migration: a browser that still holds the old localStorage identity
            # hands it over the first time the server has nothing for this user. Decided
            # per FIELD via has(), not on whether nick/color is currently empty -- a
            # deliberate reset to "" must not look like "never set" and get re-adopted from
            # a stale seed (see profiles.has docstring).
            if not self.profiles.has(user, "nick") and seed_nick:
                nick = seed_nick
                self.profiles.set_nick(user, nick, save=False)
                self.save_profiles()
            if not self.profiles.has(user, "color") and seed_color:
                color = seed_color
                self.profiles.set_color(user, color, save=False)
                self.save_profiles()
            self.profiles.touch(user)
            room = self.room(group)
            if room.expire is not None:          # someone came back before the wipe
                room.expire.cancel()
                room.expire = None
            box = self.outboxes[ws] = Outbox(ws, abort or (lambda: None), "user=%s group=%s" % (user, group))
            # joined goes first on the queue: nothing may be sent to this socket before it
            # player: a party room page with a player (only those count for the timeline's waits)
            room.active_at = time.time()
            room.clients[ws] = {"user": user, "nick": nick, "color": color, "ip": ip, "lat": lat,
                                "player": hello.get("player") is True}
            box.put(json.dumps({
                "type": "joined", "room": group, "you": user,
                "nick": nick,
                "color": color,
                "history": [hist_wire(e) for e in room.history],
                "present": self._present(room),
                "reactionSet": list(self.config.get("reactionSet", [])),
                "emoteRev": self.config.get("emoteRev", 0),
                "build": self.build,
                "call": self._call_view(room),
                "stickers": [sticker_wire(st, time.monotonic())
                             for st in prune_stickers(room.stickers, time.monotonic())],
                "suboffsets": dict(room.suboffsets),
                "timeline": room.timeline.wire() if room.timeline is not None else None,
                "meta": dict(room.meta) if room.timeline is not None else None,
                "now": now_ms(),
            }))
            await self._broadcast(room, {"type": "present", "users": self._present(room)}, exclude=ws)
            log.info("join group=%s user=%s clients=%d", group, user, len(room.clients))
            pinger = asyncio.create_task(self._rtt_ping_loop(ws, lat))
            async for msg in ws:
                if msg.type == WSMsgType.PONG:
                    rtt_note_pong(lat, msg.data, time.monotonic())
                    continue
                if msg.type == WSMsgType.PING:
                    await ws.pong(msg.data)
                    continue
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    m = json.loads(msg.data)
                except Exception:
                    continue
                mtype = m.get("type")
                if mtype in ("sticker", "unsticker"):
                    await self._sticker_frame(room, ws, user, mtype, m)
                    continue
                if mtype == "react":
                    emoji = m.get("emoji")
                    mid = str(m.get("id") or "")
                    if emoji not in self.config.get("reactionSet", []):
                        continue
                    entry = room.find(mid)
                    if entry is None:
                        continue
                    toggle_reaction(entry["reactions"], emoji, user)
                    self.save_history()
                    await self._broadcast(room, {
                        "type": "react", "id": mid, "emoji": emoji,
                        "users": sorted(entry["reactions"].get(emoji, set())),
                    })
                    continue
                if mtype == "nick":
                    rec = room.clients.get(ws)
                    if rec is not None:
                        self.profiles.set_nick(user, _clean_field(m.get("nick"), 64), save=False)
                        self.save_profiles()
                        await self._send_profile(room, user)
                        await self._broadcast(room, {"type": "present", "users": self._present(room)})
                    continue
                if mtype == "color":
                    rec = room.clients.get(ws)
                    if rec is not None:
                        self.profiles.set_color(user, _normalize_color(m.get("color")), save=False)
                        self.save_profiles()
                        await self._send_profile(room, user)
                    continue
                if mtype == "typing":
                    if m.get("state"):
                        room.typing.add(ws)
                    else:
                        room.typing.discard(ws)
                    await self._broadcast(room, self._typing_payload(room))
                    continue
                if mtype in ("call-join", "call-leave", "call-media", "call-pure", "rtc", "call-sfu-fail"):
                    await self._call_frame(room, ws, mtype, m, msg.data)
                    continue
                if mtype in PHOTO_FRAMES:
                    await self._photo_frame(room, ws, mtype, m)
                    continue
                # Call telemetry: stored for the admin page, never relayed to anyone. Stats need
                # call membership; events don't (a join can fail before there is any).
                if mtype == "call-stats":
                    if self._call_owned(room, ws) is not None:
                        self.calllog.client_stats(id(ws), room.group, user, m.get("data"),
                                                  chat_rtt=rtt_summary(lat["rtts"]))
                    continue
                if mtype == "call-event":
                    self.calllog.client_event(id(ws), room.group, user, m.get("data"))
                    continue
                if mtype == "suboffset":
                    await self._suboffset_frame(room, ws, user, m)
                    continue
                if mtype == "clock":
                    c = m.get("c")
                    if isinstance(c, (int, float)) and not isinstance(c, bool):
                        await self._send(ws, json.dumps({"type": "clock", "c": c, "s": now_ms()}))
                    continue
                if mtype == "room-meta":
                    await self._room_meta_frame(room, user, m)
                    continue
                if mtype in TIMELINE_FRAMES:
                    await self._timeline_frame(room, ws, user, mtype, m)
                    continue
                if mtype != "msg":
                    continue
                text = _clean_text(m.get("text", "")).strip()[:2000]
                if not text:
                    continue
                # item is display-only and sanitized; pos is clamped. user, nick and color
                # are NEVER read from the payload -- identity stays pinned to the profile.
                item = _clean_field(m.get("item"), 120)
                rec = room.clients.get(ws) or {}
                entry = {"id": room.next_id(), "user": user, "text": text,
                         "nick": rec.get("nick", ""), "pos": _coerce_pos(m.get("pos")),
                         "item": item, "color": rec.get("color", ""),
                         "replyTo": reply_wire(room, m.get("replyTo")),
                         "ts": int(time.time()), "reactions": {}}
                room.history.append(entry)
                room.active_at = time.time()
                self.save_history()
                await self._broadcast(room, {"type": "msg", **hist_wire(entry)})
        except Exception as e:
            log.info("conn closed/err: %s", e)
        finally:
            if pinger is not None:
                pinger.cancel()
            box = self.outboxes.pop(ws, None)
            if box is not None:
                box.close()
            if room is not None and ws in room.clients:
                room.clients.pop(ws, None)
                room.active_at = time.time()
                room.typing.discard(ws)
                await self._broadcast(room, {"type": "present", "users": self._present(room)})
                await self._broadcast(room, self._typing_payload(room))
                log.info("leave group=%s user=%s clients=%d", group, user, len(room.clients))
            # After the socket has left room.clients, so the grace broadcast doesn't try it.
            if room is not None:
                await self._call_disconnect(room, ws)
            self.calllog.forget_socket(id(ws))
            if room is not None and room.timeline is not None and \
                    room.timeline.leave(now_ms(), self._players(room), id(ws)):
                await self._send_timeline(room)
            # The last one out: the room (and its chat) goes once it has stayed empty for
            # ROOM_EMPTY_GRACE_S. A reload, a reconnect or a restart comes back well inside it.
            if room is not None and not room.clients and self.rooms.get(group) is room:
                self._arm_expire(group, room)


# ---- HTTP routes ----
async def ws_handler(request):
    # autoping off so Hub.handle sees the pongs it times; it answers pings itself.
    ws = web.WebSocketResponse(heartbeat=20, autoping=False)
    await ws.prepare(request)
    # Same client-IP rule as /telemetry: tailscale serve puts the tailnet IP in XFF.
    ip = _CTRL_CHARS.sub("", str(request.headers.get("X-Forwarded-For")
                                 or request.remote or ""))[:64]

    def abort():
        t = request.transport
        if t is not None:
            t.abort()
    await request.app["hub"].handle(ws, ip=ip, abort=abort)
    return ws


async def _close_sockets(app):
    """Shutdown: close every open WebSocket now (1001 going away). Left open, each held the
    shutdown until its heartbeat gave up (~30 s); Docker SIGKILLs after 10 s, before the
    history/profile flushes in the cleanup contexts ran."""
    async def close(ws):
        try:
            await asyncio.wait_for(ws.close(code=aiohttp.WSCloseCode.GOING_AWAY,
                                            message=b"server shutdown"), 2)
        except Exception:
            pass
    socks = list(app["hub"].outboxes) + list(app["sfu_socks"])
    await asyncio.gather(*(close(ws) for ws in socks))
