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

Waiting has no time cap (user, 2026-10-30): a start waits for every viewer, and a socket that
leaves stops counting. A viewer counts once however many tabs they have in the room (2026-11-09: a
second tab in the background never loaded its video and held a start for good): they are ready
when any of their tabs is, and a stall holds the room only from a tab that got ready in this item,
or from a viewer with no such tab. The last player out stops the clock instead: the room holds its place as
`starting`, and whoever comes back lines up there.

A viewer whose connection went (a player socket closed, none of theirs left, others still here;
hub.py decides, and a room can turn it off) holds the room as `waiting`, why "dropped", until they
are back or someone presses play (spec 2026-11-06). A closed tab looks the same. A page that gave
up (tl-player off) is not a drop.

Up next (spec 2026-11-06): the page says when the credits start, and the room then moves on at an
item POSITION, `next_at`, so pause and stalls freeze it, unless someone cancels (`stay`, their name:
stop after this one). The first arm sets it, so both screens count down to one number.
"""
import math, re

ROOM_PREFIX = "room:"
START_LEAD_MS = 250
QUEUE_MAX = 100
POS_MAX = 1e6                 # seconds; no item is eleven days long
_ITEM_RE = re.compile(r"^[0-9a-f]{32}$")
PHASES = ("idle", "loading", "starting", "playing", "paused", "waiting")
DROP_KEY = "drop:"            # + user name: a waiter who dropped (the other waiters are socket keys)
NEXT_SLACK_S = 1.0            # a client's `auto` may be this early: the two clocks agree only so far


def is_room(group):
    return isinstance(group, str) and group.startswith(ROOM_PREFIX)


def clean_pos(v):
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


def clean_track(v):
    """(ok, value): a Jellyfin stream index (-1 = off) or None (the item's default)."""
    if v is None:
        return True, None
    if isinstance(v, bool) or not isinstance(v, int) or not (-1 <= v <= 999):
        return False, None
    return True, v


def clean_item(v):
    return v if isinstance(v, str) and _ITEM_RE.match(v) else None


def clean_queue(v):
    if not isinstance(v, list):
        return []
    return [i for i in v if clean_item(i)][:QUEUE_MAX]


class Timeline:
    def __init__(self):
        self.item = None
        self.pos = 0.0
        self.at = 0                # wall ms the position `pos` is true at, while playing
        self.phase = "idle"
        self.rev = 0               # bumped on every change but next_at/stay; ready/wait/ended name the rev they
                                   # saw, get no reply when dropped, and arming mustn't invalidate them
        self.pos_rev = 0           # rev of the last load or seek: a seek made before it is stale
        self.by, self.by_nick, self.why = "", "", ""
        self.audio = None
        self.sub = None
        self.queue = []
        self.ready = set()         # player keys ready for this rev (loading/starting)
        self.waiters = set()       # player keys buffering (waiting)
        self.good = set()          # player keys that got ready since this item loaded (whose stalls count)
        self.next_at = None        # the item position the room moves on at (armed), else None
        self.stay = ""             # who cancelled moving on (display name): stop after this one

    def position(self, now):
        if self.phase == "playing":
            return min(POS_MAX, round(self.pos + max(0, now - self.at) / 1000.0, 3))
        return self.pos

    def _set(self, phase, who, why):
        self.phase = phase
        self.rev += 1
        self.by, self.by_nick = who
        self.why = why
        self.ready = set()
        if phase != "waiting":
            self.waiters = set()

    @staticmethod
    def _users(players):
        return players if isinstance(players, dict) else {k: k for k in players}

    def unready(self, players):
        """The users a start (loading/starting) still waits for: none of their player tabs is ready."""
        if self.phase not in ("loading", "starting"):
            return []
        users = self._users(players)
        ready = {users[k] for k in self.ready if k in users}
        return sorted({u for u in users.values() if u not in ready}, key=str)

    def _counts(self, key, players):
        """Does this tab's stall hold the room? Not when its user has another tab that got ready in this
        item and it didn't (a background duplicate whose video never loaded)."""
        if key in self.good:
            return True
        users = self._users(players)
        u = users.get(key, key)
        return not any(k != key and v == u and k in self.good for k, v in users.items())

    def _gate(self, now, players):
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
    def load(self, now, players, who, item, pos=0, audio=None, sub=None, queue=None, play=True):
        """tl-load: start an item (anyone in the room). False if the frame is bad. queue None keeps
        the room's Up next list (less the item now playing); a list replaces it."""
        item, pos = clean_item(item), clean_pos(pos if pos is not None else 0)
        ok_a, audio = clean_track(audio)
        ok_s, sub = clean_track(sub)
        if item is None or pos is None or not (ok_a and ok_s):
            return False
        self.item, self.pos, self.audio, self.sub = item, pos, audio, sub
        self.queue = [i for i in (self.queue if queue is None else clean_queue(queue)) if i != item]
        self.next_at, self.stay = None, ""
        self.good = set()
        self._set("starting" if play else "loading", who, "load")
        self.pos_rev = self.rev
        self._gate(now, players)
        return True

    def command(self, now, players, who, op, pos=None, rev=None):
        """tl-cmd: play / pause / seek. Play and pause are idempotent and always apply; a seek
        made before someone else's later load/seek (rev < pos_rev) is dropped."""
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
            self.pos, self.next_at = pos, None
            if self._drop_held():                  # the place moves; only play goes on without them
                self._set("waiting", (self.by, self.by_nick), "dropped")
                self.pos_rev = self.rev
                return True
            self._set("starting" if moving else ("loading" if self.phase == "loading" else "paused"), who, "seek")
            self.pos_rev = self.rev
            self._gate(now, players)
            return True
        return False

    def mark_ready(self, now, players, key, rev):
        """tl-ready: this player can play from `pos` (for this rev only)."""
        if rev != self.rev or self.phase not in ("loading", "starting"):
            return False
        self.ready.add(key)
        self.good.add(key)
        return self._gate(now, players)

    def wait(self, now, players, key, who, rev, on):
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
                self.waiters.add(key)          # no new rev: nothing anyone shows changes
            return False
        if key not in self.waiters:
            return False
        self.waiters.discard(key)
        return self._resume_if_clear(now, players)

    def ended(self, now, players, who, rev):
        """tl-ended: the first one for this rev moves on to the queue's next item, else stops at
        the end (someone cancelled: the queue stays, for Play next). Also while waiting: a player stuck
        at the very end of a stream can look like buffering to the others."""
        if rev != self.rev or self.phase not in ("playing", "waiting"):
            return False
        if self.queue and not self.stay:
            return self._advance(now, players, who)
        self.pos = self.position(now)
        self.next_at, self.stay = None, ""
        self._set("paused", who, "ended")
        return True

    def _advance(self, now, players, who):
        """The queue's next item, with the same tracks."""
        if not self.load(now, players, who, self.queue[0], 0, self.audio, self.sub, self.queue[1:], True):
            return False
        self.why = "next"
        return True

    def up_next(self, now, players, who, op, item, rev, pos=None):
        """tl-next: arm / stay / auto / go (spec 2026-11-06). Made for this item, since its last load or
        seek, with something queued, or dropped. arm and stay keep `rev`: see its comment."""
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

    def _drop_held(self):
        return any(isinstance(k, str) and k.startswith(DROP_KEY) for k in self.waiters)

    def dropped_users(self):
        return sorted(k[len(DROP_KEY):] for k in self.waiters if isinstance(k, str) and k.startswith(DROP_KEY))

    def leave(self, now, players, key, dropped=None):
        """A player socket left: it stops counting for ready and waiting. dropped: who, (user, nick),
        when that was a drop. It takes over a wait for buffering too: its waiter can outlast that one,
        and the page's way out (Keep watching) goes by `why`."""
        changed = key in self.waiters
        self.ready.discard(key)
        self.waiters.discard(key)
        self.good.discard(key)
        if not players:
            return self._hold(now)
        if dropped is not None and self.phase in ("playing", "starting", "waiting"):
            self.pos = self.position(now)
            self._set("waiting", dropped, "dropped")
            self.waiters.add(DROP_KEY + dropped[0])
            return True
        if changed and self._resume_if_clear(now, players):
            return True
        return self._gate(now, players)

    def back(self, now, players, user):
        """That user's player socket is back: their drop stops holding the room. Nobody else holding it,
        it starts again, and the gate waits for everyone, them included; else the room shows who still is
        (a nick isn't kept: the user name stands for it)."""
        key = DROP_KEY + user
        if key not in self.waiters:
            return False
        self.waiters.discard(key)
        if self._resume_if_clear(now, players):
            return True
        rest = sorted(k[len(DROP_KEY):] for k in self.waiters if isinstance(k, str))
        self._set("waiting", (rest[0] if rest else "", ""), "dropped" if rest else "buffering")
        return True

    def _hold(self, now):
        """Nobody left to play it: the room stays where it had reached, as over a restart (to_json),
        not running on by the time everyone was away."""
        if self.phase not in ("playing", "waiting"):
            return False
        self.pos = self.position(now)
        self._set("starting", (self.by, self.by_nick), "resume")
        return True

    def _resume_if_clear(self, now, players):
        if self.phase != "waiting" or self.waiters:
            return False
        self._set("starting", (self.by, self.by_nick), "resume")
        self._gate(now, players)
        return True

    # ---- out ----
    def wire(self):
        return {"item": self.item, "pos": self.pos, "at": self.at, "phase": self.phase,
                "paused": self.phase != "playing", "rev": self.rev, "posRev": self.pos_rev,
                "by": self.by, "byNick": self.by_nick, "why": self.why,
                "audio": self.audio, "sub": self.sub, "queue": list(self.queue),
                "nextAt": self.next_at, "stay": self.stay}

    def to_json(self, now=None):
        """What's saved (history.json). Playing is saved as starting at the position it had reached
        (`now`): after a restart everyone lines up again there, instead of the room having moved on
        by the downtime (review R3)."""
        if self.item is None:
            return None
        d = self.wire()
        if self.phase == "playing" and now is not None:
            d["pos"], d["phase"] = self.position(now), "starting"
        return d

    @classmethod
    def from_json(cls, d):
        """A saved timeline (history.json), or a fresh one for anything malformed. Who is ready or
        buffering doesn't survive a restart: a start waits for everyone again."""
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
        if pos is None or not (ok_a and ok_s) or not all(isinstance(x, int) and not isinstance(x, bool) for x in (rev, at)):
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
        return t
