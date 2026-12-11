"""The chat hub: rooms, their sockets, history on disk, and the frames clients send."""

import asyncio
import json
import logging
import re
import time
from collections import deque
import aiohttp
from aiohttp import web, WSMsgType
from watchparty import config as cfgmod
from watchparty.call import calltel
from watchparty import profiles as profilesmod
from watchparty.room import timeline as tlmod

from watchparty.call import calls
from watchparty.identity import Identity
from watchparty.jsonfile import write_json
from watchparty.room import rooms
from watchparty.room.party import PartyRoom, room_meta, room_name
from watchparty.chat.stickers import (
    clamp01,
    plan_sticker,
    prune_stickers,
    snap_scale,
    sticker_gate,
    sticker_note,
    sticker_ok,
    sticker_wire,
)
from watchparty.telemetry import rtt_new, rtt_next_ping, rtt_note_pong, rtt_summary
from watchparty import wire
from watchparty.wire import (
    _ITEM_ID_RE,
    _clean_field,
    _clean_text,
    _coerce_pos,
    _display_name,
    _normalize_color,
    _restore_entry,
    hist_wire,
    reply_wire,
    sub_offset,
    toggle_reaction,
)

log = logging.getLogger("watchparty")
ROOM_EMPTY_GRACE_S = 120
HISTORY_SAVE_DELAY_S = 1.0  # a burst of messages/reactions is one write
GROUP_ID_MAX = 128  # a SyncPlay GroupId is a 36-char GUID
# Each chat socket's frames go out through its own queue (Outbox), so a receiver that reads slowly
# or not at all delays only itself. Sizes are in characters, about bytes: every frame is ASCII
# JSON. The cap holds every photo a viewer may have open at once, plus everything else.
OUTBOX_MAX_BYTES = calls.PHOTO_OPEN_MAX * calls.PHOTO_TOTAL_MAX + (8 << 20)
OUTBOX_SEND_TIMEOUT_S = 30  # one frame not taken this long: the receiver is gone
PROFILE_SAVE_DELAY_S = 1.0  # a burst of /nick and /color is one profiles.json write
# Chat-socket round trip: the server pings each chat WebSocket and times the browser's
# protocol-level pong (automatic in every browser, so cached overlays need no change).
# It rides the same path as the media (tailscale serve -> this port), with no tailscale API.
WS_RTT_PING_S = 10
# A party room's player sockets are pinged faster, so a viewer whose connection died silently is a
# drop (timeline.py) within seconds, not at the heartbeat's 30. Closed once this many pings in a row
# went unanswered: with the 3 s between them, no pong for 9 s. Counted in pings, not seconds, so a
# socket that only just became a player, or a server that stalled, isn't taken for a silent one.
PLAYER_PING_S = 3
PLAYER_PINGS_UNANSWERED = 2
SUB_OFFSETS_MAX = 32  # items a room remembers an offset for (and a synced subtitle)
_SUBFILE_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{24}$")  # subsync.py's file keys
GATE_LOG_S = 10  # a party room start that waited this long is logged, with who held it
TIMELINE_FRAMES = ("tl-load", "tl-cmd", "tl-ready", "tl-wait", "tl-ended", "tl-next", "tl-player")


class Room:
    def __init__(self, history):
        self.clients = {}  # ws -> {"user": str, "nick": str}
        self.history = deque(maxlen=int(history))
        self.typing = set()  # ws currently composing
        self._seq = 0
        # call id -> {ws, user, nick, cam, mic, grace, timer}. One entry per tab (a user with
        # two tabs is two peers); ws is None while the member is in grace.
        self.call = {}
        self.photos = {}  # open photo request id -> {from, to, t, seq, bytes} (_photo_frame)
        # pure call (spec 2026-10-10 §2): the WHOLE call's screen mode -- anyone in the call turns it
        # on or off for everyone; who did it last and whether that paused the movie, for the notice
        self.call_pure = False
        self.call_pure_by = ""
        self.call_pure_paused = False
        self.group = ""  # set by Hub.room(); call telemetry is keyed by it
        self.expire = None  # TimerHandle while empty: wipes the room (Hub._arm_expire)
        self.stickers = []  # live stickers, oldest first (see plan_sticker)
        self.suboffsets = {}  # item id -> subtitle offset (s), one for the room; oldest first
        self.subfiles = {}  # item id -> {sub, key, fmt}: a subtitle the room plays synced (subsync.py)
        self.party = None  # party.PartyRoom for a party room (`room:` id), else None
        self.gate_sent = None  # the waitingFor the room's pages last heard (Hub._watch_gate)
        self.gate = None  # {rev, since, users}: the start being waited on, for the slow-start log
        self.active_at = time.time()  # last join/leave/play/chat: the homepage sorts by it
        self._sticker_seq = 0
        # call-joins one at a time: a join can await a TURN credential, and joins racing through
        # that await must not each see the call as it was before the others
        self.join_lock = asyncio.Lock()

    def end_call(self):
        """The last member left: the next call starts fresh (not pure)."""
        self.call_pure, self.call_pure_by, self.call_pure_paused = False, "", False

    def next_id(self):
        self._seq += 1
        return str(self._seq)

    def find(self, mid):
        """History entry with this id, or None once it has aged out of the buffer."""
        return next((e for e in self.history if e["id"] == mid), None)


