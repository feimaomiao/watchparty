"""An index of a fragmented mp4: where each moment of a converted party copy is in its bytes.

Jellyfin's one-file conversion is ffmpeg with -movflags frag_keyframe+empty_moov+delay_moov (checked on 10.11.11):
ftyp, a moov with no samples, one moof+mdat per GOP, each starting on a keyframe with a tfdt per track, and an mfra
at the very end.
"""

from __future__ import annotations

import struct
from collections.abc import Sequence
from typing import NamedTuple, TypedDict

BOX_MAX = 64 << 20


class Track(TypedDict):
    timescale: int
    kind: str  # 'vide', 'soun', ...


class Frag(NamedTuple):
    offset: int
    length: int
    start: float
    dur: float


class Moov(TypedDict):
    tracks: dict[int, Track]
    defaults: dict[int, int]


IndexView = TypedDict(
    "IndexView",
    {
        "init": int | None,
        "frags": list[Frag],
        "from": int,
        "n": int,
        "end": int,
        "done": bool,
        "bad": str | None,
        "secs": float,
        "whole": bool,
    },
)


def _boxes(b: bytes, off: int, end: int) -> list[tuple[bytes, int, int]]:
    out: list[tuple[bytes, int, int]] = []
    while off + 8 <= end:
        size, typ = struct.unpack_from(">I4s", b, off)
        hdr = 8
        if size == 1:
            if off + 16 > end:
                break
            size, hdr = struct.unpack_from(">Q", b, off + 8)[0], 16
        elif size == 0:
            size = end - off
        if size < hdr or off + size > end:
            break
        out.append((typ, off + hdr, off + size))
        off += size
    return out


def _find(b: bytes, off: int, end: int, path: Sequence[bytes]) -> tuple[int, int] | None:
    for typ, s, e in _boxes(b, off, end):
        if typ == path[0]:
            return (s, e) if len(path) == 1 else _find(b, s, e, path[1:])
    return None


def parse_moov(b: bytes) -> Moov:
    tracks: dict[int, Track] = {}
    defaults: dict[int, int] = {}
    top = _boxes(b, 0, len(b))
    if not top or top[0][0] != b"moov":
        return {"tracks": tracks, "defaults": defaults}
    _, s, e = top[0]
    for typ, ts, te in _boxes(b, s, e):
        if typ == b"trak":
            tkhd = _find(b, ts, te, [b"tkhd"])
            mdhd = _find(b, ts, te, [b"mdia", b"mdhd"])
            hdlr = _find(b, ts, te, [b"mdia", b"hdlr"])
            if not (tkhd and mdhd and hdlr):
                continue
            v = b[tkhd[0]]
            tid = struct.unpack_from(">I", b, tkhd[0] + (20 if v == 1 else 12))[0]
            v = b[mdhd[0]]
            scale = struct.unpack_from(">I", b, mdhd[0] + (20 if v == 1 else 12))[0]
            kind = bytes(b[hdlr[0] + 8 : hdlr[0] + 12]).decode("latin1")
            if scale:
                tracks[tid] = {"timescale": scale, "kind": kind}
        elif typ == b"mvex":
            for t2, xs, xe in _boxes(b, ts, te):
                if t2 == b"trex" and xe - xs >= 24:
                    tid, dur = struct.unpack_from(">I", b, xs + 4)[0], struct.unpack_from(">I", b, xs + 12)[0]
                    defaults[tid] = dur
    return {"tracks": tracks, "defaults": defaults}


def parse_moof(b: bytes, defaults: dict[int, int] | None = None) -> dict[int, tuple[int, int]]:
    out: dict[int, tuple[int, int]] = {}
    top = _boxes(b, 0, len(b))
    if not top or top[0][0] != b"moof":
        return out
    _, s, e = top[0]
    for typ, ts, te in _boxes(b, s, e):
        if typ != b"traf":
            continue
        tid, base, dur, dflt = None, None, 0, None
        for t2, xs, xe in _boxes(b, ts, te):
            if t2 == b"tfhd":
                flags = int.from_bytes(b[xs + 1 : xs + 4], "big")
                tid = struct.unpack_from(">I", b, xs + 4)[0]
                p = xs + 8
                if flags & 0x01:
                    p += 8
                if flags & 0x02:
                    p += 4
                if flags & 0x08:
                    dflt = struct.unpack_from(">I", b, p)[0]
            elif t2 == b"tfdt":
                base = struct.unpack_from(">Q" if b[xs] == 1 else ">I", b, xs + 4)[0]
            elif t2 == b"trun":
                flags = int.from_bytes(b[xs + 1 : xs + 4], "big")
                n = struct.unpack_from(">I", b, xs + 4)[0]
                p = xs + 8 + (4 if flags & 0x01 else 0) + (4 if flags & 0x04 else 0)
                per = 4 * sum(1 for f in (0x100, 0x200, 0x400, 0x800) if flags & f)
                if flags & 0x100:
                    for _ in range(n):
                        if p + 4 > xe:
                            break
                        dur += struct.unpack_from(">I", b, p)[0]
                        p += per
                else:
                    d = dflt if dflt is not None else (defaults or {}).get(tid, 0)
                    dur += n * d
        if tid is not None and base is not None:
            out[tid] = (base, dur)
    return out


