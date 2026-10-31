"""Per-user profiles (nickname + color, and party copies' Streaming only), persisted beside config.json.

The store is keyed on the user a chat socket is: its Jellyfin account, verified at join (or,
with WATCHPARTY_JELLYFIN_AUTH=off, the name the client asserts -- see README Security). A
profile is display state, never a permission.
"""
import json, os, re, time

LIMIT = 500                              # entries kept on disk; least-recently-seen evicted
NICK_MAX = 64
_HEX = re.compile(r"^#[0-9a-f]{6}$")
_EMPTY = {"nick": "", "color": ""}


def _clean(rec):
    """One raw record -> {[nick], [color], seen}, or None when unusable.

    `nick`/`color` are kept ONLY when the raw record actually contains that key --
    absence must survive cleaning, not get manufactured into "". `seen` is always
    present: a record can only exist because `_rec()` stamped it, or because it
    round-tripped through `save()`, which always writes it."""
    if not isinstance(rec, dict):
        return None
    seen = rec.get("seen", 0)
    if isinstance(seen, bool) or not isinstance(seen, (int, float)):
        return None
    out = {"seen": int(seen)}
    if "nick" in rec:
        nick = rec["nick"]
        if not isinstance(nick, str) or len(nick) > NICK_MAX:
            return None
        out["nick"] = nick
    if "color" in rec:
        color = rec["color"]
        if not isinstance(color, str) or (color and not _HEX.match(color)):
            return None
        out["color"] = color
    if "streamOnly" in rec:
        if not isinstance(rec["streamOnly"], bool):
            return None
        out["streamOnly"] = rec["streamOnly"]
    return out


class ProfileStore:
    """Load/mutate/save the profile map. `path=None` is a memory-only store (used by tests
    and by any Hub built without a config path)."""

    def __init__(self, path):
        self.path = path
        self.profiles = {}
        self.dropped = 0        # malformed entries discarded at load; the caller logs the count
        self.recovered = ""     # path of the quarantined file, when one was moved aside
        self.last_error = ""    # last save failure, so the server can log it once
        self._dirty = False

    # ---- load ----
    def load(self):
        if not self.path:
            return self
        try:
            with open(self.path, encoding="utf-8") as f:
                raw = json.load(f)
        except FileNotFoundError:
            return self
        except (ValueError, OSError):
            self._quarantine()
            return self
        profiles = raw.get("profiles") if isinstance(raw, dict) else None
        if not isinstance(profiles, dict):
            self._quarantine()
            return self
        for user, rec in profiles.items():
            if not isinstance(user, str) or not user or len(user) > NICK_MAX:
                self.dropped += 1
                continue
            clean = _clean(rec)
            if clean is None:
                self.dropped += 1
                continue
            self.profiles[user] = clean
        self._evict()
        return self

    def _quarantine(self):
        """Move an unreadable profiles.json aside and start empty. Deliberately unlike
        config.json, which is hand-edited and so is left untouched for the operator: this
        file is machine-owned, and never writing again would silently kill persistence."""
        bad = self.path + ".bad"
        try:
            os.replace(self.path, bad)
            self.recovered = bad
        except OSError as e:
            self.last_error = str(e)

    # ---- read ----
    def get(self, user):
        rec = self.profiles.get(user)
        if not rec:
            return dict(_EMPTY)
        return {"nick": rec.get("nick", ""), "color": rec.get("color", "")}

    def has(self, user, field):
        """True only when `user` has a record AND that record explicitly sets `field`.

        `get()` collapses "never set" and "set to empty" into the same `""` -- fine for
        display, but it can't drive the hello seed-adoption decision. A nickname reset to
        "" is a choice that must stick; a field a record has simply never touched (e.g. a
        record created only by `touch()`, or one that only ever had the *other* field set)
        is fair game for a one-time localStorage seed. `has()` is how the caller tells
        those apart without `get()` lying about which one happened."""
        rec = self.profiles.get(user)
        return rec is not None and field in rec

    def stream_only(self, user):
        """Party copies outside party rooms: True (nothing downloads), False, or None (never set)."""
        rec = self.profiles.get(user)
        return rec.get("streamOnly") if rec else None

    # ---- mutate ----
    def _rec(self, user):
        rec = self.profiles.get(user)
        if rec is None:
            self._evict(room_for=1)
            rec = self.profiles[user] = {"seen": int(time.time())}
        return rec

    def set_nick(self, user, nick, save=True):
        """save=False leaves the write to the caller's next save()/flush() (the server
        debounces them); setting the value a record already has writes nothing."""
        self._set(user, "nick", str(nick or "")[:NICK_MAX], save)

    def set_color(self, user, color, save=True):
        c = str(color or "")
        self._set(user, "color", c if _HEX.match(c) else "", save)

    def set_stream_only(self, user, on, save=True):
        self._set(user, "streamOnly", bool(on), save)

    def _set(self, user, field, value, save):
        rec = self._rec(user)
        if field in rec and rec[field] == value:
            return
        rec[field] = value
        self._dirty = True
        if save:
            self.save()

    def touch(self, user):
        """Mark this user seen. Marks dirty but does NOT write -- joins (and reconnect
        storms) must not turn into a disk write each. Persisted by the next save/flush."""
        self._rec(user)["seen"] = int(time.time())
        self._dirty = True

    def _evict(self, room_for=0):
        over = len(self.profiles) + room_for - LIMIT
        if over <= 0:
            return
        oldest = sorted(self.profiles.items(), key=lambda kv: kv[1]["seen"])[:over]
        for user, _ in oldest:
            self.profiles.pop(user, None)

    # ---- save ----
    def save(self):
        """Atomic write. Records rather than raises on failure: a small chat losing its
        nickname file is a log line, not a reason to drop the WebSocket."""
        if not self.path or not self._dirty:
            return False
        self._evict()
        tmp = self.path + ".tmp"
        try:
            d = os.path.dirname(os.path.abspath(self.path))
            os.makedirs(d, exist_ok=True)
            # backslashreplace: a lone surrogate (UTF-8 can't encode one) is written as its JSON
            # escape and loads back as the same string; it used to raise, on every later save
            with open(tmp, "w", encoding="utf-8", errors="backslashreplace") as f:
                json.dump({"version": 1, "profiles": self.profiles}, f, indent=2,
                          ensure_ascii=False)
            os.replace(tmp, self.path)
        except (OSError, ValueError) as e:
            self.last_error = str(e)
            try:
                os.unlink(tmp)
            except OSError:
                pass
            return False
        self._dirty = False
        self.last_error = ""
        return True

    def flush(self):
        return self.save()