class HistoryStore:
    """history.json = {group: {"seq": n, "entries": [hist_wire(e), ...], "party": PartyRoom.to_json}};
    path None = memory only.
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
            party = getattr(r, "party", None)
            p = party.to_json(wire.now_ms(), getattr(r, "active_at", 0)) if party is not None else None
            if r.history or p:
                data[g] = {"seq": r._seq, "entries": [hist_wire(e) for e in r.history]}
                if p:
                    data[g]["party"] = p
        try:
            # backslashreplace: a lone surrogate used to fail every write, all rooms'
            write_json(self.path, data, errors="backslashreplace", ensure_ascii=False)
            self._warned = False
        except (OSError, ValueError) as e:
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
        self.size = 0  # chars queued (frames are ASCII JSON: about bytes)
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
                self.kill("")  # already closing: its handler is on the way out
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


class Conn:
    """A chat socket past its hello: what every frame handler gets (Hub._frames)."""

    __slots__ = ("room", "ws", "user", "lat")

    def __init__(self, room, ws, user, lat):
        self.room, self.ws, self.user, self.lat = room, ws, user, lat

    @property
    def rec(self):
        return self.room.clients.get(self.ws)


def _copy_num(v, cap):
    """A copy-state number: a finite non-negative one, at most cap, else 0."""
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or v < 0:
        return 0
    return int(min(v, cap))


def _id8(item):
    return str(item)[:8] if item else "-"


def _sec(pos):
    """A position for a log line: tenths, without a trailing .0."""
    out = "%.1f" % (pos or 0)
    return out[:-2] if out.endswith(".0") else out


def timeline_note(before, tl, now, mtype, op=None):
    """One log line's worth of what a timeline frame changed, or "" for a change not worth a line: the
    room starting to play once everyone is ready, or again after a stall (the same item and why, only
    the phase moved on to playing). before: (item, phase, position, why, rev) just before the change."""
    item, phase, pos, why, rev = before
    if tl.rev == rev:
        return ""
    if tl.item == item and tl.why == why and tl.phase == "playing" and phase in ("starting", "loading", "waiting"):
        return ""
    out = "op=%s%s item=%s pos=%s phase=%s why=%s" % (
        mtype,
        "/" + op if op else "",
        _id8(tl.item),
        _sec(tl.position(now)),
        tl.phase,
        tl.why,
    )
    if tl.item != item:
        out += " from=%s@%s" % (_id8(item), _sec(pos))
    elif tl.why == "seek":
        out += " from=@%s" % _sec(pos)
    return out


def shows_note(was, now):
    """What a shows edit changed, for its log line: each show by key (series or movie), +added -removed,
    and next old>new."""

    def key(x):
        return x.get("series") or x.get("movie") or "?"

    a, b = {key(x): x for x in was}, {key(x): x for x in now}
    out = ["+" + _id8(k) for k in b if k not in a] + ["-" + _id8(k) for k in a if k not in b]
    for k in b:
        if k in a and a[k].get("next") != b[k].get("next"):
            out.append("%s next=%s>%s" % (_id8(k), _id8(a[k].get("next")), _id8(b[k].get("next"))))
    if not out and [key(x) for x in was] != [key(x) for x in now]:
        out.append("order=" + ",".join(_id8(key(x)) for x in now))
    return " ".join(out) or "-"


class Hub:
    """Transport-agnostic room routing. `config` is the live config dict (read each use)."""

    def __init__(self, config, profiles=None, calllog=None, history=None, identify=None, turn=None, probe=None):
        self.config = config
        self.rooms = {}
        self.history = history if history is not None else HistoryStore(None)
        self._save_timer = None
        self._profile_timer = None
        self.outboxes = {}  # ws -> Outbox, for every chat socket past its hello
        # async token -> the Jellyfin account's name ("" = not a user's token, None = Jellyfin
        # can't be asked now). None: the hello's own user name is trusted (tests; JELLYFIN_AUTH off).
        self.ident = Identity(identify)  # who a Jellyfin token is, for the hello and the HTTP routes
        self._refused_logged = {}  # (ip, reason) -> when a refused hello was last logged
        self.turn = turn  # calls.Turn (TURN from the environment), or None: STUN from the config only
        self.probe = probe  # relayprobe.RelayProbe (tickets for the relay probe), or None: no probe
        # Call sessions/stats/events for the admin page (calltel.py); a throwaway in tests.
        self.calllog = calllog if calllog is not None else calltel.CallLog(None)
        # Nickname + color, persisted. Replaces the old process-lifetime `nicks` dict: a
        # deploy kickstarts the agent, and losing everyone's identity on every ship was the
        # whole reason this exists.
        self.profiles = profiles if profiles is not None else profilesmod.ProfileStore(None)
        self._profile_warned_unpersisted = False  # mirrors config_state.warned_unpersisted below
        self.emotes = None  # EmoteCache (set by make_app): sticker names are checked against it
        self.emote_sets_changed = None  # (group) -> None: a room's own 7TV sets changed (emotepoll sets it)
        self.build = ""  # web_build() of the files served (create_app): tabs on older code offer a reload
        self.calls = calls.CallRelay(self)  # call + photo frames (calls.py)
        # what each frame type does: every handler is (conn, frame, raw text)
        self._frames = {
            "msg": self._msg_frame,
            "react": self._react_frame,
            "nick": self._nick_frame,
            "color": self._color_frame,
            "typing": self._typing_frame,
            "sticker": self._sticker_frame,
            "unsticker": self._sticker_frame,
            "suboffset": self._suboffset_frame,
            "subfile": self._subfile_frame,
            "clock": self._clock_frame,
            "room-meta": self._room_meta_frame,
            "shows": self._shows_frame,
            "copy-pref": self._copy_pref_frame,
            "copy-state": self._copy_state_frame,
            "call-stats": self._call_stats_frame,
            "call-event": self._call_event_frame,
        }
        for t in ("call-join", "call-leave", "call-media", "call-pure", "rtc"):
            self._frames[t] = self.calls.frame
        for t in calls.PHOTO_FRAMES:
            self._frames[t] = self.calls.photo_frame
        for t in TIMELINE_FRAMES:
            self._frames[t] = self._timeline_frame
        self.sticker_rate = {}  # user -> sticker_gate state; per USER so extra tabs don't help
        self.parties = rooms.PartyRooms(self)  # party rooms' lifecycle (rooms.py)
        self._bg = set()  # background tasks (let_go), held so they aren't collected

    def _note_profile_persist(self):
        """Warn once on the transition into a failing profiles.json -- not on every nick/color
        write, or an unwritable path floods the log. Mirrors refresh_emotes' use of
        config_state["warned_unpersisted"]. This failure is otherwise silent: each browser
        re-seeds nick/color from localStorage on every hello, so a single-device session looks
        and survives restarts fine either way -- the only real symptom is that cross-device
        sync, the entire point of profiles.json, never happens."""
        if self.profiles.last_error:
            if not self._profile_warned_unpersisted:
                log.warning(
                    "cannot persist profiles (%s); nickname/color changes will not "
                    "survive a restart or sync to other devices",
                    self.profiles.last_error,
                )
                self._profile_warned_unpersisted = True
        else:
            self._profile_warned_unpersisted = False

    def save_profiles(self):
        """profiles.json once a burst of /nick, /color and hello seeds has settled: each used to
        rewrite the whole file synchronously on the event loop, as fast as frames arrived."""
        if self._profile_timer is None:
            self._profile_timer = asyncio.get_running_loop().call_later(PROFILE_SAVE_DELAY_S, self.flush_profiles)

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
            if not isinstance(d, dict):
                continue
            r = self.room(str(group))
            for e in d.get("entries") if isinstance(d.get("entries"), list) else []:
                ent = _restore_entry(e)
                if ent is not None:
                    r.history.append(ent)
            try:
                r._seq = max(int(d.get("seq") or 0), r._seq)
            except (TypeError, ValueError):
                pass
            if r.party is not None:
                # its own section (before 10-31 the same keys sat beside the chat): a bad chat costs
                # the chat only, never the room
                p = d["party"] if isinstance(d.get("party"), dict) else d
                r.party = PartyRoom.from_json(p)
                if isinstance(p.get("active"), (int, float)) and not isinstance(p.get("active"), bool):
                    r.active_at = float(p["active"])
            self._arm_expire(r.group, r)  # (nobody's in a room just restored; a named one isn't armed)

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
        if room.party is not None and room.party.kept:
            return  # a named party room stays until it's deleted

        def expire():
            room.expire = None
            if not room.clients and self.rooms.get(group) is room:
                self.rooms.pop(group, None)
                self.save_history()

        grace = ROOM_EMPTY_GRACE_S
        if room.party is not None:
            grace = 60 * self.config.get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])
        room.expire = asyncio.get_running_loop().call_later(grace, expire)

    async def _suboffset_frame(self, c, m, raw):
        """One subtitle offset per item for the whole room: kept (for a page that joins later) and sent
        to everyone, the sender too -- two people tuning at once both end on the server's last word."""
        room, ws, user = c.room, c.ws, c.user
        item, s = m.get("item"), sub_offset(m.get("s"))
        if not (isinstance(item, str) and _ITEM_ID_RE.match(item)) or s is None:
            return
        room.suboffsets.pop(item, None)
        room.suboffsets[item] = s
        while len(room.suboffsets) > SUB_OFFSETS_MAX:
            room.suboffsets.pop(next(iter(room.suboffsets)))
        rec = room.clients.get(ws) or {}
        await self._broadcast(
            room, {"type": "suboffset", "item": item, "s": s, "user": user, "nick": _display_name(rec) if rec else user}
        )

    async def _subfile_frame(self, c, m, raw):
        """A party room plays one of an item's subtitles from its synced copy (subsync.py: a fix that
        changes speed, which an offset can't), or (key None) Jellyfin's again. For everyone, like the
        offset; the key names a file /subsync/file serves, so a made-up one just finds nothing."""
        room, ws, user = c.room, c.ws, c.user
        item, sub, key, fmt = m.get("item"), m.get("sub"), m.get("key"), m.get("fmt")
        if room.party is None or not (isinstance(item, str) and _ITEM_ID_RE.match(item)):
            return
        if key is None:
            room.subfiles.pop(item, None)
            sub = fmt = None
        elif (
            isinstance(sub, int)
            and not isinstance(sub, bool)
            and 0 <= sub < 1000
            and fmt in ("srt", "ass")
            and isinstance(key, str)
            and _SUBFILE_KEY_RE.match(key)
        ):
            room.subfiles.pop(item, None)
            room.subfiles[item] = {"sub": sub, "key": key, "fmt": fmt}
            while len(room.subfiles) > SUB_OFFSETS_MAX:
                room.subfiles.pop(next(iter(room.subfiles)))
        else:
            return
        rec = room.clients.get(ws) or {}
        await self._broadcast(
            room,
            {
                "type": "subfile",
                "item": item,
                "sub": sub,
                "key": key,
                "fmt": fmt,
                "user": user,
                "nick": _display_name(rec) if rec else user,
            },
        )

    async def _sticker_frame(self, c, m, raw):
        room, ws, user, mtype = c.room, c.ws, c.user, m.get("type")
        now = time.monotonic()
        prune_stickers(room.stickers, now)
        if mtype == "unsticker":
            sid = str(m.get("id") or "")
            st = next((x for x in room.stickers if x["id"] == sid), None)
            if st is not None and st["user"] == user:
                room.stickers.remove(st)
                await self._broadcast(room, {"type": "unsticker", "id": sid})
            return
        names = self.emotes.view(room.group)[0] if self.emotes is not None else {}
        e = m.get("e")
        scale = snap_scale(m.get("s"))

        async def no(reason, retry_ms=0):
            await self._send(ws, json.dumps({"type": "sticker-no", "reason": reason, "retry_ms": retry_ms}))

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
        st = {
            "id": "s%d" % room._sticker_seq,
            "e": e,
            "x": clamp01(m.get("x")),
            "y": clamp01(m.get("y")),
            "s": scale,
            "cost": scale * scale,
            "user": user,
            "nick": rec.get("nick", ""),
            "color": rec.get("color", ""),
            "t": now,
        }
        room.stickers.append(st)
        await self._broadcast(room, dict(sticker_wire(st, now), type="sticker", evicted=evict))

    def room(self, group):
        r = self.rooms.get(group)
        if r is None:
            r = self.rooms[group] = Room(self.config.get("historySize", 50))
            r.group = group
            if tlmod.is_room(group):
                r.party = PartyRoom()
        return r

    # ---- party room timeline (timeline.py; spec 2026-10-30 §5) ----
    def _players(self, room):
        """{socket key: user} for the room's player sockets: the timeline counts each user once."""
        return {id(w): rec["user"] for w, rec in room.clients.items() if rec.get("player")}

    def _waiting_for(self, room):
        """Who a start waits for, [{user, name}] (empty when the room isn't starting)."""
        names = {}
        for rec in room.clients.values():
            names.setdefault(rec["user"], _display_name(rec))
        return [{"user": u, "name": names.get(u, u)} for u in room.party.timeline.unready(self._players(room))]

    def _tl_wire(self, room, now):
        return dict(room.party.timeline.wire(), type="timeline", now=now, waitingFor=self._waiting_for(room))

    async def _watch_gate(self, room, sent=None):
        """After anything that can change who a start waits for: tell the pages when that changed (a
        tl-ready that doesn't open the gate, a join, a leave send no timeline frame), and log a start
        that waited GATE_LOG_S or more, naming who held it last. sent: the waitingFor a timeline frame
        just carried."""
        tl = room.party.timeline
        waiting = self._waiting_for(room) if sent is None else sent
        if sent is not None:
            room.gate_sent = sent
        elif waiting != room.gate_sent:
            room.gate_sent = waiting
            await self._broadcast(room, {"type": "tl-waiting", "rev": tl.rev, "waitingFor": waiting})
        now, g = time.monotonic(), room.gate
        gating = tl.phase in ("loading", "starting") and bool(self._players(room))
        if g is not None and (not gating or g["rev"] != tl.rev):
            took = now - g["since"]
            if took >= GATE_LOG_S and g["users"]:
                log.info(
                    "room start waited %ds group=%s for=%s then=%s",
                    int(took),
                    room.group,
                    ",".join(g["users"]),
                    "%s/%s" % (tl.phase, tl.why) if self._players(room) else "nobody-left",
                )
            room.gate = g = None
        if gating and g is None:
            room.gate = g = {"rev": tl.rev, "since": now, "users": []}
        if g is not None and waiting:
            g["users"] = [w["user"] for w in waiting]

    def _dropped(self, room, rec):
        """(user, nick) when the socket that just closed, `rec`, is a drop for the timeline, else None:
        a player's, its user's last one in the room, someone who can come back (not one Edit room just
        let go), in a room that pauses for it. Whether others remain is Timeline.leave's."""
        if not rec or not rec.get("player") or not room.party.drop_pause or not room.party.lets_in(rec["user"]):
            return None
        if any(r.get("player") and r["user"] == rec["user"] for r in room.clients.values()):
            return None
        return rec["user"], _display_name(rec)

    async def _timeline_leave(self, room, ws, rec, lat):
        """A socket left a party room. A player's drop with no goodbye (the server's own silent close, a
        connection that just ended: not 1000/1001, which a reload or a closed tab sends) gets the
        timeline's grace while the room plays: it plays on, and DROP_GRACE_S later grace_over holds it
        if they aren't back (2026-11-10: the socket died while their copy, call and HTTP carried on)."""
        tl, now = room.party.timeline, wire.now_ms()
        dropped = self._dropped(room, rec)
        pong = lat.get("pong_at")
        heard_at = now - int((time.monotonic() - pong) * 1000) if pong is not None else None
        grace = dropped is not None and getattr(ws, "close_code", None) not in (1000, 1001)
        changed = tl.leave(now, self._players(room), id(ws), dropped, grace=grace, heard_at=heard_at)
        if tl.note:
            log.info("timeline group=%s %s", room.group, tl.note)
            tl.note = ""
        if changed:
            await self._send_timeline(room)
        else:
            await self._watch_gate(room)
        if dropped is not None and tl.in_grace(dropped[0]):
            log.info(
                "drop grace group=%s user=%s code=%s for=%gs",
                room.group,
                dropped[0],
                getattr(ws, "close_code", None),
                tlmod.DROP_GRACE_S,
            )
            asyncio.get_running_loop().call_later(tlmod.DROP_GRACE_S, self._grace_over_soon, room, dropped[0])

    def _grace_over_soon(self, room, user):
        task = asyncio.create_task(self._grace_over(room, user))
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    async def _grace_over(self, room, user):
        if room.party is None or self.rooms.get(room.group) is not room:
            return  # the room went (or was replaced) meanwhile
        tl = room.party.timeline
        held = tl.grace_over(wire.now_ms(), self._players(room), user)
        if tl.note:
            log.info("drop %s group=%s user=%s", tl.note, room.group, user)
            tl.note = ""
        if held:
            await self._send_timeline(room)

    async def _send_timeline(self, room):
        room.active_at = time.time()
        self.save_history()  # a restart (deploy) mid-party keeps the place
        frame = self._tl_wire(room, wire.now_ms())
        await self._broadcast(room, frame)
        await self._watch_gate(room, frame["waitingFor"])

    async def _room_meta_frame(self, c, m, raw):
        if c.room.party is None:
            return
        # naming a passing room keeps it for good: past ROOMS_MAX that would be a way around create()'s
        # cap (a hello to any unused room id makes one), so the name stays off and the editor is told
        if not c.room.party.kept and room_name(m.get("name")) and self.parties.full():
            m = {k: v for k, v in m.items() if k != "name"}
            await self._send(c.ws, json.dumps({"type": "error", "reason": "rooms-full"}))
        await self.parties.edit(c.room, c.user, m)

    async def _shows_frame(self, c, m, raw):
        # the room's shows aren't playback: any member edits them, a page whose player failed too
        # (review R2: a non-player's edits were dropped, so Edit room half-saved)
        if c.room.party is None or c.rec is None:
            return
        was = c.room.party.shows_wire()
        if c.room.party.shows_edit(
            m.get("op"), m.get("series"), m.get("next"), m.get("index"), c.user, m.get("shows"), m.get("movie")
        ):
            log.info(
                "shows group=%s by=%s op=%s %s",
                c.room.group,
                c.user,
                m.get("op"),
                shows_note(was, c.room.party.shows_wire()),
            )
            await self.send_shows(c.room)

    async def _copy_pref_frame(self, c, m, raw):
        """A member's own party-copies choice for this party room (Streaming only, or download); every
        page of theirs in the room hears it. Outside party rooms it's per account: /copies/prefs."""
        on = m.get("streamOnly")
        if c.room.party is None or c.rec is None or not isinstance(on, bool):
            return
        if c.room.party.set_stream_only(c.user, on):
            log.info("stream-only group=%s user=%s %s", c.room.group, c.user, "on" if on else "off")
            self.save_history()
        data = json.dumps({"type": "copy-pref", "streamOnly": c.user in c.room.party.stream_only})
        for ws, rec in list(c.room.clients.items()):
            if rec["user"] == c.user:
                await self._send(ws, data)

    async def _copy_state_frame(self, c, m, raw):
        """What a page holds of what the room plays (web/local-copy-roll.js: a movie in pieces, as much
        as that browser's storage budget allows): {item, mode stream|copy|pieces, ahead s here past
        the room, held bytes, budget bytes}. The room hears everyone's (copy-states), so who would be
        next to stall shows before it happens. Only in party rooms; a page that stops sending drops out
        with its socket."""
        if c.room.party is None or c.rec is None:
            return
        item = m.get("item")
        mode = m.get("mode")
        c.rec["copy"] = {
            "item": item if isinstance(item, str) and _ITEM_ID_RE.match(item) else None,
            "mode": mode if mode in ("stream", "copy", "pieces") else "stream",
            "ahead": _copy_num(m.get("ahead"), 1e6),
            "held": _copy_num(m.get("held"), 1e15),
            "budget": _copy_num(m.get("budget"), 1e15),
        }
        await self._broadcast(c.room, self._copy_states(c.room))

    def _copy_states(self, room):
        users = []
        for rec in room.clients.values():
            if rec.get("copy"):
                users.append(dict(rec["copy"], user=rec["user"], name=_display_name(rec)))
        return {"type": "copy-states", "users": users}

    async def send_shows(self, room):
        room.active_at = time.time()
        self.save_history()
        await self._broadcast(room, {"type": "shows", "shows": room.party.shows_wire()})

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

    async def _timeline_frame(self, c, m, raw):
        room, ws, user, mtype = c.room, c.ws, c.user, m.get("type")
        tl = room.party.timeline if room.party is not None else None
        rec = room.clients.get(ws)
        if tl is None or rec is None:
            return
        if mtype == "tl-player":
            # a page whose player gave up stops counting (like leaving), and counts again on Retry
            rec["player"] = m.get("on") is True
            now, players = wire.now_ms(), self._players(room)
            if tl.back(now, players, user) if rec["player"] else tl.leave(now, players, id(ws)):
                await self._send_timeline(room)
            else:
                await self._watch_gate(room)
            return
        if not rec.get("player"):
            return
        now, players, who, rev = wire.now_ms(), self._players(room), (user, _display_name(rec)), m.get("rev")
        before = (tl.item, tl.phase, tl.position(now), tl.why, tl.rev)
        if mtype == "tl-load":
            changed = tl.load(
                now,
                players,
                who,
                m.get("item"),
                m.get("pos"),
                m.get("audio"),
                m.get("sub"),
                m.get("queue"),
                m.get("play", True) is not False,
            )
        elif mtype == "tl-cmd":
            changed = tl.command(now, players, who, m.get("op"), m.get("pos"), rev)
        elif mtype == "tl-ready":
            changed = tl.mark_ready(now, players, id(ws), rev)
        elif mtype == "tl-wait":
            changed = tl.wait(now, players, id(ws), who, rev, m.get("on") is True)
        elif mtype == "tl-next":
            changed = tl.up_next(now, players, who, m.get("op"), m.get("item"), rev, m.get("pos"))
        else:  # tl-ended
            changed = tl.ended(now, players, who, rev)
        if changed:
            line = timeline_note(before, tl, now, mtype, m.get("op"))
            if line:
                log.info("timeline group=%s by=%s %s", room.group, user, line)
            await self._send_timeline(room)
            return
        if mtype in ("tl-load", "tl-cmd", "tl-next"):
            # dropped (stale seek, nothing to do): the sender gets the room's real state back
            await self._send(ws, json.dumps(self._tl_wire(room, now)))
        await self._watch_gate(room)

    def _present(self, room):
        out, seen = [], set()
        for rec in room.clients.values():
            u = rec["user"]
            if u in seen:
                continue
            seen.add(u)
            out.append(_display_name(rec))
        return out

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

    def _silence_detail(self, ws, lat):
        """What the silent-close line says about why. A browser answers pings from its network
        service, so a page that is busy, hidden, frozen or even navigated away keeps ponging; it goes
        quiet only when its link is gone (the machine slept, Wi-Fi dropped) or when its main thread
        is stuck while more than ~100 KB of frames wait for it (Chrome stops reading the socket
        then; measured 11-09). buffered: bytes the kernel would not take, and queued: the Outbox's
        backlog. Both can grow only in the second case, and only if tailscale serve, which sits in
        between, stops reading too."""
        now = time.monotonic()
        box = self.outboxes.get(ws)
        transport = getattr(getattr(ws, "_req", None), "transport", None)
        try:
            buffered = transport.get_write_buffer_size() if transport is not None else None
        except Exception:
            buffered = None
        pong = lat.get("pong_at")
        return "age=%.1fs pings=%d last_pong=%s rtt=%s queued=%d buffered=%s" % (
            now - lat.get("since", now),
            lat["seq"],
            "never" if pong is None else "%.1fs" % (now - pong),
            "%gms" % lat["rtts"][-1] if lat["rtts"] else "-",
            box.size if box is not None else 0,
            "-" if buffered is None else buffered,
        )

    @staticmethod
    def _leave_detail(ws, lat):
        """What the leave line says about how a socket ended. code: the close code as this end saw
        it (1000/1001 = the page said goodbye; 1006 = the connection ended with no goodbye, this
        server's own silent close included: its line comes just before). after: how long it was
        open. last_pong: how long since the page last answered a ping (a socket that was fine until
        the moment it closed, or one already quiet)."""
        now = time.monotonic()
        pong = lat.get("pong_at")
        return "code=%s after=%ds last_pong=%s rtt=%s" % (
            getattr(ws, "close_code", None),
            now - lat.get("since", now),
            "never" if pong is None else "%.1fs" % (now - pong),
            "%gms" % lat["rtts"][-1] if lat.get("rtts") else "-",
        )

    async def _rtt_ping_loop(self, ws, lat, room, abort):
        await asyncio.sleep(1)  # first number quickly, then every WS_RTT_PING_S
        while not ws.closed:
            rec = room.clients.get(ws)
            player = room.party is not None and rec is not None and rec.get("player")
            if player and lat["unanswered"] >= PLAYER_PINGS_UNANSWERED:
                log.info(
                    "closing a silent player socket user=%s group=%s %s",
                    rec["user"],
                    room.group,
                    self._silence_detail(ws, lat),
                )
                abort()  # nobody there to say goodbye to: Hub.handle's cleanup runs now
                return
            try:
                await ws.ping(rtt_next_ping(lat, time.monotonic()))
            except Exception:  # socket went away between the check and the send
                return
            lat["unanswered"] += 1
            await asyncio.sleep(PLAYER_PING_S if player else WS_RTT_PING_S)

    # ---- the frames a joined socket sends (self._frames) ----
    async def _msg_frame(self, c, m, raw):
        room, user = c.room, c.user
        text = _clean_text(m.get("text", "")).strip()[:2000]
        if not text:
            return
        # item is display-only and sanitized; pos is clamped. user, nick and color
        # are NEVER read from the payload -- identity stays pinned to the profile.
        item = _clean_field(m.get("item"), 120)
        rec = c.rec or {}
        entry = {
            "id": room.next_id(),
            "user": user,
            "text": text,
            "nick": rec.get("nick", ""),
            "pos": _coerce_pos(m.get("pos")),
            "item": item,
            "color": rec.get("color", ""),
            "replyTo": reply_wire(room, m.get("replyTo")),
            "ts": int(time.time()),
            "reactions": {},
        }
        room.history.append(entry)
        room.active_at = time.time()
        self.save_history()
        await self._broadcast(room, {"type": "msg", **hist_wire(entry)})

    async def _react_frame(self, c, m, raw):
        emoji, mid = m.get("emoji"), str(m.get("id") or "")
        if emoji not in self.config.get("reactionSet", []):
            return
        entry = c.room.find(mid)
        if entry is None:
            return
        toggle_reaction(entry["reactions"], emoji, c.user)
        self.save_history()
        await self._broadcast(
            c.room, {"type": "react", "id": mid, "emoji": emoji, "users": sorted(entry["reactions"].get(emoji, set()))}
        )

    # A user's nickname and color. Two ways in, one set of rules: the `nick` / `color` frames of a chat
    # socket, and POST /profile (rooms.py) from the homepage, which has no socket.
    def set_nick(self, user, nick):
        """As a client sent it -> no control characters, trimmed, at most 64; "" is their account name again."""
        self.profiles.set_nick(user, _clean_field(nick, 64), save=False)
        self.save_profiles()

    def set_color(self, user, color):
        """As a client sent it -> #rrggbb, a dark one lifted until it reads on the dark panel; anything
        else is "", the default color again."""
        self.profiles.set_color(user, _normalize_color(color), save=False)
        self.save_profiles()

    async def tell_profile(self, room, user, nick):
        """What `room` hears once `user`'s profile was set: their own sockets there get it (a `profile`
        frame), and after a name (`nick`) everyone's list of who's here is sent again."""
        await self._send_profile(room, user)
        if nick:
            await self._broadcast(room, {"type": "present", "users": self._present(room)})

    async def edit_profile(self, user, changes):
        """POST /profile: `changes` holds "nick" and/or "color", each as its frame would carry it. Every
        room `user` has a socket in hears it as after that frame. -> their profile now."""
        if "nick" in changes:
            self.set_nick(user, changes["nick"])
        if "color" in changes:
            self.set_color(user, changes["color"])
        for room in list(self.rooms.values()):
            if any(rec["user"] == user for rec in room.clients.values()):
                await self.tell_profile(room, user, "nick" in changes)
        return self.profiles.get(user)

    async def _nick_frame(self, c, m, raw):
        if c.rec is None:
            return
        self.set_nick(c.user, m.get("nick"))
        await self.tell_profile(c.room, c.user, True)

    async def _color_frame(self, c, m, raw):
        if c.rec is None:
            return
        self.set_color(c.user, m.get("color"))
        await self.tell_profile(c.room, c.user, False)

    async def _typing_frame(self, c, m, raw):
        if m.get("state"):
            c.room.typing.add(c.ws)
        else:
            c.room.typing.discard(c.ws)
        await self._broadcast(c.room, self._typing_payload(c.room))

    # Call telemetry: stored for the admin page, never relayed to anyone. Stats need call
    # membership; events don't (a join can fail before there is any).
    async def _call_stats_frame(self, c, m, raw):
        """A member's report on one of its links. `peer` must be someone else in this call (a
        member in grace counts: the report can trail a leave): any other name would be a made-up
        pair on /admin, and a new row in calllog.latest per name (review 2026-10-10 #8)."""
        mine = self.calls.owned(c.room, c.ws)
        data = m.get("data")
        peer = data.get("peer") if isinstance(data, dict) else None
        if mine is not None and any(cid != mine and e["user"] == peer for cid, e in c.room.call.items()):
            self.calllog.client_stats(
                id(c.ws), c.room.group, c.user, m.get("data"), chat_rtt=rtt_summary(c.lat["rtts"])
            )

    async def _call_event_frame(self, c, m, raw):
        self.calllog.client_event(id(c.ws), c.room.group, c.user, m.get("data"))

    async def _clock_frame(self, c, m, raw):
        t = m.get("c")
        if isinstance(t, (int, float)) and not isinstance(t, bool):
            await self._send(c.ws, json.dumps({"type": "clock", "c": t, "s": wire.now_ms()}))

    async def handle(self, ws, ip="", abort=None):
        """One chat socket, hello to goodbye. abort: drops the connection at once (the Outbox's
        last resort for a socket that stopped reading)."""
        group = user = None
        room = None
        lat = dict(rtt_new(), unanswered=0, since=time.monotonic(), pong_at=None)
        pinger = None
        rec = None
        try:
            first = await ws.receive()
            while first.type in (WSMsgType.PING, WSMsgType.PONG):  # autoping is off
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
            # The page's own Jellyfin sign-in decides who this is; the hello's `user` is only what
            # the page believes (and anyone can type any name there), trusted with checks off.
            user, why = await self.ident.user(hello.get("token"), hello.get("user"), "guest")
            if user is None:
                reason = "auth" if why == "auth" else "auth-unavailable"
                self._log_refusal(reason, group, ip)
                await ws.send_str(json.dumps({"type": "error", "reason": reason}))
                return
            no = self.parties.refuse(group, user)
            if no is not None:
                if no["reason"] == "not-invited":
                    self._log_refusal("not-invited", group, ip)
                await ws.send_str(json.dumps(no))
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
            if room.party is not None and not room.party.meta.get("by"):
                # a room made by a hello (a link to an unused id) is its first comer's: a guest's first
                # Edit room no longer makes them its creator, who decides who may join
                room.party.meta = room_meta(dict(room.party.meta, by=user, created=int(time.time())))
            if room.expire is not None:  # someone came back before the wipe
                room.expire.cancel()
                room.expire = None
            box = self.outboxes[ws] = Outbox(ws, abort or (lambda: None), "user=%s group=%s" % (user, group))
            # joined goes first on the queue: nothing may be sent to this socket before it
            # player: a party room page with a player (only those count for the timeline's waits)
            room.active_at = time.time()
            room.clients[ws] = {
                "user": user,
                "nick": nick,
                "color": color,
                "ip": ip,
                "lat": lat,
                "player": hello.get("player") is True,
            }
            box.put(
                json.dumps(
                    {
                        "type": "joined",
                        "room": group,
                        "you": user,
                        "nick": nick,
                        "color": color,
                        "history": [hist_wire(e) for e in room.history],
                        "present": self._present(room),
                        "reactionSet": list(self.config.get("reactionSet", [])),
                        "emoteRev": self.emotes.view(group)[2]
                        if self.emotes is not None
                        else self.config.get("emoteRev", 0),
                        "build": self.build,
                        "call": self.calls.view(room),
                        "stickers": [
                            sticker_wire(st, time.monotonic()) for st in prune_stickers(room.stickers, time.monotonic())
                        ],
                        "suboffsets": dict(room.suboffsets),
                        "subfiles": dict(room.subfiles) if room.party is not None else None,
                        "timeline": dict(room.party.timeline.wire(), waitingFor=self._waiting_for(room))
                        if room.party is not None
                        else None,
                        "meta": dict(room.party.meta) if room.party is not None else None,
                        "shows": room.party.shows_wire() if room.party is not None else None,
                        "streamOnly": user in room.party.stream_only if room.party is not None else None,
                        "now": wire.now_ms(),
                    }
                )
            )
            await self._broadcast(room, {"type": "present", "users": self._present(room)}, exclude=ws)
            # (back: a reconnecting room page's own account of how it lost its last socket)
            log.info(
                "join group=%s user=%s clients=%d%s", group, user, len(room.clients), wire.back_note(hello.get("back"))
            )
            # (with or without a player: a page that gave up during the outage is back too, and holds nobody)
            # (play: where its player is, for a drop's reconcile; timeline.py back)
            tl = room.party.timeline if room.party is not None else None
            moved = tl is not None and tl.back(
                wire.now_ms(), self._players(room), user, wire.clean_play(hello.get("play"))
            )
            if tl is not None and tl.note:
                log.info("drop back group=%s user=%s %s", group, user, tl.note)
                tl.note = ""
            if moved:
                await self._send_timeline(room)
            elif room.party is not None:
                await self._watch_gate(room)  # a new player: a start waits for them too
            pinger = asyncio.create_task(self._rtt_ping_loop(ws, lat, room, abort or (lambda: None)))
            conn = Conn(room, ws, user, lat)
            async for msg in ws:
                if msg.type == WSMsgType.PONG:
                    lat["unanswered"] = 0
                    lat["pong_at"] = time.monotonic()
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
                handler = self._frames.get(m.get("type")) if isinstance(m, dict) else None
                if handler is not None:
                    await handler(conn, m, msg.data)
        except Exception as e:
            log.info("conn closed/err: %s", e)
        finally:
            if pinger is not None:
                pinger.cancel()
            box = self.outboxes.pop(ws, None)
            if box is not None:
                box.close()
            if room is not None and ws in room.clients:
                rec = room.clients.pop(ws, None)
                room.active_at = time.time()
                room.typing.discard(ws)
                await self._broadcast(room, {"type": "present", "users": self._present(room)})
                await self._broadcast(room, self._typing_payload(room))
                log.info(
                    "leave group=%s user=%s clients=%d %s", group, user, len(room.clients), self._leave_detail(ws, lat)
                )
            # After the socket has left room.clients, so the grace broadcast doesn't try it.
            if room is not None:
                await self.calls.disconnect(room, ws)
            self.calllog.forget_socket(id(ws))
            if room is not None and room.party is not None:
                await self._timeline_leave(room, ws, rec, lat)
            # The last one out: the room (and its chat) goes once it has stayed empty for
            # ROOM_EMPTY_GRACE_S. A reload, a reconnect or a restart comes back well inside it.
            if room is not None and not room.clients and self.rooms.get(group) is room:
                self._arm_expire(group, room)


# ---- HTTP routes ----
async def ws_handler(request):
    # autoping off so Hub.handle sees the pongs it times; it answers pings itself.
    ws = web.WebSocketResponse(heartbeat=20, autoping=False)
    await ws.prepare(request)
    ip = wire.client_ip(request)  # (same rule as /telemetry)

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
            await asyncio.wait_for(ws.close(code=aiohttp.WSCloseCode.GOING_AWAY, message=b"server shutdown"), 2)
        except Exception:
            pass

    socks = list(app["hub"].outboxes) + list(app["probe_socks"])
    await asyncio.gather(*(close(ws) for ws in socks))