class FragIndex:
    def __init__(self) -> None:
        self.pos = 0
        self.next_box_at = 0
        self.head = bytearray()
        self.head_want = 0
        self.box: tuple[bytes, int, int] | None = None
        self.init_end: int | None = None
        self.tracks: dict[int, Track] = {}
        self.defaults: dict[int, int] = {}
        self.video: int | None = None
        self.frags: list[Frag] = []
        self.moof: tuple[int, dict[int, tuple[int, int]]] | None = None
        self.end = 0
        self.bad: str | None = None
        self.n_complete = 0
        self.feed_start = 0
        self.mfra_end: int | None = None

    def feed(self, data: bytes) -> None:
        if self.bad is not None:
            self.pos += len(data)
            return
        try:
            self._feed(data)
        except (struct.error, IndexError, ValueError, OverflowError) as e:
            self.bad = "parse: %s" % (type(e).__name__,)
            self.pos = self.feed_start + len(data)

    def _feed(self, data: bytes) -> None:
        self.feed_start = self.pos
        mv, i = memoryview(data), 0
        while i < len(mv) and self.bad is None:
            at = self.pos + i
            if self.box is None and not self.head and at < self.next_box_at:
                i += min(len(mv) - i, self.next_box_at - at)
                continue
            if self.box is None:
                take = min(8 - len(self.head), len(mv) - i)
                self.head += mv[i : i + take]
                i += take
                if len(self.head) < 8:
                    continue
                size, typ = struct.unpack(">I4s", bytes(self.head))
                start = self.pos + i - 8
                if size == 1:  # a 64-bit size: Jellyfin's never has one before mdat
                    if typ != b"mdat":
                        self.bad = "large box"
                        break
                    self.box = (b"mdat64", start, 16)
                    self.head_want = 16
                    continue
                if size < 8 and size != 0:
                    self.bad = "box size"
                    break
                self._header(typ, start, size)
                continue
            take = min(self.head_want - len(self.head), len(mv) - i)
            self.head += mv[i : i + take]
            i += take
            if len(self.head) >= self.head_want:
                typ, start, size = self.box
                if typ == b"mdat64":
                    size = struct.unpack_from(">Q", bytes(self.head), 8)[0]
                    self.box, self.head = None, bytearray()
                    self._header(b"mdat", start, size)
                    continue
                self._whole(typ, start, bytes(self.head))
                self.box, self.head = None, bytearray()
        self.pos += len(mv)
        self._complete()

    def _header(self, typ: bytes, start: int, size: int) -> None:
        if typ == b"mfra":
            self.mfra_end = start + (size or 8)
        if size == 0:  # to the end of the file
            size = 1 << 62
        self.next_box_at = start + size
        if typ in (b"moov", b"moof"):
            if size > BOX_MAX:
                self.bad = "box too big"
                return
            self.box, self.head_want = (typ, start, size), size  # (head keeps the 8 bytes read)
            return
        self.head = bytearray()
        if typ == b"mdat" and self.moof is not None:
            m_start, times = self.moof
            self.moof = None
            t = times.get(self.video) if self.video is not None else None
            if t is None and times:
                t = times[min(times)]
                scale = self.tracks.get(min(times), {}).get("timescale")
            else:
                scale = self.tracks.get(self.video, {}).get("timescale")
            if t is not None and scale:
                base, dur = t
                self.frags.append(Frag(m_start, start + size - m_start, round(base / scale, 3), round(dur / scale, 3)))

    def _whole(self, typ: bytes, start: int, b: bytes) -> None:
        if typ == b"moov":
            m = parse_moov(b)
            self.tracks, self.defaults = m["tracks"], m["defaults"]
            vids = sorted(t for t, x in self.tracks.items() if x["kind"] == "vide")
            self.video = vids[0] if vids else (min(self.tracks) if self.tracks else None)
            self.init_end = start + len(b)
        elif typ == b"moof":
            if self.init_end is None:
                self.bad = "moof before moov"
                return
            self.moof = (start, parse_moof(b, self.defaults))

    def _complete(self) -> None:
        while self.n_complete < len(self.frags):
            f = self.frags[self.n_complete]
            if f.offset + f.length > self.pos:
                break
            self.end = f.offset + f.length
            self.n_complete += 1

    def complete(self) -> list[Frag]:
        return self.frags[: self.n_complete]

    def whole(self) -> bool:
        """Whether the file's closing mfra has all been fed: without it, ffmpeg's output was cut off."""
        return self.mfra_end is not None and self.pos >= self.mfra_end

    def end_s(self) -> float:
        last = self.frags[self.n_complete - 1] if self.n_complete else None
        return last.start + last.dur if last else 0

    def view(self, done: bool, since: int = 0) -> IndexView:
        frags = self.complete()
        return {
            "init": self.init_end,
            "frags": frags[since:],
            "from": since,
            "n": len(frags),
            "end": self.end,
            "done": bool(done),
            "bad": self.bad,
            "secs": round(self.end_s(), 3),
            "whole": self.whole(),
        }


def scan_file(path: str) -> FragIndex:
    ix = FragIndex()
    with open(path, "rb") as f:
        size = f.seek(0, 2)
        while ix.pos < size and ix.bad is None:
            if ix.box is None and not ix.head and ix.pos < ix.next_box_at:
                ix.pos = min(size, ix.next_box_at)
                ix._complete()
                continue
            f.seek(ix.pos)
            data = f.read((ix.head_want if ix.box is not None else 8) - len(ix.head))
            if not data:
                break
            ix.feed(data)
    return ix
