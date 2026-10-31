"""Party room timeline (spec 2026-10-30-watchparty-party-room-design.md §5).

The server owns where the movie is for a room: one Timeline per `room:` id. Pure state -- no
sockets, no clock: every call is handed `now` (wall-clock ms, the same clock the `clock` frame
reports) and `players`, the keys of the room's player sockets at that moment, and says whether it
changed anything (the Hub then sends the new state to everyone).

Phases:
    idle      nothing loaded
    loading   an item loaded paused: waiting for every player to be ready, then `paused`
    starting  about to play from `pos`: waiting for every player to be ready, then `playing`
    playing   position = pos + (now - at) / 1000; `at` is set START_LEAD_MS ahead, so everyone
              starts on the same instant
    paused    at `pos`
    waiting   paused at `pos` because someone is buffering; when nobody is, back to `starting`

Waiting has no time cap (user, 2026-10-30): a start waits for every player, and a socket that
leaves stops counting, so a closed tab can't hold the room.
"""
import math, re

ROOM_PREFIX = "room:"
START_LEAD_MS = 250
QUEUE_MAX = 100
SHOWS_MAX = 30
POS_MAX = 1e6                 # seconds; no item is eleven days long
_ITEM_RE = re.compile(r"^[0-9a-f]{32}$")
PHASES = ("idle", "loading", "starting", "playing", "paused", "waiting")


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


def clean_shows(v):
    if not isinstance(v, list):
        return []
    out, seen = [], set()
    for x in v:
        if isinstance(x, dict) and clean_item(x.get("series")) and x["series"] not in seen:
            seen.add(x["series"])
            out.append({"series": x["series"], "next": clean_item(x.get("next")), "by": str(x.get("by") or "")[:64]})
    return out[:SHOWS_MAX]


class Timeline:
    def __init__(self):
        self.item = None
        self.pos = 0.0
        self.at = 0                # wall ms the position `pos` is true at, while playing
        self.phase = "idle"
        self.rev = 0               # bumped on every change; ready/wait/ended name the rev they saw
        self.pos_rev = 0           # rev of the last load or seek: a seek made before it is stale
        self.by, self.by_nick, self.why = "", "", ""
        self.audio = None
        self.sub = None
        self.queue = []
        self.shows = []            # [{series, next, by}]: what every browser downloads ahead (§12)
        self.ready = set()         # player keys ready for this rev (loading/starting)
        self.waiters = set()       # player keys buffering (waiting)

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

    def _gate(self, now, players):
        """loading/starting -> paused/playing once every player is ready (or none are left)."""
        if self.phase not in ("loading", "starting") or not set(players) <= self.ready:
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
            self.pos = pos
            self._set("starting" if moving else ("loading" if self.phase == "loading" else "paused"), who, "seek")
            self.pos_rev = self.rev
            self._gate(now, players)
            return True
        return False

    def shows_edit(self, op, series=None, next_ep=None, index=None, who="", shows=None):
        """tl-shows: the room's list of shows (spec 2026-10-30 §12). Every browser downloads the next
        episodes of each, from the show's `next` (the episode the room is up to: Next Up of whoever
        added it, then moved on as the room watches, or set by hand). No new rev: nobody's playback
        changes. add (an id already there: False), remove, move (to index), next (set the episode).
        set (the whole list at once: Edit room's Save; `shows` [{series, next}], each keeping its `by`
        when it was already listed). False for a bad or no-op edit."""
        if op == "set":
            if not isinstance(shows, list):
                return False
            old = {x["series"]: x["by"] for x in self.shows}
            new = clean_shows([dict(x, by=old.get(x.get("series"), who)) if isinstance(x, dict) else x for x in shows])
            for x in new:
                x["by"] = x["by"] or str(who or "")[:64]
            if new == self.shows:
                return False
            self.shows = new
            return True
        series = clean_item(series)
        if series is None:
            return False
        at = next((k for k, x in enumerate(self.shows) if x["series"] == series), None)
        if op == "add":
            if at is not None or len(self.shows) >= SHOWS_MAX:
                return False
            self.shows.append({"series": series, "next": clean_item(next_ep), "by": str(who or "")[:64]})
            return True
        if at is None:
            return False
        if op == "remove":
            del self.shows[at]
            return True
        if op == "move":
            if not isinstance(index, int) or isinstance(index, bool):
                return False
            to = max(0, min(index, len(self.shows) - 1))
            if to == at:
                return False
            self.shows.insert(to, self.shows.pop(at))
            return True
        if op == "next":
            n = clean_item(next_ep)
            if n is None or self.shows[at]["next"] == n:
                return False
            self.shows[at]["next"] = n
            return True
        return False

    def mark_ready(self, now, players, key, rev):
        """tl-ready: this player can play from `pos` (for this rev only)."""
        if rev != self.rev or self.phase not in ("loading", "starting"):
            return False
        self.ready.add(key)
        return self._gate(now, players)

    def wait(self, now, players, key, who, rev, on):
        """tl-wait: a player stalled (on) or recovered (off)."""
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
        the end. Also while waiting: a player stuck at the very end of a stream can look like
        buffering to the others."""
        if rev != self.rev or self.phase not in ("playing", "waiting"):
            return False
        if self.queue:
            if not self.load(now, players, who, self.queue[0], 0, self.audio, self.sub, self.queue[1:], True):
                return False
            self.why = "next"
            return True
        self.pos = self.position(now)
        self._set("paused", who, "ended")
        return True

    def leave(self, now, players, key):
        """A player socket left: it stops counting for ready and waiting."""
        changed = key in self.waiters
        self.ready.discard(key)
        self.waiters.discard(key)
        if changed and self._resume_if_clear(now, players):
            return True
        return self._gate(now, players)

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
                "shows": [dict(x) for x in self.shows]}

    def to_json(self, now=None):
        """What's saved (history.json). Playing is saved as starting at the position it had reached
        (`now`): after a restart everyone lines up again there, instead of the room having moved on
        by the downtime (review R3)."""
        if self.item is None and not self.shows:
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
        t.shows = clean_shows(d.get("shows"))            # the room's shows, even before anything played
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
        return t
