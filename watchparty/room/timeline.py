"""Party room timeline: the server owns where the movie is for a room, one Timeline per `room:` id.

Phases:
    idle      nothing loaded
    loading   an item loaded paused: waiting for every player to be ready, then `paused`
    starting  about to play from `pos`: waiting for every player to be ready, then `playing`
    playing   position = pos + (now - at) / 1000; `at` is set START_LEAD_MS ahead, so everyone starts together
    paused    at `pos`
    waiting   paused at `pos` because someone is buffering or dropped; when nobody is, back to `starting`
"""

from __future__ import annotations

import math
import re
from collections.abc import Collection, Mapping
from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict, TypeGuard

if TYPE_CHECKING:
    from watchparty.wire import Play

ROOM_PREFIX = "room:"
ROOM_ID_PATTERN = "[a-z0-9]{6,32}"
ROOM_ID_RE = re.compile(ROOM_ID_PATTERN)
START_LEAD_MS = 250
QUEUE_MAX = 100
POS_MAX = 1e6
_ITEM_RE = re.compile(r"^[0-9a-f]{32}$")
PHASES = ("idle", "loading", "starting", "playing", "paused", "waiting")
DROP_KEY = "drop:"
NEXT_SLACK_S = 1.0
DROP_GRACE_S = 30.0
RECON_SLACK_S = 3.0
PLAY_AGE_MAX_MS = 10000
AGAIN_S = 120.0


type Phase = Literal["idle", "loading", "starting", "playing", "paused", "waiting"]
type Who = tuple[str, str]
type Players = Mapping[int, str] | Collection[int]


class Drop(TypedDict):
    lo: float
    item: str | None
    pos_rev: int
    nick: str
    until: int | None


class TimelineWire(TypedDict):
    item: str | None
    pos: float
    at: int
    phase: Phase
    rev: int
    posRev: int
    by: str
    byNick: str
    why: str
    audio: int | None
    sub: int | None
    queue: list[str]
    nextAt: float | None
    stay: str
    again: NotRequired[bool]


def is_room(group: object) -> TypeGuard[str]:
    return (
        isinstance(group, str)
        and group.startswith(ROOM_PREFIX)
        and bool(ROOM_ID_RE.fullmatch(group[len(ROOM_PREFIX) :]))
    )


def clean_pos(v: object) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    try:
        v = float(v)
    except OverflowError:
        return None
    if not math.isfinite(v) or v < 0 or v > POS_MAX:
        return None
    return round(v, 3)


def clean_track(v: object) -> tuple[bool, int | None]:
    if v is None:
        return True, None
    if isinstance(v, bool) or not isinstance(v, int) or not (-1 <= v <= 999):
        return False, None
    return True, v


def clean_item(v: object) -> str | None:
    return v if isinstance(v, str) and _ITEM_RE.match(v) else None


def clean_queue(v: object) -> list[str]:
    if not isinstance(v, list):
        return []
    return [i for i in v if clean_item(i)][:QUEUE_MAX]


