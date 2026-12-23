"""Call telemetry — what the admin page's Calls section shows.

Two sources:
  * the server's own view of call membership (Hub._call_frame / grace expiry): sessions with
    who joined, left, reconnected or dropped. Authoritative — no client can forge these.
  * what each browser reports over its chat socket while in the call: per-connection stats
    ("call-stats", ~every 30 s per peer) and events ("call-event": join outcomes, camera
    fallbacks, errors). The server stamps each report with the chat round trip it measured
    for that same socket, and takes user/room from the socket, never from the payload.

Everything is kept in memory for the page and appended to telemetry.jsonl as "call",
"callstats" and "callevent" rows; recent sessions are rebuilt from that file's tail at
startup so a deploy doesn't blank the page. None of these types are accepted by the HTTP
/telemetry endpoint (its sanitizer only knows the player types), so they can't be forged.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from collections import deque
from collections.abc import Callable
from typing import TYPE_CHECKING, Any, TypedDict

from watchparty import telemetry

if TYPE_CHECKING:
    from watchparty.call.calls import RosterEntry
    from watchparty.telemetry import RttSummary

SESSION_KEEP = 30  # finished calls kept for the page
STATS_KEEP = 300  # recent stats rows kept (the page shows the latest per pair)
EVENTS_KEEP = 200
STATS_MIN_S = 10  # per socket and peer: at most one stats row this often
EVENTS_PER_MIN = 20  # per socket
STATS_FRESH_S = 90  # a pair's latest stats count as "live" this long
TAIL_BYTES = 2_000_000  # how much of telemetry.jsonl startup reads back
RESTART_WINDOW_S = 120  # a session that starts this soon after startup may be a restart split

log = logging.getLogger("watchparty")

_CTRL = re.compile(r"[\x00-\x1f\x7f]")

# Field contracts for what clients may send. Anything else is dropped; strings are
# ctrl-stripped and cut, numbers clamped, enums checked.
_STATS_NUM = {
    "rttMs": 60000,
    "inKbps": 1e6,
    "outKbps": 1e6,
    "lossPct": 100,
    "jitterMs": 60000,
    "inH": 10000,
    "inFps": 240,
    "outH": 10000,
    "outFps": 240,
    "pressure": 3,
    "inAudioKbps": 1e5,
    "outAudioKbps": 1e5,
    "camMax": 20,
    # which limit holds the link's video tier (0..3, see call.js maybeReport) and how
    # many remote camera tiles are actually on this viewer's screen
    "tierV": 4,
    "adaptV": 4,
    "peerDownV": 4,
    "peerP": 3,
    "dispV": 4,
    "tiles": 50,
    # this viewer's own quality settings, send and receive (tier 0..4, 2026-11-23)
    "capUpV": 4,
    "capDownV": 4,
    # pure call (spec 2026-10-10): the camera's capture height (720 / 1080)
    "capH": 10000,
    # the party room: share of the call's time the movie was lowered for a voice (call.js)
    "duckPct": 100,
    # the relay probe (relayprobe.py, on while /admin has it on): voice-paced packets through
    # this server and back over a WebSocket, since the last row. relayN = how many came back,
    # P50/P95/P99/Max = their round trip (ms), GapMs = the longest wait between two arrivals
    # (they are sent 20 ms apart), Late = how many took 150 ms longer than the median (a voice
    # would have skipped them), Lost = sent but never back, Reopens = sockets reopened.
    "relayN": 1e5,
    "relayP50": 60000,
    "relayP95": 60000,
    "relayP99": 60000,
    "relayMax": 60000,
    "relayGapMs": 600000,
    "relayLate": 1e5,
    "relayLost": 1e5,
    "relayReopens": 1000,
}
# signed, |value| <= cap: lip sync (2026-10-12), how far the peer's voice plays ahead (+) or
# behind (-) their picture here, latest sample with a moving picture
_STATS_SIGNED = {"avSkewMs": 60000}
_STATS_ENUM = {
    "cand": {"host", "srflx", "prflx", "relay"},
    "candRemote": {"host", "srflx", "prflx", "relay"},
    "chat": {"sidebar", "float", "off"},
    "video": {"sidebar", "float", "pure"},
    "voiceIso": {"off", "on", "failed"},
    "view": {"speaker", "everyone"},
    "prio": {"movie", "cams"},
    # the camera's codec as sent (call.js preferCodec, 2026-10-31)
    "codec": {"vp8", "vp9", "av1", "h264", "h265"},
}
_STATS_BOOL = ("self", "cam", "mic", "ns", "ec", "agc", "pure", "free")
_EVENT_KINDS = {
    "join-ok",
    "join-fallback",
    "join-fail",
    "cam-fail",
    "error",
    "voiceiso-fail",
    "voiceiso-on",
    "device-switch",
    "device-lost",
    "leave",
    "rejoin",
    "tile-heal",
    "photo",
    "pure",
    "av-heal",
    "sound-fallback",
    "pure-link",
    "caps",
    # the call's video tab opened / closed, and where the pictures were just after (2026-12-10)
    "pop",
    # someone's picture stood still for 3 s or more, said once it moved again (2026-12-16)
    "still",
}
# these also get a line in the server's own log, beside the rest of the night
_EVENT_LOGGED = {"pure-link", "caps", "pop", "still"}
_EVENT_STR = {"method": 12, "err": 64, "detail": 200}


type Row = dict[str, Any]  # a telemetry.jsonl row: which keys it has depends on its type


class SessionPerson(TypedDict):
    joins: int
    reconnects: int
    drops: int
    leaves: int
    cam: bool


class Session(TypedDict):
    """One call, first join to last leave. end None: still running. cut: a restart ended it."""

    group: str
    start: float
    end: float | None
    last: float
    peak: int
    people: dict[str, SessionPerson]
    joins: int
    reconnects: int
    drops: int
    afterRestart: bool
    cut: bool


class SessionView(TypedDict):
    group: str
    start: float
    end: float | None
    durationS: int
    peak: int
    people: dict[str, SessionPerson]
    joins: int
    reconnects: int
    drops: int
    afterRestart: bool
    cut: bool


class LiveView(SessionView):
    roster: list[RosterEntry]
    pairs: list[Row]


class CallsView(TypedDict):
    """/admin/calls.json."""

    now: float
    live: list[LiveView]
    recent: list[SessionView]
    events: list[Row]
    layoutUsage: dict[str, int]
    writeFailing: bool


def _s(v: object, cap: int) -> str:
    return _CTRL.sub("", str(v))[:cap]


def sanitize_stats(data: object) -> Row | None:
    """Client call-stats payload -> clean dict, or None. `peer` is the other person's
    user name (whom this connection is with)."""
    if not isinstance(data, dict):
        return None
    peer = _s(data.get("peer") or "", 64)
    if not peer:
        return None
    out: dict = {"peer": peer}
    for k, cap in list(_STATS_NUM.items()) + list(_STATS_SIGNED.items()):
        v = data.get(k)
        if v is None or isinstance(v, bool):
            continue
        try:
            n = float(v)
        except (TypeError, ValueError, OverflowError):  # Overflow: a 400-digit JSON integer
            continue
        if n != n or n < (-cap if k in _STATS_SIGNED else 0) or n > cap:
            continue
        out[k] = int(n) if n == int(n) else round(n, 2)
    for k, allowed in _STATS_ENUM.items():
        v = data.get(k)
        if isinstance(v, str) and v in allowed:
            out[k] = v
    for k in _STATS_BOOL:
        if k in data:
            out[k] = bool(data[k])
    return out


def sanitize_event(data: object) -> Row | None:
    if not isinstance(data, dict) or data.get("ev") not in _EVENT_KINDS:
        return None
    out: dict = {"ev": data["ev"]}
    for k, cap in _EVENT_STR.items():
        v = data.get(k)
        if v is not None:
            out[k] = _s(v, cap)
    return out


class CallLog:
    def __init__(
        self, path: str | None = None, now: Callable[[], float] = time.time, started: float | None = None
    ) -> None:
        self.path = path
        self.now = now
        self.started = started if started is not None else now()
        self.live: dict[str, Session] = {}  # group -> open session
        self.done: deque[Session] = deque(maxlen=SESSION_KEEP)  # finished sessions, oldest first
        self.stats: deque[Row] = deque(maxlen=STATS_KEEP)
        self.latest: dict[tuple[str, str, str], Row] = {}  # (group, user, peer) -> latest stats row
        self.events: deque[Row] = deque(maxlen=EVENTS_KEEP)
        self._rate: dict[tuple[int, str], float] = {}  # (id(ws), peer) -> last stats ts
        self._evrate: dict[int, deque[float]] = {}  # id(ws) -> deque of event ts
        self.warned = False

    # ---- persistence ----
    def _append(self, rec: Row) -> None:
        if not self.path:
            return
        try:
            # the player's rows' own writer: one file, one rotation size (telemetry.TELEMETRY_MAX_BYTES)
            telemetry.append_telemetry(self.path, rec)
            self.warned = False
        except OSError:
            self.warned = True

    def load_tail(self) -> None:
        """Rebuild recent sessions/events from the end of telemetry.jsonl. A session with no
        end row was cut by a restart: closed at its last row and labelled."""
        if not self.path:
            return
        rows = []
        for p in (self.path + ".1", self.path):
            try:
                with open(p, "rb") as f:
                    f.seek(0, os.SEEK_END)
                    size = f.tell()
                    f.seek(max(0, size - TAIL_BYTES))
                    chunk = f.read().decode("utf-8", "replace")
            except OSError:
                continue
            lines = chunk.split("\n")
            if size > TAIL_BYTES:
                lines = lines[1:]  # first line is probably cut
            for ln in lines:
                if '"type":"call' not in ln:
                    continue
                try:
                    rec = json.loads(ln)
                except ValueError:
                    continue
                if isinstance(rec, dict) and rec.get("type") in ("call", "callevent"):
                    rows.append(rec)
        open_ = {}
        for rec in rows:
            if rec["type"] == "callevent":
                self.events.append(rec)
                continue
            g, ev, ts = rec.get("group"), rec.get("ev"), rec.get("t", 0)
            if ev == "start":
                if g in open_:
                    s = open_.pop(g)
                    s.update(end=s["last"], cut=True)
                    self.done.append(s)
                open_[g] = _new_session(g, ts)
            s = open_.get(g)
            if s is None:
                continue
            s["last"] = ts
            if ev in ("join", "reconnect", "leave", "drop", "media"):
                _apply(s, ev, rec)
            elif ev == "end":
                s["end"] = ts
                self.done.append(open_.pop(g))
        for s in open_.values():
            s.update(end=s["last"], cut=True)  # cut by a restart (or still running then)
            self.done.append(s)

    # ---- server-side membership (called by Hub) ----
    def _row(self, group: str, ev: str, **kw: object) -> Row:
        rec = dict({"type": "call", "ev": ev, "group": group, "t": round(self.now(), 1)}, **kw)
        self._append(rec)
        return rec

    def joined(self, group: str, user: str, cam: bool, mic: bool, count: int) -> None:
        """A new member (count = members now). count == 1 opens a session."""
        if group not in self.live or count == 1:
            if group in self.live:  # stale open session: close it first
                self._close(group)
            s = self.live[group] = _new_session(group, self.now())
            s["afterRestart"] = self.now() - self.started < RESTART_WINDOW_S
            self._row(group, "start")
        rec = self._row(group, "join", user=user, cam=bool(cam), mic=bool(mic))
        _apply(self.live[group], "join", rec)
        self.live[group]["peak"] = max(self.live[group]["peak"], count)

    def reconnected(self, group: str, user: str) -> None:
        if group in self.live:
            _apply(self.live[group], "reconnect", self._row(group, "reconnect", user=user))

    def media(self, group: str, user: str, cam: bool, mic: bool) -> None:
        if group in self.live:
            _apply(self.live[group], "media", self._row(group, "media", user=user, cam=bool(cam), mic=bool(mic)))

    def pure(self, group: str, user: str, on: bool, paused: bool = False, why: str = "switched") -> None:
        """Pure call went on or off for the whole call (the server's own state, as it changed).
        why: switched | resume (a rejoin after a server restart brought it back)."""
        log.info(
            "call pure %s group=%s user=%s why=%s%s",
            "on" if on else "off",
            group,
            user,
            why,
            " paused" if paused else "",
        )
        if group in self.live:
            self._row(group, "pure", user=user, on=bool(on), paused=bool(paused), why=why)

    def left(self, group: str, user: str, count: int, dropped: bool = False) -> None:
        """A member left (dropped = grace expired). count = members now; 0 ends the session."""
        if group not in self.live:
            return
        ev = "drop" if dropped else "leave"
        _apply(self.live[group], ev, self._row(group, ev, user=user))
        if count == 0:
            self._close(group)

    def _close(self, group: str) -> None:
        s = self.live.pop(group, None)
        if s is None:
            return
        s["end"] = round(self.now(), 1)
        self._row(group, "end")
        self.done.append(s)

    # ---- what clients report over their chat socket ----
    def client_stats(
        self, ws_key: int, group: str, user: str, data: object, chat_rtt: RttSummary | None = None
    ) -> Row | None:
        clean = sanitize_stats(data)
        if clean is None:
            return None
        now = self.now()
        rk = (ws_key, clean["peer"])
        if now - self._rate.get(rk, -1e9) < STATS_MIN_S:
            return None
        self._rate[rk] = now
        if len(self._rate) > 2000:  # forget sockets long gone
            self._rate = {k: v for k, v in self._rate.items() if now - v < 600}
        row: dict = dict(clean, type="callstats", group=group, user=user, t=round(now, 1))
        if chat_rtt:
            row["chatRttMs"] = chat_rtt.get("rttMs")
            if chat_rtt.get("jitterMs") is not None:
                row["chatJitterMs"] = chat_rtt["jitterMs"]
        self.stats.append(row)
        self.latest[(group, user, clean["peer"])] = row
        self._append(row)
        return row

    def client_event(self, ws_key: int, group: str, user: str, data: object) -> Row | None:
        clean = sanitize_event(data)
        if clean is None:
            return None
        now = self.now()
        q = self._evrate.setdefault(ws_key, deque())
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= EVENTS_PER_MIN:
            return None
        q.append(now)
        if len(self._evrate) > 2000:
            self._evrate = {k: v for k, v in self._evrate.items() if v}
        row: dict = dict(clean, type="callevent", group=group, user=user, t=round(now, 1))
        if clean["ev"] in _EVENT_LOGGED:
            log.info("call %s group=%s user=%s %s", clean["ev"], group, user, clean.get("detail", ""))
        self.events.append(row)
        self._append(row)
        return row

    def forget_socket(self, ws_key: int) -> None:
        self._evrate.pop(ws_key, None)
        for k in [k for k in self._rate if k[0] == ws_key]:
            self._rate.pop(k, None)

    # ---- the page ----
    def view(self, rosters: dict[str, list[RosterEntry]] | None = None) -> CallsView:
        """JSON for /admin/calls.json. rosters: {group: [members]} from the Hub (live state)."""
        now = self.now()
        live: list[LiveView] = []
        for g, s in self.live.items():
            pairs = [r for (gg, _, _), r in self.latest.items() if gg == g and now - r["t"] < STATS_FRESH_S]
            pairs.sort(key=lambda r: (r["user"], r["peer"]))
            live.append(LiveView(**_session_out(s, now), roster=(rosters or {}).get(g, []), pairs=pairs))
        done = [_session_out(s, now) for s in reversed(self.done)]
        # layouts people used: each user's most recent report, counted
        layouts = {}
        for r in self.stats:
            layouts[r["user"]] = {k: r.get(k) for k in ("chat", "video") if k in r}
        usage = {}
        for lay in layouts.values():
            key = "chat %s · video %s" % (lay.get("chat", "?"), lay.get("video", "?"))
            usage[key] = usage.get(key, 0) + 1
        return {
            "now": round(now, 1),
            "live": live,
            "recent": done,
            "events": list(reversed(self.events))[:50],
            "layoutUsage": usage,
            "writeFailing": self.warned,
        }


def _new_session(group: str, ts: float) -> Session:
    return {
        "group": group,
        "start": round(ts, 1),
        "end": None,
        "last": round(ts, 1),
        "peak": 0,
        "people": {},
        "joins": 0,
        "reconnects": 0,
        "drops": 0,
        "afterRestart": False,
        "cut": False,
    }


def _apply(s: Session, ev: str, rec: Row) -> None:
    u = rec.get("user") or "?"
    p = s["people"].setdefault(u, {"joins": 0, "reconnects": 0, "drops": 0, "leaves": 0, "cam": False})
    if ev == "join":
        p["joins"] += 1
        s["joins"] += 1
        p["cam"] = p["cam"] or bool(rec.get("cam"))
        s["peak"] = max(s["peak"], sum(1 for q in s["people"].values() if q["joins"] > q["leaves"] + q["drops"]))
    elif ev == "reconnect":
        p["reconnects"] += 1
        s["reconnects"] += 1
    elif ev == "drop":
        p["drops"] += 1
        s["drops"] += 1
    elif ev == "leave":
        p["leaves"] += 1
    elif ev == "media":
        p["cam"] = p["cam"] or bool(rec.get("cam"))
    s["last"] = rec.get("t", s["last"])


def _session_out(s: Session, now: float) -> SessionView:
    end = s["end"]
    return {
        "group": s["group"],
        "start": s["start"],
        "end": end,
        "durationS": round((end if end is not None else now) - s["start"]),
        "peak": s["peak"],
        "people": s["people"],
        "joins": s["joins"],
        "reconnects": s["reconnects"],
        "drops": s["drops"],
        "afterRestart": s.get("afterRestart", False),
        "cut": s.get("cut", False),
    }
