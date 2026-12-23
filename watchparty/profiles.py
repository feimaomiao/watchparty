"""Per-user profiles (nickname, color, account picture), persisted beside config.json.

The store is keyed on the user a chat socket is: its Jellyfin account, verified at join (or,
with config jellyfinAuth off, the name the client asserts -- see README Security). A
profile is display state, never a permission.

The pictures are files of their own (filestore.py, the pictures/ folder beside profiles.json); a
profile holds its picture's id. The page crops and shrinks what the viewer picked to a small JPEG
(room-home.js), so that is all the server takes: it checks one, and never decodes it.
"""

from __future__ import annotations

import json
import os
import re
import time
from typing import Literal, NotRequired, TypedDict

from watchparty.filestore import FILE_ID_RE, FileStore
from watchparty.jsonfile import write_json

LIMIT = 500  # entries kept on disk; least-recently-seen evicted
NICK_MAX = 64
PICTURE_MAX = 256 * 1024  # bytes; the page's own are 256 px squares, 10-60 KB
PICTURE_SIDE_MAX = 1024  # px: a small file can still unpack into a huge picture in every viewer's tab
_HEX = re.compile(r"^#[0-9a-f]{6}$")


class Profile(TypedDict):
    nick: str
    color: str
    pic: str


class StoredProfile(TypedDict):
    """A profile as profiles.json has it: a key that was never set is absent."""

    seen: int
    nick: NotRequired[str]
    color: NotRequired[str]
    pic: NotRequired[str]


class ProfilesFile(TypedDict):
    """profiles.json."""

    profiles: dict[str, StoredProfile]


def jpeg_size(data: bytes) -> tuple[int, int] | None:
    """(width, height) of a JPEG, read from its frame header, or None when `data` isn't one."""
    if data[:3] != b"\xff\xd8\xff":
        return None
    i = 2
    while i + 9 <= len(data) and data[i] == 0xFF:
        marker = data[i + 1]
        if marker == 0xFF:  # (a fill byte)
            i += 1
            continue
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):  # SOFn: the frame header
            h, w = int.from_bytes(data[i + 5 : i + 7]), int.from_bytes(data[i + 7 : i + 9])
            return (w, h) if w and h else None
        if marker in (0xD9, 0xDA):  # the end, or picture data with no frame header before it
            return None
        i += 2 + int.from_bytes(data[i + 2 : i + 4])
    return None


def picture_ok(data: bytes) -> bool:
    """Whether this is an account picture as the page makes them: a JPEG, small in bytes and in pixels."""
    size = jpeg_size(data) if len(data) <= PICTURE_MAX else None
    return size is not None and max(size) <= PICTURE_SIDE_MAX


def _clean(rec: object) -> StoredProfile | None:
    """One raw record -> {[nick], [color], [pic], seen}, or None when unusable.

    `nick`/`color` are kept ONLY when the raw record actually contains that key --
    absence must survive cleaning, not get manufactured into "". `seen` is always
    present: a record can only exist because `_rec()` stamped it, or because it
    round-tripped through `save()`, which always writes it.
    """
    if not isinstance(rec, dict):
        return None
    seen = rec.get("seen", 0)
    if isinstance(seen, bool) or not isinstance(seen, (int, float)):
        return None
    out: StoredProfile = {"seen": int(seen)}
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
    if isinstance(rec.get("pic"), str) and FILE_ID_RE.fullmatch(rec["pic"]):  # (a bad one costs the picture only)
        out["pic"] = rec["pic"]
    return out


