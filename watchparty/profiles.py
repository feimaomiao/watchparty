from __future__ import annotations

import json
import os
import re
import time
from typing import Literal, NotRequired, TypedDict

from watchparty.chat import gifs as gifrules
from watchparty.chat.gifs import OwnGif
from watchparty.filestore import FILE_ID_RE, FileStore
from watchparty.jsonfile import write_json

LIMIT = 500
NICK_MAX = 64
PICTURE_MAX = 256 * 1024
PICTURE_SIDE_MAX = 1024
_HEX = re.compile(r"^#[0-9a-f]{6}$")


class Profile(TypedDict):
    nick: str
    color: str
    pic: str


class StoredProfile(TypedDict):
    seen: int
    nick: NotRequired[str]
    color: NotRequired[str]
    pic: NotRequired[str]
    gifs: NotRequired[list[OwnGif]]


class ProfilesFile(TypedDict):
    profiles: dict[str, StoredProfile]


def jpeg_size(data: bytes) -> tuple[int, int] | None:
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
    size = jpeg_size(data) if len(data) <= PICTURE_MAX else None
    return size is not None and max(size) <= PICTURE_SIDE_MAX


def _clean(rec: object) -> StoredProfile | None:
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
    if isinstance(rec.get("pic"), str) and FILE_ID_RE.fullmatch(rec["pic"]):
        out["pic"] = rec["pic"]
    gifs = gifrules.clean_gifs(gifrules.MINE, rec.get("gifs"))
    if gifs:
        out["gifs"] = gifs
    return out


class ProfileStore:
    def __init__(self, path: str | None, pictures_dir: str | None = None, gifs_dir: str | None = None) -> None:
        self.path = path
        self.pictures = FileStore(pictures_dir, ("jpg",))
        self.gif_files = FileStore(gifs_dir, gifrules.GIF_TYPES)
        self._unlisted: list[tuple[FileStore, str | None, str | None]] = []
        self.profiles: dict[str, StoredProfile] = {}
        self.dropped = 0
        self.recovered = ""
        self.last_error = ""
        self._dirty = False

    def load(self) -> ProfileStore:
        if not self.path:
            return self
        on_disk = self._read(self.path)
        if on_disk is None:
            return self
        self.profiles.update(on_disk)
        self._evict()
        self._sweep_files(on_disk)
        return self

    def _read(self, path: str) -> dict[str, StoredProfile] | None:
        try:
            with open(path, encoding="utf-8") as f:
                raw = json.load(f)
        except FileNotFoundError:
            return None
        except (ValueError, OSError):
            self._quarantine(path)
            return None
        profiles = raw.get("profiles") if isinstance(raw, dict) else None
        if not isinstance(profiles, dict):
            self._quarantine(path)
            return None
        read: dict[str, StoredProfile] = {}
        for user, rec in profiles.items():
            if not isinstance(user, str) or not user or len(user) > NICK_MAX:
                self.dropped += 1
                continue
            clean = _clean(rec)
            if clean is None:
                self.dropped += 1
                continue
            read[user] = clean
        return read

    def _sweep_files(self, on_disk: dict[str, StoredProfile]) -> None:
        self.pictures.sweep({rec["pic"] for rec in on_disk.values() if rec.get("pic")})
        self.gif_files.sweep({g["id"] for rec in on_disk.values() for g in rec.get("gifs", ())})

    def _quarantine(self, path: str) -> None:
        bad = path + ".bad"
        try:
            os.replace(path, bad)
            self.recovered = bad
        except OSError as e:
            self.last_error = str(e)

    def get(self, user: str) -> Profile:
        rec: StoredProfile = self.profiles.get(user) or {"seen": 0}
        return {"nick": rec.get("nick", ""), "color": rec.get("color", ""), "pic": rec.get("pic", "")}

    def gifs(self, user: str) -> list[OwnGif]:
        rec = self.profiles.get(user)
        return list(rec.get("gifs", ())) if rec else []

    def _rec(self, user: str) -> StoredProfile:
        rec = self.profiles.get(user)
        if rec is None:
            self._evict(room_for=1)
            rec = self.profiles[user] = StoredProfile(seen=int(time.time()))
        return rec

    def set_nick(self, user: str, nick: str) -> None:
        self._set(user, "nick", str(nick or "")[:NICK_MAX])

    def set_color(self, user: str, color: str) -> None:
        c = str(color or "")
        self._set(user, "color", c if _HEX.match(c) else "")

    def set_picture(self, user: str, data: bytes | None) -> None:
        old = self.get(user)["pic"]
        if old or data is not None:
            self._set(user, "pic", "" if data is None else self.pictures.add(data))
            self._drop(self.pictures, old)

    def add_gif(self, user: str, gif: OwnGif) -> None:
        self._set_gifs(user, [*self.gifs(user), gif])

    def remove_gif(self, user: str, fid: str) -> OwnGif | None:
        had = self.gifs(user)
        gif = next((g for g in had if g["id"] == fid), None)
        if gif is not None:
            self._set_gifs(user, [g for g in had if g is not gif])
            self._drop(self.gif_files, fid, gif["ext"])
        return gif

    def _set_gifs(self, user: str, gifs: list[OwnGif]) -> None:
        self._rec(user)["gifs"] = gifs
        self._dirty = True

    def _drop(self, store: FileStore, fid: str | None, ext: str | None = None) -> None:
        if self.path:
            self._unlisted.append((store, fid, ext))
        else:
            store.drop(fid, ext)

    def _set(self, user: str, field: Literal["nick", "color", "pic"], value: str) -> None:
        rec = self._rec(user)
        if field in rec and rec[field] == value:
            return
        rec[field] = value
        self._dirty = True

    def touch(self, user: str) -> None:
        self._rec(user)["seen"] = int(time.time())
        self._dirty = True

    def _evict(self, room_for: int = 0) -> None:
        over = len(self.profiles) + room_for - LIMIT
        if over <= 0:
            return
        oldest = sorted(self.profiles.items(), key=lambda kv: kv[1]["seen"])[:over]
        for user, rec in oldest:
            self.profiles.pop(user, None)
            self._drop(self.pictures, rec.get("pic"))
            for g in rec.get("gifs", ()):
                self._drop(self.gif_files, g["id"], g["ext"])

    def save(self) -> bool:
        if not self.path or not self._dirty:
            return False
        self._evict()
        data: ProfilesFile = {"profiles": self.profiles}
        try:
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
        for store, fid, ext in self._unlisted:
            store.drop(fid, ext)
        self._unlisted = []
        return True
