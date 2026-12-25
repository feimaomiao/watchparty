"""GIFs people add, to a room or to their own profile, and how a message or a sticker names one (pure helpers).

Which files are taken, what they may be called, how many a set keeps. A set is a list in the order they were
added: Gif is a room's (PartyRoom.gifs; room/roomgifs.py), OwnGif a person's (ProfileStore.gifs;
room/mygifs.py).
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal, TypedDict, TypeGuard, cast
from urllib.parse import urlsplit

from watchparty.filestore import FILE_ID_RE

GIF_TYPES = {"gif": "image/gif", "webp": "image/webp"}  # ext -> what it is served as
GIF_MAX = 8 * 1024 * 1024  # bytes, one file (web/src/gifs/names.ts says so before it sends one)
GIF_HEAD_MAX = 256 * 1024  # how far into a GIF its first frame may start: comments can go on for megabytes
GIF_SIDE_MAX = 2048  # px: a small file can still unpack into a huge picture in every viewer's tab
_NAME_RE = re.compile(r"[A-Za-z0-9_-]{2,32}")  # one word of a message: it is sent as its name, like an emote


class Picture(TypedDict):
    """A GIF kept on this server. id and ext name its file."""

    name: str
    id: str
    ext: str
    w: int
    h: int


class OwnGif(Picture):
    """One of a person's own. size: in bytes."""

    size: int


class Gif(OwnGif):
    """A room's. by: who added it."""

    by: str


class MineAttached(Picture):
    """One of the sender's own (GET /profile-gifs/<id>.<ext>)."""

    kind: Literal["mine"]


class KlipyAttached(TypedDict):
    """One picked in the GIF search (room/gifsearch.py).

    Every page loads `url` from KLIPY itself: its rules forbid this server to fetch or keep the picture.
    """

    kind: Literal["klipy"]
    id: str
    url: str
    w: int
    h: int
    name: str


# A GIF attached to a message or a sticker. `kind` says whose it is and so where its picture comes from. A
# room's GIF needs none of this: its name draws it.
type Attached = MineAttached | KlipyAttached


@dataclass(frozen=True)
class GifSet[G: OwnGif]:
    """One kind of set of G: how much it holds, and how a refusal speaks of it."""

    most: int
    bytes_max: int
    has: str
    its: str


ROOM: GifSet[Gif] = GifSet(50, 100 * 1024 * 1024, "This room has", "This room's GIFs")
MINE: GifSet[OwnGif] = GifSet(30, 50 * 1024 * 1024, "You have", "Your GIFs")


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


def check_set[G: OwnGif](kind: GifSet[G], gifs: Sequence[G], name: str, size: int = 0) -> None:
    """GifRefused unless `gifs`, a set of that `kind`, can take one more called `name`, of `size` bytes."""
    if not _NAME_RE.fullmatch(name):
        raise GifRefused(400, "A name is 2 to 32 letters, digits, _ or -.")
    if any(g["name"].lower() == name.lower() for g in gifs):
        raise GifRefused(409, "%s a GIF called %s already." % (kind.has, name))
    if len(gifs) >= kind.most:
        raise GifRefused(409, "%s %d GIFs already. Remove one first." % (kind.has, kind.most))
    if sum(g["size"] for g in gifs) + size > kind.bytes_max:
        raise GifRefused(409, "%s would be over %d MB. Remove one first." % (kind.its, kind.bytes_max >> 20))


def _whole(v: object, most: int) -> TypeGuard[int]:
    return isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= most


def _picture(g: object) -> Picture | None:
    """The picture of a saved GIF, or None for anything the server can't have written."""
    if not isinstance(g, dict):
        return None
    name, fid, ext, w, h = (g.get(k) for k in ("name", "id", "ext", "w", "h"))
    if not (isinstance(name, str) and _NAME_RE.fullmatch(name) and isinstance(ext, str) and ext in GIF_TYPES):
        return None
    if not (isinstance(fid, str) and FILE_ID_RE.fullmatch(fid)):
        return None
    if not (_whole(w, GIF_SIDE_MAX) and _whole(h, GIF_SIDE_MAX)):
        return None
    return {"name": name, "id": fid, "ext": ext, "w": w, "h": h}


def clean_gifs[G: OwnGif](kind: GifSet[G], v: object) -> list[G]:
    """A saved set as it is held: a bad entry, or a name or file listed twice, costs only itself."""
    out: list[Gif | OwnGif] = []
    seen: set[str] = set()
    for g in v if isinstance(v, list) else []:
        pic = _picture(g)
        size = g.get("size") if isinstance(g, dict) else None
        if pic is None or not _whole(size, GIF_MAX) or seen & {pic["name"].lower(), pic["id"]}:
            continue
        seen |= {pic["name"].lower(), pic["id"]}
        by = g.get("by")
        own = OwnGif(**pic, size=size)
        out.append(Gif(**own, by=by[:64] if isinstance(by, str) else "") if kind is ROOM else own)
    return cast(list[G], out[: kind.most])


# ---- a GIF attached to a message or a sticker ----
KLIPY_HOSTS = {"static.klipy.com", "static1.klipy.com", "static2.klipy.com"}  # (docs.klipy.com/network-requirements)
KLIPY_NAME_MAX = 100  # characters: a name here is KLIPY's title, any words
_KLIPY_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,200}")
_PLAIN_URL_RE = re.compile(r"https://[A-Za-z0-9._~:/?=&%+@-]{1,500}")  # (nothing two URL parsers read differently)


def _klipy(v: Mapping[str, object]) -> KlipyAttached | None:
    """A GIF on KLIPY, or None for what its search can't have given."""
    gid, url, name, w, h = (v.get(k) for k in ("id", "url", "name", "w", "h"))
    if not (isinstance(gid, str) and _KLIPY_ID_RE.fullmatch(gid) and isinstance(name, str)):
        return None
    if not (isinstance(url, str) and _PLAIN_URL_RE.fullmatch(url) and urlsplit(url).netloc in KLIPY_HOSTS):
        return None  # (the netloc has any user name and port in it: with either it is another one)
    if not (_whole(w, GIF_SIDE_MAX) and _whole(h, GIF_SIDE_MAX)):
        return None
    words = "".join(c if c.isprintable() else " " for c in name).split()
    name = " ".join(words)[:KLIPY_NAME_MAX].strip() or "GIF"
    return {"kind": "klipy", "id": gid, "url": url, "w": w, "h": h, "name": name}


def attach(asked: object, mine: Iterable[OwnGif], search_on: bool) -> Attached | None:
    """What a client asks to attach -> what the room gets, or None.

    Of the sender's own only the id is read: the rest is what their set (`mine`) says. One from KLIPY is the
    sender's word, checked, and only taken while this server has the search.
    """
    if not isinstance(asked, dict):
        return None
    if asked.get("kind") == "klipy":
        return _klipy(asked) if search_on else None
    if asked.get("kind") != "mine":
        return None
    g = next((g for g in mine if g["id"] == asked.get("id")), None)
    if g is None:
        return None
    return {"kind": "mine", "name": g["name"], "id": g["id"], "ext": g["ext"], "w": g["w"], "h": g["h"]}


def clean_attached(v: object) -> Attached | None:
    """A saved message's `gif`, or None. One from KLIPY stays when the search has gone since."""
    if not isinstance(v, dict):
        return None
    if v.get("kind") == "klipy":
        return _klipy(v)
    pic = _picture(v)
    return None if pic is None or v.get("kind") != "mine" else MineAttached(**pic, kind="mine")