class ProfileStore:
    """Load/mutate/save the profile map.

    `path=None` is a memory-only store (used by tests and by any Hub built without a config path); so is
    `pictures_dir=None` for the pictures.
    """

    def __init__(self, path: str | None, pictures_dir: str | None = None) -> None:
        self.path = path
        self.pictures = FileStore(pictures_dir, ("jpg",))
        self.profiles: dict[str, StoredProfile] = {}
        self.dropped = 0  # malformed entries discarded at load; the caller logs the count
        self.recovered = ""  # path of the quarantined file, when one was moved aside
        self.last_error = ""  # last save failure, so the server can log it once
        self._dirty = False

    # ---- load ----
    def load(self) -> ProfileStore:
        if not self.path:
            return self
        try:
            with open(self.path, encoding="utf-8") as f:
                raw = json.load(f)
        except FileNotFoundError:
            return self
        except (ValueError, OSError):
            self._quarantine(self.path)
            return self
        profiles = raw.get("profiles") if isinstance(raw, dict) else None
        if not isinstance(profiles, dict):
            self._quarantine(self.path)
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
        # (only here, after a file that could be read: a profiles.json set aside may be put back by hand)
        self.pictures.sweep({rec["pic"] for rec in self.profiles.values() if rec.get("pic")})
        return self

    def _quarantine(self, path: str) -> None:
        """Move an unreadable profiles.json aside and start empty.

        Deliberately unlike config.json, which is hand-edited and so is left untouched for the operator: this
        file is machine-owned, and never writing again would silently kill persistence.
        """
        bad = path + ".bad"
        try:
            os.replace(path, bad)
            self.recovered = bad
        except OSError as e:
            self.last_error = str(e)

    # ---- read ----
    def get(self, user: str) -> Profile:
        rec: StoredProfile = self.profiles.get(user) or {"seen": 0}
        return {"nick": rec.get("nick", ""), "color": rec.get("color", ""), "pic": rec.get("pic", "")}

    # ---- mutate ----
    def _rec(self, user: str) -> StoredProfile:
        rec = self.profiles.get(user)
        if rec is None:
            self._evict(room_for=1)
            rec = self.profiles[user] = StoredProfile(seen=int(time.time()))
        return rec

    def set_nick(self, user: str, nick: str) -> None:
        """Like set_color and touch, writes nothing: the next save() does (the server debounces them).

        Setting the value a record already has doesn't even mark it changed.
        """
        self._set(user, "nick", str(nick or "")[:NICK_MAX])

    def set_color(self, user: str, color: str) -> None:
        c = str(color or "")
        self._set(user, "color", c if _HEX.match(c) else "")

    def set_picture(self, user: str, data: bytes | None) -> str:
        """Their picture from now on (`data`: one that is picture_ok), or none (None).

        OSError when it can't be written: the one they had stays. -> the id of the one it replaces ("" for
        none), which the caller drops from `pictures` once this is saved.
        """
        old = self.get(user)["pic"]
        if old or data is not None:
            self._set(user, "pic", "" if data is None else self.pictures.add(data))
        return old

    def _set(self, user: str, field: Literal["nick", "color", "pic"], value: str) -> None:
        rec = self._rec(user)
        if field in rec and rec[field] == value:
            return
        rec[field] = value
        self._dirty = True

    def touch(self, user: str) -> None:
        """Mark this user seen.

        Marks dirty but does NOT write -- joins (and reconnect storms) must not turn into a disk write each.
        Persisted by the next save.
        """
        self._rec(user)["seen"] = int(time.time())
        self._dirty = True

    def _evict(self, room_for: int = 0) -> None:
        over = len(self.profiles) + room_for - LIMIT
        if over <= 0:
            return
        oldest = sorted(self.profiles.items(), key=lambda kv: kv[1]["seen"])[:over]
        for user, rec in oldest:
            self.profiles.pop(user, None)
            self.pictures.drop(rec.get("pic"))

    # ---- save ----
    def save(self) -> bool:
        """Atomic write.

        Records rather than raises on failure: a small chat losing its nickname file is a log line, not a
        reason to drop the WebSocket.
        """
        if not self.path or not self._dirty:
            return False
        self._evict()
        data: ProfilesFile = {"profiles": self.profiles}
        try:
            # backslashreplace: a lone surrogate used to raise, on every later save
            write_json(
                self.path,
                data,
                mkdir=True,
                errors="backslashreplace",
                indent=2,
                ensure_ascii=False,
            )
        except (OSError, ValueError) as e:
            self.last_error = str(e)
            return False
        self._dirty = False
        self.last_error = ""
        return True
