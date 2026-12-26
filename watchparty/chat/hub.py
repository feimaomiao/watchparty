"""The chat hub: rooms, their sockets, history on disk, and the frames clients send."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import urllib.parse
from collections import deque
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict, assert_never

import aiohttp
from aiohttp import WSMsgType, web

from watchparty import config as cfgmod
from watchparty import keys, wire
from watchparty import profiles as profilesmod
from watchparty.call import calls, calltel
from watchparty.chat.gifs import attach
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
from watchparty.identity import Identity
from watchparty.jsonfile import write_json
from watchparty.messages import (
    CopyStatesOut,
    CopyUser,
    JoinedTimeline,
    MsgOut,
    PresentOut,
    StickerOut,
    SubfileOut,
    TimelineOut,
    TypingOut,
    dump,
    read_hello,
    read_message,
)
from watchparty.room import gifsearch, mygifs, roomgifs, rooms
from watchparty.room import timeline as tlmod
from watchparty.room.party import PartyRoom, room_meta, room_name
from watchparty.telemetry import Lat, rtt_new, rtt_next_ping, rtt_note_pong, rtt_summary
from watchparty.wire import (
    _ITEM_ID_RE,
    _clean_field,
    _clean_text,
    _display_name,
    _normalize_color,
    _restore_entry,
    hist_wire,
    reply_wire,
    sub_offset,
    toggle_reaction,
)

if TYPE_CHECKING:
    from watchparty.call.calls import CallMember, PhotoRequest, Turn
    from watchparty.call.calltel import CallLog
    from watchparty.call.relayprobe import RelayProbe
    from watchparty.chat.emotes import EmoteCache
    from watchparty.chat.gifs import Attached
    from watchparty.chat.stickers import Sticker, StickerRate
    from watchparty.config import Config
    from watchparty.identity import Whoami
    from watchparty.jsonfile import Json
    from watchparty.messages import (
        CallEventIn,
        CallStatsIn,
        ClockIn,
        ColorIn,
        CopyPrefIn,
        CopyStateIn,
        MsgIn,
        NickIn,
        PageMessage,
        Present,
        ReactIn,
        RoomMetaIn,
        ServerMessage,
        ShowsIn,
        StickerIn,
        SubFile,
        SubfileIn,
        SuboffsetIn,
        TimelineIn,
        TlPlayerIn,
        TypingIn,
        UnstickerIn,
        Waiting,
    )
    from watchparty.profiles import Profile, ProfileStore
    from watchparty.room.party import SavedParty, ShowWire
    from watchparty.room.timeline import Timeline
    from watchparty.wire import HistoryEntry, HistoryWire

log = logging.getLogger("watchparty")
HISTORY_SAVE_DELAY_S = 1.0  # a burst of messages/reactions is one write
GROUP_ID_MAX = 128  # longer than any room:<id> (the hello checks its form: timeline.is_room)
WS_FRAME_MAX = 512 * 1024  # a frame from a client: the largest real one is a call photo's part (256 KB)
HELLO_MAX = 16384  # characters of a hello, read before anyone knows whose it is
HELLO_WAIT_S = 20  # a socket that hasn't said hello by then is closed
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
WS_FIRST_PING_S = 1  # the first ping comes soon after the hello: a number quickly
# A party room's player sockets are pinged faster, so a viewer whose connection died silently is a
# drop (timeline.py) within seconds, not at the heartbeat's 30. Closed once this many pings in a row
# went unanswered: with the 3 s between them, no pong for 9 s. Counted in pings, not seconds, so a
# socket that only just became a player, or a server that stalled, isn't taken for a silent one.
PLAYER_PING_S = 3
PLAYER_PINGS_UNANSWERED = 2
CMD_VIA = ("button", "picture", "refocus", "key", "media")  # what a play or pause came from (room/sync/ cameBy)
PLAYER_STATES = ("ok", "loading", "click", "stalled", "low", "failed")  # a copy-state's `state` (room.js playerState)
LOGGED_STATES = ("stalled", "failed")  # (low comes and goes every few seconds on a slow link)
SUB_OFFSETS_MAX = 32  # items a room remembers an offset for (and a synced subtitle)
_SUBFILE_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{24}$")  # subsync.py's file keys
GATE_LOG_S = 10  # a party room start that waited this long is logged, with who held it


class CopyState(TypedDict):
    """What a page holds of what the room plays, and how its player is doing (_copy_state_frame)."""

    item: str | None
    mode: str
    ahead: int
    held: int
    budget: int
    state: str
    eta: int | None


class SocketLat(Lat):
    """Lat, and what a silent socket is told by: pings unanswered in a row, and the last answer (monotonic)."""

    unanswered: int
    since: float
    pong_at: float | None


class Client(TypedDict):
    """A chat socket in a room. player: a party room page with a player (only those count for its waits)."""

    user: str
    nick: str
    color: str
    ip: str
    lat: SocketLat
    player: bool
    copy: NotRequired[CopyState]


class SavedRoom(TypedDict):
    seq: int
    entries: list[HistoryWire]
    party: NotRequired[SavedParty]


type HistoryFile = dict[str, SavedRoom]  # history.json (HistoryStore): the rooms, by group


class Gate(TypedDict):
    """The start being waited on, for the slow-start log. users: who it waited for last."""

    rev: int
    since: float
    users: list[str]


class Room:
    def __init__(self, history: int) -> None:
        self.clients: dict[web.WebSocketResponse, Client] = {}
        self.history: deque[HistoryEntry] = deque(maxlen=int(history))
        self.typing: set[web.WebSocketResponse] = set()  # ws currently composing
        self._seq = 0
        # call id -> {ws, user, nick, cam, mic, grace, timer}. One entry per tab (a user with
        # two tabs is two peers); ws is None while the member is in grace.
        self.call: dict[str, CallMember] = {}
        self.photos: dict[str, PhotoRequest] = {}  # by the open request's id (_photo_frame)
        # pure call (spec 2026-10-10 §2): the WHOLE call's screen mode -- anyone in the call turns it
        # on or off for everyone; who did it last and whether that paused the movie, for the notice
        self.call_pure = False
        self.call_pure_by = ""
        self.call_pure_paused = False
        self.group = ""  # set by Hub.room(); call telemetry is keyed by it
        self.expire: asyncio.TimerHandle | None = None  # set while empty: wipes the room (Hub._arm_expire)
        self.stickers: list[Sticker] = []  # live stickers, oldest first (see plan_sticker)
        self.suboffsets: dict[str, float] = {}  # item id -> subtitle offset (s), one for the room; oldest first
        self.subfiles: dict[str, SubFile] = {}  # item id -> a subtitle the room plays synced (subsync.py)
        self.party = PartyRoom()  # the party room's own state (every chat room is one: `room:<id>`)
        self.gate_sent: list[Waiting] | None = None  # the waitingFor the room's pages last heard (Hub._watch_gate)
        self.gate: Gate | None = None
        self.active_at = time.time()  # last join/leave/play/chat: the homepage sorts by it
        self._sticker_seq = 0
        # call-joins one at a time: a join can await a TURN credential, and joins racing through
        # that await must not each see the call as it was before the others
        self.join_lock = asyncio.Lock()

    def end_call(self) -> None:
        """The last member left: the next call starts fresh (not pure)."""
        self.call_pure, self.call_pure_by, self.call_pure_paused = False, "", False

    def next_id(self) -> str:
        self._seq += 1
        return str(self._seq)

    def find(self, mid: str) -> HistoryEntry | None:
        """History entry with this id, or None once it has aged out of the buffer."""
        return next((e for e in self.history if e["id"] == mid), None)


class HistoryStore:
    """history.json: every room's messages and party state (path None = memory only).

    It holds {group: {"seq": n, "entries": [hist_wire(e), ...], "party": PartyRoom.to_json}}.

    seq is kept so ids keep counting up: a reply quote or reaction held by a client never points at a
    different message after a restart.
    """

    def __init__(self, path: str | None) -> None:
        self.path = path
        self._warned = False
        self.was_read = False  # load() found a history.json it could read: what isn't in it is in no room

    def load(self) -> dict[str, Json]:
        if not self.path:
            return {}
        try:
            with open(self.path, encoding="utf-8") as f:
                data: Json = json.load(f)
        except FileNotFoundError:
            return {}
        except Exception as e:
            log.warning("history.json unreadable (%s); starting with empty chat", e)
            return {}
        if not isinstance(data, dict):
            return {}
        self.was_read = True
        return data

    def write(self, rooms: dict[str, Room]) -> bool:
        """Whether what is on disk is `rooms` now (memory only: it always is)."""
        if not self.path:
            return True
        data: HistoryFile = {}
        for g, r in rooms.items():
            p = r.party.to_json(wire.now_ms(), r.active_at)
            if r.history or p:
                data[g] = {"seq": r._seq, "entries": [hist_wire(e) for e in r.history]}
                if p:
                    data[g]["party"] = p
        try:
            # backslashreplace: a lone surrogate used to fail every write, all rooms'
            write_json(self.path, data, errors="backslashreplace", ensure_ascii=False)
            self._warned = False
            return True
        except (OSError, ValueError) as e:
            if not self._warned:
                log.warning("cannot write %s (%s); chat history will not survive a restart", self.path, e)
                self._warned = True
            return False


class Outbox:
    """One chat socket's outgoing frames, sent in order by their own task.

    A receiver that reads slowly (a call photo on a thin link) or not at all (a frozen tab, a wedged proxy)
    used to park the SENDER's read loop inside send_str, and with it every broadcast to the rest of the
    room. Now only this queue waits. Past OUTBOX_MAX_BYTES queued, or a frame not taken in
    OUTBOX_SEND_TIMEOUT_S, the socket is aborted -- abort, not close: close() waits for a write buffer that
    will never drain -- and its handler cleans up as for any other disconnect.
    """

    def __init__(self, ws: web.WebSocketResponse, abort: Callable[[], object], label: str = "") -> None:
        self.ws, self._abort, self.label = ws, abort, label
        self.q: deque[str] = deque()
        self.size = 0  # chars queued (frames are ASCII JSON: about bytes)
        self.dead = False
        self._wake = asyncio.Event()
        self.task = asyncio.create_task(self._run())

    def put(self, data: str) -> None:
        if self.dead:
            return
        self.size += len(data)
        if self.size > OUTBOX_MAX_BYTES:
            self.kill("its send queue passed %d" % OUTBOX_MAX_BYTES)
            return
        self.q.append(data)
        self._wake.set()

    async def _run(self) -> None:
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

    def kill(self, why: str) -> None:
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

    def close(self) -> None:
        self.dead = True
        self.q.clear()
        self.task.cancel()

    async def flush(self, timeout: float) -> None:
        """Wait (up to timeout s) until everything queued has been sent (size counts a frame until its send returns)."""
        end = time.monotonic() + timeout
        while self.size > 0 and not self.dead and time.monotonic() < end:
            await asyncio.sleep(0.02)


class Conn:
    """A chat socket past its hello: what every frame handler gets."""

    __slots__ = ("room", "ws", "user", "lat")

    def __init__(self, room: Room, ws: web.WebSocketResponse, user: str, lat: SocketLat) -> None:
        self.room, self.ws, self.user, self.lat = room, ws, user, lat

    @property
    def rec(self) -> Client | None:
        return self.room.clients.get(self.ws)


def _copy_num(v: object, cap: float) -> int:
    """A copy-state number: a finite non-negative one, at most cap, else 0."""
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or v < 0:
        return 0
    return int(min(v, cap))


def _id8(item: object) -> str:
    return str(item)[:8] if item else "-"


def _sec(pos: float) -> str:
    """A position for a log line: tenths, without a trailing .0."""
    out = "%.1f" % (pos or 0)
    return out[:-2] if out.endswith(".0") else out


def timeline_note(
    before: tuple[str | None, str, float, str, int], tl: Timeline, now: int, mtype: str, op: object = None
) -> str:
    """One log line's worth of what a timeline frame changed, or "" for a change not worth a line.

    Not worth one: the room starting to play once everyone is ready, or again after a stall (the same item
    and why, only the phase moved on to playing). before: (item, phase, position, why, rev) just before the
    change.
    """
    item, phase, pos, why, rev = before
    if tl.rev == rev:
        return ""
    if tl.item == item and tl.why == why and tl.phase == "playing" and phase in ("starting", "loading", "waiting"):
        return ""
    out = "op=%s%s item=%s pos=%s phase=%s why=%s" % (
        mtype,
        "/%s" % op if op else "",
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


def shows_note(was: list[ShowWire], now: list[ShowWire]) -> str:
    """What a shows edit changed, for its log line.

    Each show by key (series or movie), +added -removed, and next old>new.
    """

    def key(x: ShowWire) -> str:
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

    def __init__(
        self,
        config: Config,
        profiles: ProfileStore | None = None,
        calllog: CallLog | None = None,
        history: HistoryStore | None = None,
        identify: Whoami | None = None,
        turn: Turn | None = None,
        probe: RelayProbe | None = None,
        gifs_dir: str | None = None,
    ) -> None:
        self.config = config
        self.rooms: dict[str, Room] = {}
        self.history = history if history is not None else HistoryStore(None)
        self._save_timer: asyncio.TimerHandle | None = None
        self._profile_timer: asyncio.TimerHandle | None = None
        self.outboxes: dict[web.WebSocketResponse, Outbox] = {}  # every chat socket past its hello
        # async token -> the Jellyfin account's name ("" = not a user's token, None = Jellyfin
        # can't be asked now). None: the hello's own user name is trusted (tests; JELLYFIN_AUTH off).
        self.ident = Identity(identify)  # who a Jellyfin token is, for the hello and the HTTP routes
        self._refused_logged: dict[tuple[str, str], float] = {}  # (ip, reason) -> when a refused hello was last logged
        self.turn = turn  # calls.Turn (TURN from the environment), or None: STUN from the config only
        self.probe = probe  # relayprobe.RelayProbe (tickets for the relay probe), or None: no probe
        # Call sessions/stats/events for the admin page (calltel.py); a throwaway in tests.
        self.calllog = calllog if calllog is not None else calltel.CallLog(None)
        # Nickname + color, persisted. Replaces the old process-lifetime `nicks` dict: a
        # deploy kickstarts the agent, and losing everyone's identity on every ship was the
        # whole reason this exists.
        self.profiles = profiles if profiles is not None else profilesmod.ProfileStore(None)
        self._profile_warned_unpersisted = False  # mirrors config_state.warned_unpersisted below
        self.emotes: EmoteCache | None = None  # (set by make_app): sticker names are checked against it
        # called with a group: the room's own 7TV sets changed (emotepoll sets it)
        self.emote_sets_changed: Callable[[str], object] | None = None
        self.build = ""  # web_build() of the files served (create_app): tabs on older code offer a reload
        self.calls = calls.CallRelay(self)  # call + photo frames (calls.py)
        self.sticker_rate: dict[str, StickerRate] = {}  # user -> sticker_gate state; per USER so extra tabs don't help
        self.parties = rooms.PartyRooms(self)  # party rooms' lifecycle (rooms.py)
        self.gifs = roomgifs.RoomGifs(self, gifs_dir)  # the rooms' own GIFs (gifs_dir None: in memory, for tests)
        self.my_gifs = mygifs.MyGifs(self)  # people's own, kept with their profiles
        self.gif_search = gifsearch.GifSearch(self)  # who gets the host's KLIPY key
        self._bg: set[asyncio.Task[None]] = set()  # background tasks (let_go), held so they aren't collected

    def _note_profile_persist(self) -> None:
        """Warn once on the transition into a failing profiles.json.

        Not on every nick/color write, or an unwritable path floods the log. Mirrors refresh_emotes' use
        of config_state["warned_unpersisted"]. This failure is otherwise silent: each browser re-seeds
        nick/color from localStorage on every hello, so a single-device session looks and survives
        restarts fine either way -- the only real symptom is that cross-device sync, the entire point of
        profiles.json, never happens.
        """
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

    def save_profiles(self) -> None:
        """Write profiles.json once a burst of /nick, /color and hello seeds has settled.

        Each used to rewrite the whole file synchronously on the event loop, as fast as frames arrived.
        """
        if self._profile_timer is None:
            self._profile_timer = asyncio.get_running_loop().call_later(PROFILE_SAVE_DELAY_S, self.flush_profiles)

    def flush_profiles(self) -> None:
        if self._profile_timer is not None:
            self._profile_timer.cancel()
            self._profile_timer = None
        self.profiles.save()
        self._note_profile_persist()

    def _log_refusal(self, reason: str, group: str, ip: str) -> None:
        """Log a refusal once a minute per address and reason.

        A tab still running an overlay from before identity checks retries every couple of seconds until
        it is reloaded.
        """
        now, key = time.monotonic(), (ip, reason)
        if now - self._refused_logged.get(key, -1e9) < 60:
            return
        if len(self._refused_logged) > 256:
            self._refused_logged.clear()
        self._refused_logged[key] = now
        log.info("hello refused (%s) group=%s ip=%s", reason, group, ip)

    async def _send_profile(self, room: Room, user: str) -> None:
        """Push the authoritative profile to every connection of `user` in this room.

        Also re-sync their per-connection records so the roster and later messages agree.
        """
        prof = self.profiles.get(user)
        data = dump({"type": "profile", "nick": prof["nick"], "color": prof["color"]})
        for ws, rec in list(room.clients.items()):
            if rec["user"] != user:
                continue
            rec["nick"] = prof["nick"]
            rec["color"] = prof["color"]
            await self._send(ws, data)

    # ---- chat history on disk (HistoryStore) and the empty-room wipe ----
    def restore_history(self) -> None:
        """Rooms from history.json, each armed to be wiped if nobody comes back to it."""
        for group, d in self.history.load().items():
            if not isinstance(d, dict) or not tlmod.is_room(group):
                continue  # (only a party room's id is a room: anything else in the file is not one)
            r = self.room(str(group))
            entries, seq, p = d.get("entries"), d.get("seq"), d.get("party")
            for e in entries if isinstance(entries, list) else []:
                ent = _restore_entry(e)
                if ent is not None:
                    r.history.append(ent)
            if isinstance(seq, int):
                r._seq = max(seq, r._seq)
            # its own section: a bad chat costs the chat only, never the room
            r.party = PartyRoom.from_json(p)
            active = p.get("active") if isinstance(p, dict) else None
            if isinstance(active, (int, float)) and not isinstance(active, bool):
                r.active_at = float(active)
            self._arm_expire(r.group, r)  # (nobody's in a room just restored; a named one isn't armed)
        if self.history.was_read:  # (else no room is known, and every GIF would look like nobody's)
            self.gifs.sweep()

    def save_history(self) -> None:
        if self._save_timer is None:
            self._save_timer = asyncio.get_running_loop().call_later(HISTORY_SAVE_DELAY_S, self.flush_history)

    def flush_history(self) -> bool:
        if self._save_timer is not None:
            self._save_timer.cancel()
            self._save_timer = None
        return self.history.write(self.rooms)

    def _arm_expire(self, group: str, room: Room) -> None:
        if room.expire is not None:
            room.expire.cancel()
            room.expire = None
        if room.party.kept:
            return  # a named party room stays until it's deleted

        def expire() -> None:
            room.expire = None
            if not room.clients and self.rooms.get(group) is room:
                self.rooms.pop(group, None)
                self.save_history()
                self.gifs.forget(room.party.gifs)

        grace = 60 * self.config.get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])
        room.expire = asyncio.get_running_loop().call_later(grace, expire)

    async def _suboffset_frame(self, c: Conn, m: SuboffsetIn) -> None:
        """One subtitle offset per item for the whole room.

        Kept (for a page that joins later) and sent to everyone, the sender too -- two people tuning at
        once both end on the server's last word.
        """
        room, ws, user = c.room, c.ws, c.user
        item, s = m.get("item"), sub_offset(m.get("s"))
        if not (isinstance(item, str) and _ITEM_ID_RE.match(item)) or s is None:
            return
        room.suboffsets.pop(item, None)
        room.suboffsets[item] = s
        while len(room.suboffsets) > SUB_OFFSETS_MAX:
            room.suboffsets.pop(next(iter(room.suboffsets)))
        rec = room.clients.get(ws)
        await self._broadcast(
            room, {"type": "suboffset", "item": item, "s": s, "user": user, "nick": _display_name(rec) if rec else user}
        )

    async def _subfile_frame(self, c: Conn, m: SubfileIn) -> None:
        """A party room plays one of an item's subtitles from its synced copy, or (key None) Jellyfin's again.

        The synced copy is subsync.py's: a fix that changes speed, which an offset can't. For everyone,
        like the offset; the key names a file /subsync/file serves, so a made-up one just finds nothing.
        """
        room, ws, user = c.room, c.ws, c.user
        item, sub, key, fmt = m.get("item"), m.get("sub"), m.get("key"), m.get("fmt")
        if not (isinstance(item, str) and _ITEM_ID_RE.match(item)):
            return
        rec = room.clients.get(ws)
        out: SubfileOut = {
            "type": "subfile",
            "item": item,
            "sub": None,
            "key": None,
            "fmt": None,
            "user": user,
            "nick": _display_name(rec) if rec else user,
        }
        if key is None:
            room.subfiles.pop(item, None)
        elif (
            isinstance(sub, int)
            and not isinstance(sub, bool)
            and 0 <= sub < 1000
            and isinstance(fmt, str)
            and fmt in ("srt", "ass")
            and isinstance(key, str)
            and _SUBFILE_KEY_RE.match(key)
        ):
            room.subfiles.pop(item, None)
            room.subfiles[item] = {"sub": sub, "key": key, "fmt": fmt}
            out["sub"], out["key"], out["fmt"] = sub, key, fmt
            while len(room.subfiles) > SUB_OFFSETS_MAX:
                room.subfiles.pop(next(iter(room.subfiles)))
        else:
            return
        await self._broadcast(room, out)

    async def _sticker_frame(self, c: Conn, m: StickerIn | UnstickerIn) -> None:
        room, ws, user = c.room, c.ws, c.user
        now = time.monotonic()
        prune_stickers(room.stickers, now)
        if m["type"] == "unsticker":
            sid = str(m.get("id") or "")
            st = next((x for x in room.stickers if x["id"] == sid), None)
            if st is not None and st["user"] == user:
                room.stickers.remove(st)
                await self._broadcast(room, {"type": "unsticker", "id": sid})
            return
        asked = m.get("gif")
        gif = self._attach(user, asked)
        e: str | None = None  # what is stuck, by name: None for nothing that may be
        if asked is None:
            names = self.emotes.view(room.group)[0] if self.emotes is not None else {}
            word, gifs = m.get("e"), [g["name"] for g in room.party.gifs]
            if sticker_ok(word, names, self.config.get("reactionSet", []), gifs):
                e = word
        elif gif is not None:
            # what a tab from before `gif` writes over the movie. KLIPY's name for one is free text: not that
            e = gif["name"] if gif["kind"] == "mine" else "GIF"
        scale = snap_scale(m.get("s"))

        async def no(reason: Literal["bad", "cooldown", "full"], retry_ms: int = 0) -> None:
            await self._send(ws, dump({"type": "sticker-no", "reason": reason, "retry_ms": retry_ms}))

        if scale is None or e is None:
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
        rec = room.clients.get(ws)
        st: Sticker = {
            "id": "s%d" % room._sticker_seq,
            "e": e,
            "gif": gif,
            "x": clamp01(m.get("x")),
            "y": clamp01(m.get("y")),
            "s": scale,
            "cost": scale * scale,
            "user": user,
            "nick": rec["nick"] if rec else "",
            "color": rec["color"] if rec else "",
            "t": now,
        }
        room.stickers.append(st)
        await self._broadcast(room, StickerOut(**sticker_wire(st, now), type="sticker", evicted=evict))

    def room(self, group: str) -> Room:
        r = self.rooms.get(group)
        if r is None:
            r = self.rooms[group] = Room(self.config.get("historySize", 50))
            r.group = group
        return r

    # ---- party room timeline (timeline.py; spec 2026-10-30 §5) ----
    def _players(self, room: Room) -> dict[int, str]:
        """{socket key: user} for the room's player sockets: the timeline counts each user once."""
        return {id(w): rec["user"] for w, rec in room.clients.items() if rec.get("player")}

    def _waiting_for(self, room: Room) -> list[Waiting]:
        """Who a start waits for, [{user, name}] (empty when the room isn't starting)."""
        names: dict[str, str] = {}
        for rec in room.clients.values():
            names.setdefault(rec["user"], _display_name(rec))
        return [{"user": u, "name": names.get(u, u)} for u in room.party.timeline.unready(self._players(room))]

    def _tl_wire(self, room: Room, now: int) -> TimelineOut:
        return TimelineOut(**room.party.timeline.wire(), type="timeline", now=now, waitingFor=self._waiting_for(room))

    async def _watch_gate(self, room: Room, sent: list[Waiting] | None = None) -> None:
        """After anything that can change who a start waits for: tell the pages, and log a long wait.

        The pages are told when that changed (a tl-ready that doesn't open the gate, a join, a leave
        send no timeline frame). The log gets a start that waited GATE_LOG_S or more, naming who held it
        last. sent: the waitingFor a timeline frame just carried.
        """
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

    def _dropped(self, room: Room, rec: Client | None) -> tuple[str, str] | None:
        """(user, nick) when the socket that just closed, `rec`, is a drop for the timeline, else None.

        A drop is a player's, its user's last one in the room, someone who can come back (not one Edit
        room just let go), in a room that pauses for it. Whether others remain is Timeline.leave's.
        """
        if not rec or not rec.get("player") or not room.party.drop_pause or not room.party.lets_in(rec["user"]):
            return None
        if any(r.get("player") and r["user"] == rec["user"] for r in room.clients.values()):
            return None
        return rec["user"], _display_name(rec)

    async def _timeline_leave(self, room: Room, ws: web.WebSocketResponse, rec: Client | None, lat: SocketLat) -> None:
        """A socket left a party room.

        A player's drop with no goodbye (the server's own silent close, a connection that just ended:
        not 1000/1001, which a reload or a closed tab sends) gets the timeline's grace while the room
        plays: it plays on, and DROP_GRACE_S later grace_over holds it if they aren't back (2026-11-10:
        the socket died while their copy, call and HTTP carried on).
        """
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
            await self._broadcast(room, self._copy_states(room))
            log.info(
                "drop grace group=%s user=%s code=%s for=%gs",
                room.group,
                dropped[0],
                getattr(ws, "close_code", None),
                tlmod.DROP_GRACE_S,
            )
            asyncio.get_running_loop().call_later(tlmod.DROP_GRACE_S, self._grace_over_soon, room, dropped[0])

    def _grace_over_soon(self, room: Room, user: str) -> None:
        task = asyncio.create_task(self._grace_over(room, user))
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    async def _grace_over(self, room: Room, user: str) -> None:
        if self.rooms.get(room.group) is not room:
            return  # the room went (or was replaced) meanwhile
        tl = room.party.timeline
        held = tl.grace_over(wire.now_ms(), self._players(room), user)
        if tl.note:
            log.info("drop %s group=%s user=%s", tl.note, room.group, user)
            tl.note = ""
        if held:
            await self._send_timeline(room)
        await self._broadcast(room, self._copy_states(room))  # (not away any more: held for, or gone)

    async def _send_timeline(self, room: Room) -> None:
        room.active_at = time.time()
        self.save_history()  # a restart (deploy) mid-party keeps the place
        frame = self._tl_wire(room, wire.now_ms())
        await self._broadcast(room, frame)
        await self._watch_gate(room, frame["waitingFor"])

    async def _room_meta_frame(self, c: Conn, m: RoomMetaIn) -> None:
        # naming a passing room keeps it for good: past ROOMS_MAX that would be a way around create()'s
        # cap (a hello to any unused room id makes one), so the name stays off and the editor is told
        if not c.room.party.kept and room_name(m.get("name")) and self.parties.full():
            m = m.copy()
            del m["name"]
            await self._send(c.ws, dump({"type": "error", "reason": "rooms-full"}))
        await self.parties.edit(c.room, c.user, m)

    async def _shows_frame(self, c: Conn, m: ShowsIn) -> None:
        # the room's shows aren't playback: any member edits them, a page whose player failed too
        # (review R2: a non-player's edits were dropped, so a change half-saved). add and next only: the
        # whole list (removing, reordering) comes with a room-meta
        op = m.get("op")
        if c.rec is None or op not in ("add", "next"):
            return
        was = c.room.party.shows_wire()
        if c.room.party.shows_edit(op, m.get("series"), m.get("next"), c.user, movie=m.get("movie")):
            log.info(
                "shows group=%s by=%s op=%s %s",
                c.room.group,
                c.user,
                op,
                shows_note(was, c.room.party.shows_wire()),
            )
            await self.send_shows(c.room)

    async def _copy_pref_frame(self, c: Conn, m: CopyPrefIn) -> None:
        """A member's own party-copies choice for this party room (Streaming only, or download).

        Every page of theirs in the room hears it.
        """
        on = m.get("streamOnly")
        if c.rec is None or not isinstance(on, bool):
            return
        if c.room.party.set_stream_only(c.user, on):
            log.info("stream-only group=%s user=%s %s", c.room.group, c.user, "on" if on else "off")
            self.save_history()
        data = dump({"type": "copy-pref", "streamOnly": c.user in c.room.party.stream_only})
        for ws, rec in list(c.room.clients.items()):
            if rec["user"] == c.user:
                await self._send(ws, data)

    async def _copy_state_frame(self, c: Conn, m: CopyStateIn) -> None:
        """What a page holds of what the room plays, and how its player is doing.

        {item, mode stream|copy|pieces, ahead s here past the room, held bytes, budget bytes}
        (web/src/copies/pieces/: a movie in pieces, as much as that browser's storage budget allows).
        The room hears everyone's (copy-states), so who would be next to stall shows before it happens.
        A page that stops sending drops out with its socket. How its player is doing: state
        (PLAYER_STATES), eta s until that's over (for low, until it runs dry), None when it can't tell:
        the others' pages say so while the room waits, or plays on.
        """
        if c.rec is None:
            return
        item = m.get("item")
        mode = m.get("mode")
        state = m.get("state")
        state = state if isinstance(state, str) and state in PLAYER_STATES else "ok"
        eta = _copy_num(m.get("eta"), 600) or None
        was = (c.rec.get("copy") or {}).get("state", "ok")
        if state != was and (state in LOGGED_STATES or was in LOGGED_STATES):
            log.info("player group=%s user=%s %s -> %s eta=%s", c.room.group, c.user, was, state, eta)
        c.rec["copy"] = {
            "item": item if isinstance(item, str) and _ITEM_ID_RE.match(item) else None,
            "mode": mode if isinstance(mode, str) and mode in ("stream", "copy", "pieces") else "stream",
            "ahead": _copy_num(m.get("ahead"), 1e6),
            "held": _copy_num(m.get("held"), 1e15),
            "budget": _copy_num(m.get("budget"), 1e15),
            "state": state,
            "eta": eta,
        }
        await self._broadcast(c.room, self._copy_states(c.room))

    def _copy_states(self, room: Room) -> CopyStatesOut:
        users: list[CopyUser] = []
        for rec in room.clients.values():
            if rec.get("copy"):
                users.append(CopyUser(**rec["copy"], user=rec["user"], name=_display_name(rec)))
        # (whose connection just died, while the room plays on for them: timeline.py's grace)
        for user, name in room.party.timeline.away():
            users.append({"user": user, "name": name, "item": None, "mode": "stream", "state": "away", "eta": None})
        return {"type": "copy-states", "users": users}

    async def send_shows(self, room: Room) -> None:
        room.active_at = time.time()
        self.save_history()
        await self._broadcast(room, {"type": "shows", "shows": room.party.shows_wire()})

    def let_go(self, ws: web.WebSocketResponse, frame: ServerMessage) -> None:
        """Send one last frame, then close the socket.

        In a task of its own, so whoever caused it (an editor's read loop, an HTTP handler) isn't held
        while the frame drains (review R6).
        """
        box = self.outboxes.get(ws)
        if box is not None:
            box.put(dump(frame))

        async def close() -> None:
            if box is not None:
                await box.flush(1.0)
            try:
                await ws.close()
            except Exception:
                pass

        task = asyncio.create_task(close())
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    async def _timeline_frame(self, c: Conn, m: TimelineIn | TlPlayerIn) -> None:
        room, ws, user = c.room, c.ws, c.user
        tl = room.party.timeline
        rec = room.clients.get(ws)
        if rec is None:
            return
        if m["type"] == "tl-player":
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
        if m["type"] == "tl-load":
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
        elif m["type"] == "tl-cmd":
            changed = tl.command(now, players, who, m.get("op"), m.get("pos"), rev)
        elif m["type"] == "tl-ready":
            changed = tl.mark_ready(now, players, id(ws), rev)
        elif m["type"] == "tl-wait":
            changed = tl.wait(now, players, id(ws), who, rev, m.get("on") is True)
        elif m["type"] == "tl-next":
            changed = tl.up_next(now, players, who, m.get("op"), m.get("item"), rev, m.get("pos"))
        else:  # tl-ended
            changed = tl.ended(now, players, who, rev)
        if changed:
            op = m.get("op") if m["type"] in ("tl-cmd", "tl-next") else None
            line = timeline_note(before, tl, now, m["type"], op)
            if line:
                if m["type"] == "tl-cmd" and m.get("via") in CMD_VIA:
                    line += " via=%s" % m.get("via")
                log.info("timeline group=%s by=%s %s", room.group, user, line)
            await self._send_timeline(room)
            return
        if m["type"] in ("tl-load", "tl-cmd", "tl-next"):
            # dropped (stale seek, nothing to do): the sender gets the room's real state back
            await self._send(ws, dump(self._tl_wire(room, now)))
        await self._watch_gate(room)

    def _present(self, room: Room) -> list[str]:
        names: dict[str, str] = {}
        for rec in room.clients.values():
            names.setdefault(rec["user"], _display_name(rec))
        return list(names.values())

    def who(self, room: Room) -> list[Present]:
        """_present with whose each name is: [{user, name, pic}], in its order.

        pic: the id of their account picture, "" for none. Beside the names, not instead: a tab from
        before this reads those.
        """
        out: dict[str, Present] = {}
        for rec in room.clients.values():
            u = rec["user"]
            if u not in out:
                out[u] = {"user": u, "name": _display_name(rec), "pic": self.profiles.get(u)["pic"]}
        return list(out.values())

    def _present_frame(self, room: Room) -> PresentOut:
        return {"type": "present", "users": self._present(room), "who": self.who(room)}

    def _history_pics(self, room: Room) -> dict[str, str]:
        """{user: picture id} of whoever wrote the chat's history and has one: they may not be here now."""
        pics = {u: self.profiles.get(u)["pic"] for u in {e["user"] for e in room.history}}
        return {u: pic for u, pic in pics.items() if pic}

    def _typing_payload(self, room: Room) -> TypingOut:
        users: list[Waiting] = []
        for ws in room.typing:
            rec = room.clients.get(ws)
            if rec is not None:
                users.append({"user": rec["user"], "name": _display_name(rec)})
        return {"type": "typing", "users": users}

    async def _send(self, ws: web.WebSocketResponse, data: str) -> None:
        """Queue one frame for `ws` on its Outbox: never waits for the receiver.

        A socket that can't take its frames is aborted there, and its own handler removes it from the
        room.
        """
        box = self.outboxes.get(ws)
        if box is not None:
            box.put(data)

    async def _broadcast(self, room: Room, obj: ServerMessage, exclude: web.WebSocketResponse | None = None) -> None:
        data = dump(obj)
        for ws in list(room.clients):
            if ws is not exclude:
                await self._send(ws, data)

    def _silence_detail(self, ws: web.WebSocketResponse, lat: SocketLat) -> str:
        """What the silent-close line says about why.

        A browser answers pings from its network service, so a page that is busy, hidden, frozen or even
        navigated away keeps ponging; it goes quiet only when its link is gone (the machine slept, Wi-Fi
        dropped) or when its main thread is stuck while more than ~100 KB of frames wait for it (Chrome
        stops reading the socket then; measured 11-09). buffered: bytes the kernel would not take, and
        queued: the Outbox's backlog. Both can grow only in the second case, and only if tailscale
        serve, which sits in between, stops reading too.
        """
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
    def _leave_detail(ws: web.WebSocketResponse, lat: SocketLat) -> str:
        """What the leave line says about how a socket ended.

        code: the close code as this end saw it (1000/1001 = the page said goodbye; 1006 = the
        connection ended with no goodbye, this server's own silent close included: its line comes just
        before). after: how long it was open. last_pong: how long since the page last answered a ping (a
        socket that was fine until the moment it closed, or one already quiet).
        """
        now = time.monotonic()
        pong = lat.get("pong_at")
        return "code=%s after=%ds last_pong=%s rtt=%s" % (
            getattr(ws, "close_code", None),
            now - lat.get("since", now),
            "never" if pong is None else "%.1fs" % (now - pong),
            "%gms" % lat["rtts"][-1] if lat.get("rtts") else "-",
        )

    async def _rtt_ping_loop(
        self, ws: web.WebSocketResponse, lat: SocketLat, room: Room, abort: Callable[[], object]
    ) -> None:
        await asyncio.sleep(WS_FIRST_PING_S)  # first number quickly, then every WS_RTT_PING_S
        while not ws.closed:
            rec = room.clients.get(ws)
            player = rec is not None and rec.get("player")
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

    def _attach(self, user: str, asked: object) -> Attached | None:
        """The GIF a message or a sticker of `user` carries, or None: none asked for, or refused."""
        return attach(asked, self.profiles.gifs(user), self.gif_search.on)

    # ---- the frames a joined socket sends ----
    async def _handle_message(self, c: Conn, m: PageMessage, raw: str) -> None:
        match m["type"]:
            case "msg":
                await self._msg_frame(c, m)
            case "react":
                await self._react_frame(c, m)
            case "nick":
                await self._nick_frame(c, m)
            case "color":
                await self._color_frame(c, m)
            case "typing":
                await self._typing_frame(c, m)
            case "sticker" | "unsticker":
                await self._sticker_frame(c, m)
            case "suboffset":
                await self._suboffset_frame(c, m)
            case "subfile":
                await self._subfile_frame(c, m)
            case "clock":
                await self._clock_frame(c, m)
            case "room-meta":
                await self._room_meta_frame(c, m)
            case "shows":
                await self._shows_frame(c, m)
            case "copy-pref":
                await self._copy_pref_frame(c, m)
            case "copy-state":
                await self._copy_state_frame(c, m)
            case "tl-player" | "tl-load" | "tl-cmd" | "tl-ready" | "tl-wait" | "tl-ended" | "tl-next":
                await self._timeline_frame(c, m)
            case "call-join" | "call-leave" | "call-media" | "call-pure" | "rtc":
                await self.calls.frame(c, m, raw)
            case "call-photo-req" | "call-photo-part" | "call-photo-end" | "call-photo-no":
                await self.calls.photo_frame(c, m)
            case "call-stats":
                await self._call_stats_frame(c, m)
            case "call-event":
                await self._call_event_frame(c, m)
            case _:
                assert_never(m)

    async def _msg_frame(self, c: Conn, m: MsgIn) -> None:
        room, user = c.room, c.user
        # an attached GIF is all there is, whatever else the frame says; its name is the text
        asked = m.get("gif")
        gif = self._attach(user, asked)
        if asked is not None and gif is None:
            return
        text = gif["name"] if gif else _clean_text(m.get("text", "")).strip()[:2000]
        if not text:
            return
        # item is display-only and sanitized. user, nick and color
        # are NEVER read from the payload -- identity stays pinned to the profile.
        item = _clean_field(m.get("item"), 120)
        rec = c.rec
        entry: HistoryEntry = {
            "id": room.next_id(),
            "user": user,
            "text": text,
            "gif": gif,
            "nick": rec["nick"] if rec else "",
            "item": item,
            "color": rec["color"] if rec else "",
            "replyTo": reply_wire(room, m.get("replyTo")),
            "ts": int(time.time()),
            "reactions": {},
        }
        room.history.append(entry)
        room.active_at = time.time()
        self.save_history()
        await self._broadcast(room, MsgOut(**hist_wire(entry), type="msg"))

    async def _react_frame(self, c: Conn, m: ReactIn) -> None:
        emoji, mid = m.get("emoji"), str(m.get("id") or "")
        if not isinstance(emoji, str) or emoji not in self.config.get("reactionSet", []):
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
    def set_nick(self, user: str, nick: object) -> None:
        """As a client sent it -> no control characters, trimmed, at most 64; "" is their account name again."""
        self.profiles.set_nick(user, _clean_field(nick, 64))
        self.save_profiles()

    def set_color(self, user: str, color: object) -> None:
        """As a client sent it -> #rrggbb, a dark one lifted until it reads on the dark panel.

        Anything else is "", the default color again.
        """
        self.profiles.set_color(user, _normalize_color(color))
        self.save_profiles()

    async def tell_profile(self, room: Room, user: str, nick: bool) -> None:
        """What `room` hears once `user`'s profile was set.

        Their own sockets there get it (a `profile` frame), and after a name (`nick`) everyone's list of
        who's here is sent again.
        """
        await self._send_profile(room, user)
        if nick:
            await self._broadcast(room, self._present_frame(room))

    def _rooms_of(self, user: str) -> list[Room]:
        """The rooms `user` has a socket in."""
        return [r for r in self.rooms.values() if any(rec["user"] == user for rec in r.clients.values())]

    async def send_to(self, user: str, obj: ServerMessage) -> None:
        """To every chat socket of `user`, in every room."""
        data = dump(obj)
        for room in self._rooms_of(user):
            for ws, rec in list(room.clients.items()):
                if rec["user"] == user:
                    await self._send(ws, data)

    async def edit_picture(self, user: str, data: bytes | None) -> Profile:
        """Set their account picture, saved at once, and return their profile now.

        `data`: a JPEG that is profiles.picture_ok; None: none again. The one it replaces is deleted. Every
        room they are in hears it: who's here (with pictures) is sent again. OSError: it can't be written,
        and nothing changed.
        """
        self.profiles.set_picture(user, data)
        self.flush_profiles()
        for room in self._rooms_of(user):
            await self._broadcast(room, self._present_frame(room))
        return self.profiles.get(user)

    async def edit_profile(self, user: str, changes: Mapping[str, object]) -> Profile:
        """POST /profile: `changes` holds "nick" and/or "color", each as its frame would carry it.

        Every room `user` has a socket in hears it as after that frame. -> their profile now.
        """
        if "nick" in changes:
            self.set_nick(user, changes["nick"])
        if "color" in changes:
            self.set_color(user, changes["color"])
        for room in self._rooms_of(user):
            await self.tell_profile(room, user, "nick" in changes)
        return self.profiles.get(user)

    async def _nick_frame(self, c: Conn, m: NickIn) -> None:
        if c.rec is None:
            return
        self.set_nick(c.user, m.get("nick"))
        await self.tell_profile(c.room, c.user, True)

    async def _color_frame(self, c: Conn, m: ColorIn) -> None:
        if c.rec is None:
            return
        self.set_color(c.user, m.get("color"))
        await self.tell_profile(c.room, c.user, False)

    async def _typing_frame(self, c: Conn, m: TypingIn) -> None:
        before = c.ws in c.room.typing
        if m.get("state"):
            c.room.typing.add(c.ws)
        else:
            c.room.typing.discard(c.ws)
        if (c.ws in c.room.typing) != before:  # (a page repeats its state while typing: nothing new)
            await self._broadcast(c.room, self._typing_payload(c.room))

    # Call telemetry: stored for the admin page, never relayed to anyone. Stats need call
    # membership; events don't (a join can fail before there is any).
    async def _call_stats_frame(self, c: Conn, m: CallStatsIn) -> None:
        """A member's report on one of its links.

        `peer` must be someone else in this call (a member in grace counts: the report can trail a
        leave): any other name would be a made-up pair on /admin, and a new row in calllog.latest per
        name (review 2026-10-10 #8).
        """
        mine = self.calls.owned(c.room, c.ws)
        data = m.get("data")
        peer = data.get("peer") if isinstance(data, dict) else None
        if mine is not None and any(cid != mine and e["user"] == peer for cid, e in c.room.call.items()):
            self.calllog.client_stats(
                id(c.ws), c.room.group, c.user, m.get("data"), chat_rtt=rtt_summary(c.lat["rtts"])
            )

    async def _call_event_frame(self, c: Conn, m: CallEventIn) -> None:
        self.calllog.client_event(id(c.ws), c.room.group, c.user, m.get("data"))

    async def _clock_frame(self, c: Conn, m: ClockIn) -> None:
        t = m.get("c")
        if isinstance(t, (int, float)) and not isinstance(t, bool):
            await self._send(c.ws, dump({"type": "clock", "c": t, "s": wire.now_ms()}))

    async def handle(self, ws: web.WebSocketResponse, ip: str = "", abort: Callable[[], object] | None = None) -> None:
        """One chat socket, hello to goodbye.

        abort: drops the connection at once (the Outbox's last resort for a socket that stopped
        reading).
        """
        group = user = None
        room = None
        lat = SocketLat(**rtt_new(), unanswered=0, since=time.monotonic(), pong_at=None)
        pinger = None
        rec = None
        try:
            async with asyncio.timeout(HELLO_WAIT_S):  # (a TimeoutError ends the socket, below)
                first = await ws.receive()
                while first.type in (WSMsgType.PING, WSMsgType.PONG):  # autoping is off
                    if first.type == WSMsgType.PING:
                        await ws.pong(first.data)
                    first = await ws.receive()
            if first.type != WSMsgType.TEXT:
                return
            hello = read_hello(first.data) if len(first.data) <= HELLO_MAX else None
            if hello is not None:
                group = _clean_field(hello.get("groupId"), GROUP_ID_MAX)
            # anything but a party room's id is refused before anyone asks Jellyfin who the token is
            if hello is None or not tlmod.is_room(group):
                await ws.send_str(dump({"type": "error", "reason": "bad-hello"}))
                return
            # The page's own Jellyfin sign-in decides who this is; the hello's `user` is only what
            # the page believes (and anyone can type any name there), trusted with checks off.
            user, why = await self.ident.user(hello.get("token"), hello.get("user"), "guest")
            if user is None:
                reason = "auth" if why == "auth" else "auth-unavailable"
                self._log_refusal(reason, group, ip)
                await ws.send_str(dump({"type": "error", "reason": reason}))
                return
            no = self.parties.refuse(group, user)
            if no is not None:
                if no["reason"] == "not-invited":
                    self._log_refusal("not-invited", group, ip)
                await ws.send_str(dump(no))
                return
            prof = self.profiles.get(user)  # (the server's alone: the hello carries no name or color)
            nick, color = prof["nick"], prof["color"]
            self.profiles.touch(user)
            fresh = group not in self.rooms
            room = self.room(group)
            if not room.party.meta.get("by"):
                # a room made by a hello (a link to an unused id) is its first comer's: a guest's first
                # edit no longer makes them its creator, who decides who may join
                room.party.meta = room_meta({**room.party.meta, "by": user, "created": int(time.time())})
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
                dump(
                    {
                        "type": "joined",
                        "room": group,
                        "you": user,
                        "nick": nick,
                        "color": color,
                        "history": [hist_wire(e) for e in room.history],
                        "present": self._present(room),
                        "who": self.who(room),
                        "pics": self._history_pics(room),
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
                        "subfiles": dict(room.subfiles),
                        "timeline": JoinedTimeline(**room.party.timeline.wire(), waitingFor=self._waiting_for(room)),
                        "meta": room.party.meta.copy(),
                        "shows": room.party.shows_wire(),
                        "gifs": room.party.gifs,
                        "myGifs": self.profiles.gifs(user),
                        "goneGifs": self.my_gifs.gone(room),
                        "gifSearch": self.gif_search.id,
                        "streamOnly": user in room.party.stream_only,
                        "fresh": fresh,
                        "now": wire.now_ms(),
                    }
                )
            )
            if room.typing:  # (typing frames go out only on a change: who is typing already)
                box.put(dump(self._typing_payload(room)))
            await self._broadcast(room, self._present_frame(room), exclude=ws)
            # (back: a reconnecting room page's own account of how it lost its last socket)
            log.info(
                "join group=%s user=%s clients=%d%s", group, user, len(room.clients), wire.back_note(hello.get("back"))
            )
            # (with or without a player: a page that gave up during the outage is back too, and holds nobody)
            # (play: where its player is, for a drop's reconcile; timeline.py back)
            tl = room.party.timeline
            away = tl.in_grace(user)
            moved = tl.back(wire.now_ms(), self._players(room), user, wire.clean_play(hello.get("play")))
            if away:
                await self._broadcast(room, self._copy_states(room))
            if tl.note:
                log.info("drop back group=%s user=%s %s", group, user, tl.note)
                tl.note = ""
            if moved:
                await self._send_timeline(room)
            else:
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
                m = read_message(msg.data)
                if m is not None:
                    await self._handle_message(conn, m, msg.data)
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
                was_typing = ws in room.typing
                room.typing.discard(ws)
                await self._broadcast(room, self._present_frame(room))
                if was_typing:
                    await self._broadcast(room, self._typing_payload(room))
                log.info(
                    "leave group=%s user=%s clients=%d %s", group, user, len(room.clients), self._leave_detail(ws, lat)
                )
            # After the socket has left room.clients, so the grace broadcast doesn't try it.
            if room is not None:
                await self.calls.disconnect(room, ws)
            self.calllog.forget_socket(id(ws))
            if room is not None:
                await self._timeline_leave(room, ws, rec, lat)
            # The last one out: the room (and its chat) goes once it has stayed empty for /admin's
            # roomGraceMin, unless it's named. A reload, a reconnect or a restart comes back well inside it.
            if room is not None and not room.clients and self.rooms.get(room.group) is room:
                self._arm_expire(room.group, room)


