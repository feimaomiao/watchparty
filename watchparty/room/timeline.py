"""Party room timeline (spec 2026-10-30-watchparty-party-room-design.md §5).

The server owns where the movie is for a room: one Timeline per `room:` id. Pure state -- no
sockets, no clock: every call is handed `now` (wall-clock ms, the same clock the `clock` frame
reports) and `players`, the room's player sockets at that moment ({socket key: user name}; a plain
set of keys means one user per key), and says whether it changed anything (the Hub then sends the
new state to everyone).

Phases:
    idle      nothing loaded
    loading   an item loaded paused: waiting for every player to be ready, then `paused`
    starting  about to play from `pos`: waiting for every player to be ready, then `playing`
    playing   position = pos + (now - at) / 1000; `at` is set START_LEAD_MS ahead, so everyone
              starts on the same instant
    paused    at `pos`
    waiting   paused at `pos` because someone is buffering or dropped; when nobody is, back to `starting`

Waiting has no time cap (2026-10-30): a start waits for every viewer, and a socket that
leaves stops counting. A viewer counts once however many tabs they have in the room (2026-11-09: a
second tab in the background never loaded its video and held a start for good): they are ready
when any of their tabs is, and a stall holds the room only from a tab that got ready in this item,
or from a viewer with no such tab. The last player out stops the clock instead: the room holds its place as
`starting`, and whoever comes back lines up there.

A viewer whose connection went (a player socket closed, none of theirs left, others still here;
hub.py decides, and a room can turn it off) holds the room as `waiting`, why "dropped", until they
are back or someone presses play (spec 2026-11-06). A closed tab looks the same. A page that gave
up (tl-player off) is not a drop.

A socket that died without a goodbye while the room plays (2026-11-10: a viewer's room socket went
silent six times in four minutes while their downloaded copy, their call and every HTTP request
carried on) first gets DROP_GRACE_S (hub.py's call, `grace` to leave): the room plays on, and
grace_over holds it as above only if they aren't back by then. Their page's hello says where its player
is (`play`), and back() reconciles: on the room's clock (RECON_SLACK_S), nothing happens; behind,
everyone lines up again where they are (why "recon"), never before `lo`, the room's place when their
link last answered. A goodbye (a reload, a closed tab) holds at once, as before: a reloaded page has
no player yet and may still need a click (2026-11-09).

Up next (spec 2026-11-06): the page says when the credits start, and the room then moves on at an
item POSITION, `next_at`, so pause and stalls freeze it, unless someone cancels (`stay`, their name:
stop after this one). The first arm sets it, so both screens count down to one number. A cancel is
for that one ending: a seek back before where the room was drops it, so the next time the item ends
the room moves on again.

Play again on a finished item with something queued (`again`, 2026-11-26: a play press on a finished
episode restarted it, everyone left seconds later, and the next night opened on it from the top): the
last player out before AGAIN_S moves the room on to the queue's next item instead, paused at 0.
"""

from __future__ import annotations

import math
import re
from collections.abc import Collection, Mapping
from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict, TypeGuard

if TYPE_CHECKING:
    from watchparty.wire import Play

ROOM_PREFIX = "room:"
ROOM_ID_RE = re.compile(r"^[a-z0-9]{6,32}$")  # what follows the prefix (rooms.py makes them)
START_LEAD_MS = 250
QUEUE_MAX = 100
POS_MAX = 1e6  # seconds; no item is eleven days long
_ITEM_RE = re.compile(r"^[0-9a-f]{32}$")
PHASES = ("idle", "loading", "starting", "playing", "paused", "waiting")
DROP_KEY = "drop:"  # + user name: a waiter who dropped (the other waiters are socket keys)
NEXT_SLACK_S = 1.0  # a client's `auto` may be this early: the two clocks agree only so far
DROP_GRACE_S = 30.0  # a drop with no goodbye lets the room play on this long (hub.py reads it here)
RECON_SLACK_S = 3.0  # a returner this close behind carries on (the page's own drift seek closes it)
PLAY_AGE_MAX_MS = 10000  # a hello's `play` this old (or from the future) isn't projected further
AGAIN_S = 120.0  # a finished item restarted and left before this: the room moves on anyway


