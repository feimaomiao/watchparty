"""A room's own GIFs: which files are taken, what they may be called, how many a room keeps (pure helpers).

The room owns the list, [{name, id, ext, w, h, size, by}] in the order they were added (PartyRoom.gifs, saved
with it); room/roomgifs.py keeps the files and answers for them.
"""

from __future__ import annotations

import re
from typing import TypedDict, TypeGuard

from watchparty.filestore import FILE_ID_RE

GIF_TYPES = {"gif": "image/gif", "webp": "image/webp"}  # ext -> what it is served as
GIF_MAX = 8 * 1024 * 1024  # bytes, one file (web/room-gifs.js says so before it sends one)
GIF_HEAD_MAX = 256 * 1024  # how far into a GIF its first frame may start: comments can go on for megabytes
GIF_SIDE_MAX = 2048  # px: a small file can still unpack into a huge picture in every viewer's tab
ROOM_GIFS_MAX = 50
ROOM_GIFS_BYTES_MAX = 100 * 1024 * 1024
_NAME_RE = re.compile(r"[A-Za-z0-9_-]{2,32}")  # one word of a message: it is sent as its name, like an emote


class Gif(TypedDict):
    """A room's GIF. id and ext name its file, by is who added it."""

    name: str
    id: str
    ext: str
    w: int
    h: int
    size: int
    by: str


class GifRefused(Exception):
    """Why a GIF isn't added or removed: an HTTP status, and a sentence the page shows as it is."""

    def __init__(self, status: int, text: str) -> None:
        super().__init__(text)
        self.status, self.text = status, text


def _gif_size(data: bytes) -> tuple[int, int] | None:
    """(width, height) a GIF87a/89a is drawn at, or None.

    Its screen's, or its first frame's when that is larger (browsers grow the screen to it, so a 1x1 screen
    could hide a huge one). Reads up to that frame's header: a file cut off before it is no picture.
    """
    w, h = int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little")
    if len(data) < 13:
        return None
    data = data[:GIF_HEAD_MAX]
    i = 13 + (3 << ((data[10] & 7) + 1) if data[10] & 0x80 else 0)  # past the shared color table
    while i < len(data) and data[i] == 0x21:  # extensions (loop count, comments…): sub-blocks up to an empty one
        i += 2
        while i < len(data) and data[i]:
            i += 1 + data[i]
        i += 1
    frame = data[i : i + 10]
    if len(frame) < 10 or frame[0] != 0x2C:
        return None
    x, y, fw, fh = (int.from_bytes(frame[k : k + 2], "little") for k in (1, 3, 5, 7))
    return (max(w, x + fw), max(h, y + fh)) if fw and fh else None


def _webp_size(data: bytes) -> tuple[int, int] | None:
    """(width, height) of a WebP, from its first chunk (VP8, VP8L or VP8X), or None."""
    kind, body = data[12:16], data[20:30]
    if kind == b"VP8 " and len(body) == 10 and not body[0] & 1 and body[3:6] == b"\x9d\x01\x2a":
        w, h = (int.from_bytes(body[k : k + 2], "little") & 0x3FFF for k in (6, 8))
        return (w, h) if w and h else None
    if kind == b"VP8L" and len(body) >= 5 and body[0] == 0x2F:
        bits = int.from_bytes(body[1:5], "little")
        return (bits & 0x3FFF) + 1, (bits >> 14 & 0x3FFF) + 1
    if kind == b"VP8X" and len(body) == 10:
        return int.from_bytes(body[4:7], "little") + 1, int.from_bytes(body[7:10], "little") + 1
    return None


def parse_gif(data: bytes) -> tuple[str, int, int] | None:
    """(ext, width, height) of a GIF or a WebP, read from its headers (never decoded), or None."""
    if data[:6] in (b"GIF87a", b"GIF89a"):
        ext, size = "gif", _gif_size(data)
    elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        ext, size = "webp", _webp_size(data)
    else:
        return None
    return (ext, *size) if size else None


def check_file(data: bytes) -> tuple[str, int, int]:
    """parse_gif for a file somebody adds: (ext, width, height), or GifRefused."""
    if len(data) > GIF_MAX:
        raise too_big()
    got = parse_gif(data)
    if got is None:
        raise GifRefused(400, "That file is not a GIF or a WebP picture.")
    if max(got[1:]) > GIF_SIDE_MAX:
        raise GifRefused(400, "That picture is over %d px wide or tall." % GIF_SIDE_MAX)
    return got


def too_big() -> GifRefused:
    return GifRefused(413, "That file is over %d MB." % (GIF_MAX >> 20))


def check_room(gifs: list[Gif], name: str, size: int = 0) -> None:
    """GifRefused unless a room with `gifs` can take one more called `name`, of `size` bytes."""
    if not _NAME_RE.fullmatch(name):
        raise GifRefused(400, "A name is 2 to 32 letters, digits, _ or -.")
    if any(g["name"].lower() == name.lower() for g in gifs):
        raise GifRefused(409, "This room has a GIF called %s already." % name)
    if len(gifs) >= ROOM_GIFS_MAX:
        raise GifRefused(409, "This room has %d GIFs already. Remove one first." % ROOM_GIFS_MAX)
    if sum(g["size"] for g in gifs) + size > ROOM_GIFS_BYTES_MAX:
        raise GifRefused(409, "This room's GIFs would be over %d MB. Remove one first." % (ROOM_GIFS_BYTES_MAX >> 20))


def _whole(v: object, most: int) -> TypeGuard[int]:
    return isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= most


def clean_gifs(v: object) -> list[Gif]:
    """A saved list as the room holds it: a bad entry, or a name or file listed twice, costs only itself."""
    out: list[Gif] = []
    seen: set[str] = set()
    for g in v if isinstance(v, list) else []:
        if not isinstance(g, dict):
            continue
        name, fid, ext, by = (g.get(k) for k in ("name", "id", "ext", "by"))
        if not (isinstance(name, str) and _NAME_RE.fullmatch(name) and isinstance(ext, str) and ext in GIF_TYPES):
            continue
        w, h, size = g.get("w"), g.get("h"), g.get("size")
        if not (isinstance(fid, str) and FILE_ID_RE.fullmatch(fid) and _whole(size, GIF_MAX)):
            continue
        if not (_whole(w, GIF_SIDE_MAX) and _whole(h, GIF_SIDE_MAX)):
            continue
        if name.lower() in seen or fid in seen:
            continue
        seen |= {name.lower(), fid}
        by = by[:64] if isinstance(by, str) else ""
        out.append({"name": name, "id": fid, "ext": ext, "w": w, "h": h, "size": size, "by": by})
    return out[:ROOM_GIFS_MAX]