# ---- HTTP routes ----
def _other_site(request: web.Request) -> bool:
    """Whether a page of another site opened this socket (no Origin: not a browser's page)."""
    origin = request.headers.get("Origin")
    if origin is None:
        return False
    host = urllib.parse.urlsplit(origin).netloc.lower()
    return host not in (request.host.lower(), request.headers.get("X-Forwarded-Host", "").lower()) or not host


async def ws_handler(request: web.Request) -> web.StreamResponse:
    # With Jellyfin sign-in a page of another site has no token to say hello with. Without it, any site
    # a viewer visits could join as anyone and read the chat.
    if not request.app[keys.HUB].ident.on and _other_site(request):
        log.warning(
            "chat socket refused: a page at %r asked for host %r (a proxy must pass the Host header on)",
            request.headers.get("Origin", "")[:200],
            request.host[:200],
        )
        return web.Response(status=403, text="another site's page")
    # autoping off so Hub.handle sees the pongs it times; it answers pings itself.
    ws = web.WebSocketResponse(heartbeat=20, autoping=False, max_msg_size=WS_FRAME_MAX)
    await ws.prepare(request)
    ip = wire.client_ip(request)  # (same rule as /telemetry)

    def abort() -> None:
        t = request.transport
        if t is not None:
            t.abort()

    await request.app[keys.HUB].handle(ws, ip=ip, abort=abort)
    return ws


async def _close_sockets(app: web.Application) -> None:
    """Shutdown: close every open WebSocket now (1001 going away).

    Left open, each held the shutdown until its heartbeat gave up (~30 s); Docker SIGKILLs after 10 s,
    before the history/profile flushes in the cleanup contexts ran.
    """

    async def close(ws: web.WebSocketResponse) -> None:
        try:
            await asyncio.wait_for(ws.close(code=aiohttp.WSCloseCode.GOING_AWAY, message=b"server shutdown"), 2)
        except Exception:
            pass

    socks = list(app[keys.HUB].outboxes) + list(app[keys.PROBE_SOCKS])
    await asyncio.gather(*(close(ws) for ws in socks))