class Timeline:
    def __init__(self) -> None:
        self.item: str | None = None
        self.pos = 0.0
        self.at = 0
        self.phase: Phase = "idle"
        self.rev = 0
        self.pos_rev = 0
        self.by, self.by_nick, self.why = "", "", ""
        self.audio: int | None = None
        self.sub: int | None = None
        self.queue: list[str] = []
        self.ready: set[int] = set()
        self.waiters: set[int | str] = set()
        self.good: set[int] = set()
        self.next_at: float | None = None
        self.stay = ""
        self.again = False
        self.drops: dict[str, Drop] = {}
        self.note = ""

    def position(self, now: int) -> float:
        if self.phase == "playing":
            return min(POS_MAX, round(self.pos + max(0, now - self.at) / 1000.0, 3))
        return self.pos

    def _set(self, phase: Phase, who: Who, why: str) -> None:
        self.phase = phase
        self.rev += 1
        self.by, self.by_nick = who
        self.why = why
        self.ready = set()
        if phase != "waiting":
            self.waiters = set()

    def _reposition(self, phase: Phase, who: Who, why: str) -> None:
        self._set(phase, who, why)
        self.pos_rev = self.rev

    def _wait_for_dropped(self, now: int, who: Who) -> None:
        self.pos = self.position(now)
        self._set("waiting", who, "dropped")
        self.waiters.add(DROP_KEY + who[0])

    def take_note(self) -> str:
        note, self.note = self.note, ""
        return note

    @staticmethod
    def _users(players: Players) -> Mapping[int, str]:
        return players if isinstance(players, Mapping) else {k: str(k) for k in players}

    def unready(self, players: Players) -> list[str]:
        if self.phase not in ("loading", "starting"):
            return []
        users = self._users(players)
        ready = {users[k] for k in self.ready if k in users}
        return sorted({u for u in users.values() if u not in ready})

    def _counts(self, key: int, players: Players) -> bool:
        if key in self.good:
            return True
        users = self._users(players)
        u = users.get(key, str(key))
        return not any(k != key and v == u and k in self.good for k, v in users.items())

    def _gate(self, now: int, players: Players) -> bool:
        if self.phase not in ("loading", "starting") or self.unready(players):
            return False
        if self.phase == "starting":
            self.phase, self.at = "playing", now + START_LEAD_MS
        else:
            self.phase = "paused"
        self.rev += 1
        self.ready = set()
        return True

    def load(
        self,
        now: int,
        players: Players,
        who: Who,
        item: object,
        pos: object = 0,
        audio: object = None,
        sub: object = None,
        queue: object = None,
        play: bool = True,
    ) -> bool:
        item, pos = clean_item(item), clean_pos(pos if pos is not None else 0)
        ok_a, audio = clean_track(audio)
        ok_s, sub = clean_track(sub)
        if item is None or pos is None or not (ok_a and ok_s):
            return False
        self.item, self.pos, self.audio, self.sub = item, pos, audio, sub
        self.queue = [i for i in (self.queue if queue is None else clean_queue(queue)) if i != item]
        self.next_at, self.stay, self.again = None, "", False
        self.good = set()
        self._reposition("starting" if play else "loading", who, "load")
        self._gate(now, players)
        return True

    def command(self, now: int, players: Players, who: Who, op: object, pos: object = None, rev: object = None) -> bool:
        if self.item is None:
            return False
        if op == "pause":
            if self.phase not in ("playing", "starting", "waiting"):
                return False
            self.pos = self.position(now)
            self._set("paused", who, "pause")
            return True
        if op == "play":
            if self.phase not in ("paused", "loading", "waiting"):
                return False
            self._set("starting", who, "play")
            self._gate(now, players)
            return True
        if op == "seek":
            pos = clean_pos(pos)
            if pos is None or (isinstance(rev, int) and not isinstance(rev, bool) and rev < self.pos_rev):
                return False
            moving = self.phase in ("playing", "starting", "waiting")
            if pos < self.position(now) - 1:
                self.stay = ""
            self.again = self.why == "ended" and pos < AGAIN_S and bool(self.queue)
            self.pos, self.next_at = pos, None
            if self._drop_held():
                self._reposition("waiting", (self.by, self.by_nick), "dropped")
                return True
            self._reposition(
                "starting" if moving else ("loading" if self.phase == "loading" else "paused"), who, "seek"
            )
            self._gate(now, players)
            return True
        return False

    def mark_ready(self, now: int, players: Players, key: int, rev: object) -> bool:
        if rev != self.rev or self.phase not in ("loading", "starting"):
            return False
        self.ready.add(key)
        self.good.add(key)
        return self._gate(now, players)

    def wait(self, now: int, players: Players, key: int, who: Who, rev: object, on: bool) -> bool:
        if on and not self._counts(key, players):
            return False
        if on:
            if self.phase == "playing" and rev == self.rev:
                self.pos = self.position(now)
                self._set("waiting", who, "buffering")
                self.waiters = {key}
                return True
            if self.phase == "waiting" and key not in self.waiters:
                self.waiters.add(key)
            return False
        if key not in self.waiters:
            return False
        self.waiters.discard(key)
        return self._resume_if_clear(now, players)

    def ended(self, now: int, players: Players, who: Who, rev: object) -> bool:
        if rev != self.rev or self.phase not in ("playing", "waiting"):
            return False
        if self.queue and not self.stay:
            return self._advance(now, players, who)
        self.pos = self.position(now)
        self.next_at, self.stay = None, ""
        self._set("paused", who, "ended")
        return True

    def _advance(self, now: int, players: Players, who: Who) -> bool:
        if not self.load(now, players, who, self.queue[0], 0, self.audio, self.sub, self.queue[1:], True):
            return False
        self.why = "next"
        return True

    def up_next(
        self, now: int, players: Players, who: Who, op: object, item: object, rev: object, pos: object = None
    ) -> bool:
        if self.item is None or item != self.item or isinstance(rev, bool) or not isinstance(rev, int):
            return False
        if rev < self.pos_rev or not self.queue:
            return False
        if op == "arm":
            pos = clean_pos(pos)
            if pos is None or self.phase != "playing" or self.next_at is not None or self.stay:
                return False
            self.next_at = pos
            return True
        if op == "stay":
            if self.stay:
                return False
            self.next_at, self.stay = None, who[1] or who[0]
            return True
        if op == "auto":
            if self.next_at is None or self.phase not in ("playing", "waiting") or self._drop_held():
                return False
            if self.position(now) < self.next_at - NEXT_SLACK_S:
                return False
            return self._advance(now, players, who)
        if op == "go":
            return self._advance(now, players, who)
        return False

    def _drop_held(self) -> bool:
        return any(isinstance(k, str) and k.startswith(DROP_KEY) for k in self.waiters)

    def dropped_users(self) -> list[str]:
        held = {k[len(DROP_KEY) :] for k in self.waiters if isinstance(k, str) and k.startswith(DROP_KEY)}
        return sorted(held | {u for u, d in self.drops.items() if d["until"] is not None})

    def away(self) -> list[Who]:
        return [(u, d["nick"]) for u, d in self.drops.items() if d["until"] is not None]

    def in_grace(self, user: str) -> bool:
        d = self.drops.get(user)
        return d is not None and d["until"] is not None

    def leave(
        self,
        now: int,
        players: Players,
        key: int,
        dropped: Who | None = None,
        grace: bool = False,
        heard_at: int | None = None,
    ) -> bool:
        changed = key in self.waiters
        self.ready.discard(key)
        self.waiters.discard(key)
        self.good.discard(key)
        if not players:
            moved = self._again_off(now)
            return self._hold(now) or moved
        if dropped is not None and self.phase in ("playing", "starting", "waiting"):
            lo = self.position(min(now, heard_at) if isinstance(heard_at, (int, float)) else now)
            soft = grace and self.phase == "playing"
            self.drops[dropped[0]] = {
                "lo": lo,
                "item": self.item,
                "pos_rev": self.pos_rev,
                "nick": dropped[1],
                "until": now + int(DROP_GRACE_S * 1000) if soft else None,
            }
            if soft:
                return False
            self._wait_for_dropped(now, dropped)
            return True
        if changed and self._resume_if_clear(now, players):
            return True
        return self._gate(now, players)

    def grace_over(self, now: int, players: Players, user: str) -> bool:
        d = self.drops.get(user)
        self.note = ""
        if d is None or d["until"] is None or now < d["until"] - 50:
            return False
        d["until"] = None
        if self.phase not in ("playing", "starting", "waiting") or not players:
            del self.drops[user]
            self.note = "grace over: room %s, nothing to hold" % self.phase
            return False
        self._wait_for_dropped(now, (user, d["nick"]))
        self.note = "grace over: held at %.1f" % self.pos
        return True

    def _recon(self, now: int, d: Drop | None, play: Play | None) -> float | None:
        if not play or d is None or play["item"] != self.item or d["item"] != self.item or d["pos_rev"] != self.pos_rev:
            return None
        room = self.position(now)
        age = now - play["at"]
        theirs = play["pos"] + (age / 1000.0 if play["playing"] and 0 <= age <= PLAY_AGE_MAX_MS else 0)
        if play["playing"] and theirs >= room - RECON_SLACK_S:
            return None
        return round(max(d["lo"], min(theirs, room)), 3)

    def back(self, now: int, players: Players, user: str, play: Play | None = None) -> bool:
        key, d = DROP_KEY + user, self.drops.pop(user, None)
        held = key in self.waiters
        self.note = ""
        if not held:
            if d is None or d["until"] is None:
                return False
            if self.phase != "playing":
                self.note = "back in grace: room %s" % self.phase
                return False
            to = self._recon(now, d, play)
            if to is None:
                self.note = "back in grace: kept" + ("" if play else " (no play)")
                return False
            self.note = "back in grace: behind, lined up at %.1f (room %.1f)" % (to, self.position(now))
            self.pos = to
            self._reposition("starting", (user, d["nick"]), "recon")
            self._gate(now, players)
            return True
        self.waiters.discard(key)
        to = self._recon(now, d, play)
        if to is not None and to < self.pos:
            self.note = "back: behind, lined up at %.1f (held %.1f)" % (to, self.pos)
            self.pos = to
            self._reposition(self.phase, (self.by, self.by_nick), self.why)
        else:
            self.note = "back: held at %.1f" % self.pos
        if self._resume_if_clear(now, players):
            return True
        rest = sorted(k[len(DROP_KEY) :] for k in self.waiters if isinstance(k, str))
        self._set("waiting", (rest[0] if rest else "", ""), "dropped" if rest else "buffering")
        return True

    def _again_off(self, now: int) -> bool:
        if not (self.again and self.queue and self.item) or self.position(now) >= AGAIN_S:
            self.again = False
            return False
        was = self.item
        if not self.load(
            now, {}, (self.by, self.by_nick), self.queue[0], 0, self.audio, self.sub, self.queue[1:], False
        ):
            return False
        self.why = "next"
        self.note = "restarted after the end, nobody left: moved on from %s" % was[:8]
        return True

    def _hold(self, now: int) -> bool:
        self.drops = {}
        if self.phase not in ("playing", "waiting"):
            return False
        self.pos = self.position(now)
        self._set("starting", (self.by, self.by_nick), "resume")
        return True

    def _resume_if_clear(self, now: int, players: Players) -> bool:
        if self.phase != "waiting" or self.waiters:
            return False
        self._set("starting", (self.by, self.by_nick), "resume")
        self._gate(now, players)
        return True

    def wire(self) -> TimelineWire:
        return {
            "item": self.item,
            "pos": self.pos,
            "at": self.at,
            "phase": self.phase,
            "rev": self.rev,
            "posRev": self.pos_rev,
            "by": self.by,
            "byNick": self.by_nick,
            "why": self.why,
            "audio": self.audio,
            "sub": self.sub,
            "queue": list(self.queue),
            "nextAt": self.next_at,
            "stay": self.stay,
        }

    def to_json(self, now: int | None = None) -> TimelineWire | None:
        if self.item is None:
            return None
        d = self.wire()
        if self.phase == "playing" and now is not None:
            d["pos"], d["phase"] = self.position(now), "starting"
        if self.again:
            d["again"] = True
        return d

    @classmethod
    def from_json(cls, d: object) -> Timeline:
        t = cls()
        if not isinstance(d, dict):
            return t
        if d.get("item") is None and d.get("phase") == "idle":
            return t
        if clean_item(d.get("item")) is None or d.get("phase") not in PHASES:
            return t
        pos = clean_pos(d.get("pos"))
        ok_a, audio = clean_track(d.get("audio"))
        ok_s, sub = clean_track(d.get("sub"))
        rev, at = d.get("rev"), d.get("at")
        if (
            pos is None
            or not (ok_a and ok_s)
            or not isinstance(rev, int)
            or isinstance(rev, bool)
            or not isinstance(at, int)
            or isinstance(at, bool)
        ):
            return t
        t.item, t.pos, t.at, t.audio, t.sub = d["item"], pos, at, audio, sub
        t.phase = "starting" if d["phase"] in ("waiting", "playing") else d["phase"]
        t.rev = rev
        pr = d.get("posRev")
        t.pos_rev = pr if isinstance(pr, int) and not isinstance(pr, bool) else rev
        t.by, t.by_nick, t.why = (str(d.get(k) or "")[:64] for k in ("by", "byNick", "why"))
        t.queue = clean_queue(d.get("queue"))
        t.next_at = clean_pos(d.get("nextAt"))
        t.stay = str(d.get("stay") or "")[:64]
        t.again = d.get("again") is True
        return t
