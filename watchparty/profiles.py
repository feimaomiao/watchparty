"""Per-user profiles (nickname, color, account picture, GIFs), persisted beside config.json.

The store is keyed on the user a chat socket is: its Jellyfin account, verified at join (or,
with config jellyfinAuth off, the name the client asserts -- see README Security). A
profile is display state, never a permission.

The pictures are files of their own (filestore.py, the pictures/ folder beside profiles.json); a
profile holds its picture's id. The page crops and shrinks what the viewer picked to a small JPEG
(room-home.js), so that is all the server takes: it checks one, and never decodes it.
A person's own GIFs (chat/gifs.py, room/mygifs.py) are kept the same way in profile-gifs/, a folder of
their own: each folder's files are listed by one JSON file, which is what its sweep goes by.
"""

import json
import os
import re
import time
from watchparty.chat import gifs as gifrules
from watchparty.filestore import FILE_ID_RE, FileStore
from watchparty.jsonfile import write_json

LIMIT = 500  # entries kept on disk; least-recently-seen evicted
NICK_MAX = 64
PICTURE_MAX = 256 * 1024  # bytes; the page's own are 256 px squares, 10-60 KB
PICTURE_SIDE_MAX = 1024  # px: a small file can still unpack into a huge picture in every viewer's tab
_HEX = re.compile(r"^#[0-9a-f]{6}$")
_EMPTY = {"nick": "", "color": "", "pic": ""}


def jpeg_size(data):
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


def picture_ok(data):
    """Is this an account picture as the page makes them: a JPEG, small in bytes and in pixels?"""
    size = jpeg_size(data) if len(data) <= PICTURE_MAX else None
    return size is not None and max(size) <= PICTURE_SIDE_MAX


def _clean(rec):
    """One raw record -> {[nick], [color], [pic], [gifs], seen}, or None when unusable.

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
    if isinstance(rec.get("pic"), str) and FILE_ID_RE.fullmatch(rec["pic"]):  # (a bad one costs the picture only)
        out["pic"] = rec["pic"]
    gifs = gifrules.clean_gifs(gifrules.MINE, rec.get("gifs"))
    if gifs:
        out["gifs"] = gifs
    return out


class ProfileStore:
    """Load/mutate/save the profile map. `path=None` is a memory-only store (used by tests
    and by any Hub built without a config path); so is `*_dir=None` for the files.
    A file is deleted only once the profiles.json on disk no longer names it (_drop)."""

    def __init__(self, path, pictures_dir=None, gifs_dir=None):
        self.path = path
        self.pictures = FileStore(pictures_dir, ("jpg",))
        self.gif_files = FileStore(gifs_dir, gifrules.GIF_TYPES)
        self._unlisted = []  # [(store, id, ext)]: files no profile has any more, deleted by the next save
        self.profiles = {}
        self.dropped = 0  # malformed entries discarded at load; the caller logs the count
        self.recovered = ""  # path of the quarantined file, when one was moved aside
        self.last_error = ""  # last save failure, so the server can log it once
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
        # (only here, after a file that could be read: a profiles.json set aside may be put back by hand)
        self.pictures.sweep({rec["pic"] for rec in self.profiles.values() if rec.get("pic")})
        self.gif_files.sweep({g["id"] for rec in self.profiles.values() for g in rec.get("gifs", ())})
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
        return {k: rec.get(k, "") for k in _EMPTY}

    def gifs(self, user):
        """Their own GIFs, oldest first. Theirs alone: not in get(), whose answers others see parts of."""
        return list(self.profiles.get(user, {}).get("gifs", ()))

    # ---- mutate ----
    def _rec(self, user):
        rec = self.profiles.get(user)
        if rec is None:
            self._evict(room_for=1)
            rec = self.profiles[user] = {"seen": int(time.time())}
        return rec

    def set_nick(self, user, nick):
        """Like set_color and touch, writes nothing: the next save() does (the server debounces
        them). Setting the value a record already has doesn't even mark it changed."""
        self._set(user, "nick", str(nick or "")[:NICK_MAX])

    def set_color(self, user, color):
        c = str(color or "")
        self._set(user, "color", c if _HEX.match(c) else "")

    def set_picture(self, user, data):
        """Their picture from now on (`data`: one that is picture_ok), or none (None). OSError when it
        can't be written: the one they had stays."""
        old = self.get(user)["pic"]
        if old or data is not None:
            self._set(user, "pic", "" if data is None else self.pictures.add(data))
            self._drop(self.pictures, old)

    def add_gif(self, user, gif):
        """`gif`: its entry, its file in gif_files already."""
        self._set(user, "gifs", [*self.gifs(user), gif])

    def remove_gif(self, user, fid):
        """-> the entry they had by that id, or None."""
        had = self.gifs(user)
        gif = next((g for g in had if g["id"] == fid), None)
        if gif is not None:
            self._set(user, "gifs", [g for g in had if g is not gif])
            self._drop(self.gif_files, fid, gif["ext"])
        return gif

    def _drop(self, store, fid, ext=None):
        """Delete a file no profile has any more, once that is saved (memory only: it is). A profile that
        can't be saved keeps it: profiles.json still names it, and must find it after a restart."""
        if self.path:
            self._unlisted.append((store, fid, ext))
        else:
            store.drop(fid, ext)

    def _set(self, user, field, value):
        rec = self._rec(user)
        if field in rec and rec[field] == value:
            return
        rec[field] = value
        self._dirty = True

    def touch(self, user):
        """Mark this user seen. Marks dirty but does NOT write -- joins (and reconnect
        storms) must not turn into a disk write each. Persisted by the next save."""
        self._rec(user)["seen"] = int(time.time())
        self._dirty = True

    def _evict(self, room_for=0):
        over = len(self.profiles) + room_for - LIMIT
        if over <= 0:
            return
        oldest = sorted(self.profiles.items(), key=lambda kv: kv[1]["seen"])[:over]
        for user, rec in oldest:
            self.profiles.pop(user, None)
            self._drop(self.pictures, rec.get("pic"))
            for g in rec.get("gifs", ()):
                self._drop(self.gif_files, g["id"], g["ext"])

    # ---- save ----
    def save(self):
        """Atomic write. Records rather than raises on failure: a small chat losing its
        nickname file is a log line, not a reason to drop the WebSocket."""
        if not self.path or not self._dirty:
            return False
        self._evict()
        try:
            # backslashreplace: a lone surrogate used to raise, on every later save
            write_json(
                self.path,
                {"profiles": self.profiles},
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
        for store, fid, ext in self._unlisted:
            store.drop(fid, ext)
        self._unlisted = []
        return True