type Phase = Literal["idle", "loading", "starting", "playing", "paused", "waiting"]
type Who = tuple[str, str]  # (user, the name shown)
type Players = Mapping[int, str] | Collection[int]  # the room's player sockets (see the module's text)


class Drop(TypedDict):
    """Who dropped, for back()'s reconcile. until: wall ms while the room still plays on for them, else None."""

    lo: float
    item: str | None
    pos_rev: int
    nick: str
    until: int | None


class TimelineWire(TypedDict):
    """A timeline as frames and history.json carry it."""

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
    again: NotRequired[bool]  # (history.json only)


def is_room(group: object) -> TypeGuard[str]:
    """A well-formed party room's group id: the only chat there is."""
    return (
        isinstance(group, str) and group.startswith(ROOM_PREFIX) and bool(ROOM_ID_RE.match(group[len(ROOM_PREFIX) :]))
    )


def clean_pos(v: object) -> float | None:
    """Seconds into the item, or None for anything that isn't a finite number in range."""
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
    """(ok, value): a Jellyfin stream index (-1 = off) or None (the item's default)."""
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
        self.at = 0  # wall ms the position `pos` is true at, while playing
        self.phase: Phase = "idle"
        self.rev = 0  # bumped on every change but next_at/stay; ready/wait/ended name the rev they
        # saw, get no reply when dropped, and arming mustn't invalidate them
        self.pos_rev = 0  # rev of the last load or seek: a seek made before it is stale
        self.by, self.by_nick, self.why = "", "", ""
        self.audio: int | None = None
        self.sub: int | None = None
        self.queue: list[str] = []
        self.ready: set[int] = set()  # player keys ready for this rev (loading/starting)
        self.waiters: set[int | str] = set()  # player keys buffering (waiting)
        self.good: set[int] = set()  # player keys that got ready since this item loaded (whose stalls count)
        self.next_at: float | None = None  # the item position the room moves on at (armed), else None
        self.stay = ""  # who cancelled moving on (display name): stop after this one
        self.again = False  # restarted from the top after it ended, with something queued
        self.drops: dict[str, Drop] = {}  # by user
        self.note = ""  # what the last back/grace_over did, for hub.py's log line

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

    @staticmethod
    def _users(players: Players) -> Mapping[int, str]:
        return players if isinstance(players, Mapping) else {k: str(k) for k in players}

    def unready(self, players: Players) -> list[str]:
        """The users a start (loading/starting) still waits for: none of their player tabs is ready."""
        if self.phase not in ("loading", "starting"):
            return []
        users = self._users(players)
        ready = {users[k] for k in self.ready if k in users}
        return sorted({u for u in users.values() if u not in ready})

    def _counts(self, key: int, players: Players) -> bool:
        """Whether this tab's stall holds the room.

        Not when its user has another tab that got ready in this item and it didn't (a background
        duplicate whose video never loaded).
        """
        if key in self.good:
            return True
        users = self._users(players)
        u = users.get(key, str(key))
        return not any(k != key and v == u and k in self.good for k, v in users.items())

    def _gate(self, now: int, players: Players) -> bool:
        """loading/starting -> paused/playing once every viewer is ready (or none are left)."""
        if self.phase not in ("loading", "starting") or self.unready(players):
            return False
        if self.phase == "starting":
            self.phase, self.at = "playing", now + START_LEAD_MS
        else:
            self.phase = "paused"
        self.rev += 1
        self.ready = set()
        return True

    # ---- what players send ----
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
        """tl-load: start an item (anyone in the room).

        False if the frame is bad. queue None keeps the room's Up next list (less the item now playing);
        a list replaces it.
        """
        item, pos = clean_item(item), clean_pos(pos if pos is not None else 0)
        ok_a, audio = clean_track(audio)
        ok_s, sub = clean_track(sub)
        if item is None or pos is None or not (ok_a and ok_s):
            return False
        self.item, self.pos, self.audio, self.sub = item, pos, audio, sub
        self.queue = [i for i in (self.queue if queue is None else clean_queue(queue)) if i != item]
        self.next_at, self.stay, self.again = None, "", False
        self.good = set()
        self._set("starting" if play else "loading", who, "load")
        self.pos_rev = self.rev
        self._gate(now, players)
        return True

    def command(self, now: int, players: Players, who: Who, op: object, pos: object = None, rev: object = None) -> bool:
        """tl-cmd: play / pause / seek.

        Play and pause are idempotent and always apply; a seek made before someone else's later
        load/seek (rev < pos_rev) is dropped.
        """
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
                self.stay = ""  # (a cancel was for that ending: back before it, it ends again)
            self.again = self.why == "ended" and pos < AGAIN_S and bool(self.queue)
            self.pos, self.next_at = pos, None
            if self._drop_held():  # the place moves; only play goes on without them
                self._set("waiting", (self.by, self.by_nick), "dropped")
                self.pos_rev = self.rev
                return True
            self._set("starting" if moving else ("loading" if self.phase == "loading" else "paused"), who, "seek")
            self.pos_rev = self.rev
            self._gate(now, players)
            return True
        return False

    def mark_ready(self, now: int, players: Players, key: int, rev: object) -> bool:
        """tl-ready: this player can play from `pos` (for this rev only)."""
        if rev != self.rev or self.phase not in ("loading", "starting"):
            return False
        self.ready.add(key)
        self.good.add(key)
        return self._gate(now, players)

    def wait(self, now: int, players: Players, key: int, who: Who, rev: object, on: bool) -> bool:
        """tl-wait: a player stalled (on) or recovered (off)."""
        if on and not self._counts(key, players):
            return False
        if on:
            if self.phase == "playing" and rev == self.rev:
                self.pos = self.position(now)
                self._set("waiting", who, "buffering")
                self.waiters = {key}
                return True
            if self.phase == "waiting" and key not in self.waiters:
                self.waiters.add(key)  # no new rev: nothing anyone shows changes
            return False
        if key not in self.waiters:
            return False
        self.waiters.discard(key)
        return self._resume_if_clear(now, players)

    def ended(self, now: int, players: Players, who: Who, rev: object) -> bool:
        """tl-ended: the first one for this rev moves on to the queue's next item, else stops at the end.

        It also stops when someone cancelled: the queue stays, for Play next. Also while waiting: a
        player stuck at the very end of a stream can look like buffering to the others.
        """
        if rev != self.rev or self.phase not in ("playing", "waiting"):
            return False
        if self.queue and not self.stay:
            return self._advance(now, players, who)
        self.pos = self.position(now)
        self.next_at, self.stay = None, ""
        self._set("paused", who, "ended")
        return True

    def _advance(self, now: int, players: Players, who: Who) -> bool:
        """The queue's next item, with the same tracks."""
        if not self.load(now, players, who, self.queue[0], 0, self.audio, self.sub, self.queue[1:], True):
            return False
        self.why = "next"
        return True

    def up_next(
        self, now: int, players: Players, who: Who, op: object, item: object, rev: object, pos: object = None
    ) -> bool:
        """tl-next: arm / stay / auto / go (spec 2026-11-06).

        Made for this item, since its last load or seek, with something queued, or dropped. arm and stay
        keep `rev`: see its comment.
        """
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
        """Who a drop holds the room for, or will once their grace is over (rooms.py lets them go)."""
        held = {k[len(DROP_KEY) :] for k in self.waiters if isinstance(k, str) and k.startswith(DROP_KEY)}
        return sorted(held | {u for u, d in self.drops.items() if d["until"] is not None})

    def away(self) -> list[Who]:
        """[(user, nick)] of the drops the room is playing on for (leave's grace)."""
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
        """A player socket left: it stops counting for ready and waiting.

        dropped: who, (user, nick), when that was a drop. It takes over a wait for buffering too: its
        waiter can outlast that one, and the page's way out (Keep watching) goes by `why`. grace: it
        died without a goodbye; while the room plays, it plays on for DROP_GRACE_S first (grace_over).
        heard_at: wall ms their link last answered, where a return never lines up before (default: now).
        """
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
                return False  # nothing anyone shows changes yet
            self.pos = self.position(now)
            self._set("waiting", dropped, "dropped")
            self.waiters.add(DROP_KEY + dropped[0])
            return True
        if changed and self._resume_if_clear(now, players):
            return True
        return self._gate(now, players)

    def grace_over(self, now: int, players: Players, user: str) -> bool:
        """The room played on for a drop (leave's grace) and they aren't back: it holds now.

        As for any drop, where it has reached. A timer that is stale (they came back, or dropped again
        since and have a later end) or a room that stopped by itself (paused, ended) changes nothing.
        """
        d = self.drops.get(user)
        self.note = ""
        if d is None or d["until"] is None or now < d["until"] - 50:
            return False
        d["until"] = None
        if self.phase not in ("playing", "starting", "waiting") or not players:
            del self.drops[user]
            self.note = "grace over: room %s, nothing to hold" % self.phase
            return False
        self.pos = self.position(now)
        self._set("waiting", (user, d["nick"]), "dropped")
        self.waiters.add(DROP_KEY + user)
        self.note = "grace over: held at %.1f" % self.pos
        return True

    def _recon(self, now: int, d: Drop | None, play: Play | None) -> float | None:
        """Where everyone lines up again for a returner, or None to go on as is.

        play: the page's own {item, pos, at, playing} (hub.py checked it); no word from it, or a room
        that has moved since (another item, a seek), and the room goes on: they follow it.
        """
        if not play or d is None or play["item"] != self.item or d["item"] != self.item or d["pos_rev"] != self.pos_rev:
            return None
        room = self.position(now)
        age = now - play["at"]
        theirs = play["pos"] + (age / 1000.0 if play["playing"] and 0 <= age <= PLAY_AGE_MAX_MS else 0)
        if play["playing"] and theirs >= room - RECON_SLACK_S:
            return None
        return round(max(d["lo"], min(theirs, room)), 3)

    def back(self, now: int, players: Players, user: str, play: Play | None = None) -> bool:
        """That user's player socket is back: their drop stops holding the room.

        Nobody else holding it, it starts again, and the gate waits for everyone, them included; else
        the room shows who still is (a nick isn't kept: the user name stands for it). play: where their
        page's player is (hello): a returner who fell behind lines everyone up again there (_recon).
        Back inside the grace, on the room's clock: nothing happened.
        """
        key, d = DROP_KEY + user, self.drops.pop(user, None)
        held = key in self.waiters
        self.note = ""
        if not held:
            if d is None or d["until"] is None:
                return False  # not dropped, or let go (Keep watching)
            if self.phase != "playing":
                self.note = "back in grace: room %s" % self.phase
                return False
            to = self._recon(now, d, play)
            if to is None:
                self.note = "back in grace: kept" + ("" if play else " (no play)")
                return False
            self.note = "back in grace: behind, lined up at %.1f (room %.1f)" % (to, self.position(now))
            self.pos = to
            self._set("starting", (user, d["nick"]), "recon")
            self.pos_rev = self.rev
            self._gate(now, players)
            return True
        self.waiters.discard(key)
        to = self._recon(now, d, play)
        if to is not None and to < self.pos:
            self.note = "back: behind, lined up at %.1f (held %.1f)" % (to, self.pos)
            self.pos = to
            self._set(self.phase, (self.by, self.by_nick), self.why)  # (a seek made before this is stale)
            self.pos_rev = self.rev
        else:
            self.note = "back: held at %.1f" % self.pos
        if self._resume_if_clear(now, players):
            return True
        rest = sorted(k[len(DROP_KEY) :] for k in self.waiters if isinstance(k, str))
        self._set("waiting", (rest[0] if rest else "", ""), "dropped" if rest else "buffering")
        return True

    def _again_off(self, now: int) -> bool:
        """The last player out of a finished item that was only just restarted (`again`).

        The room moves on to the queue's next item, paused at its start, as if Play next had been
        pressed.
        """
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
        """Nobody left to play it: the room stays where it had reached.

        As over a restart (to_json), not running on by the time everyone was away.
        """
        self.drops = {}  # whoever comes back lines up there: nobody's place to keep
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

    # ---- out ----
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
        """What's saved (history.json).

        Playing is saved as starting at the position it had reached (`now`): after a restart everyone
        lines up again there, instead of the room having moved on by the downtime (review R3).
        """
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
        """A saved timeline (history.json), or a fresh one for anything malformed.

        Who is ready or buffering doesn't survive a restart: a start waits for everyone again.
        """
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
