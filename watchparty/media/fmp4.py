"""Where each moment of a converted party copy is in its bytes: an index of a fragmented mp4.

Jellyfin's one-file conversion (copies.py) is ffmpeg with -movflags frag_keyframe+empty_moov+delay_moov
(checked 2026-11-02 on 10.11.11): ftyp, a moov with no samples, then one moof+mdat per GOP -- each
starting on a keyframe, each moof with a tfdt per track -- and an mfra at the very end. So a browser
can play any fragment once it has the init bytes (ftyp+moov), and a movie copy can be fetched in
pieces from any point (web/local-copy-roll.js) -- if something says which bytes hold which time.
That is this: FragIndex reads the file's top-level boxes as the bytes go by (the copy cache feeds
it while it fetches) and records each complete fragment as (byte offset, length, start s, length s),
the start from the video track's tfdt, the length from its trun. Pure; no I/O but scan_file.
"""

from __future__ import annotations

import struct
from collections.abc import Sequence
from typing import NamedTuple, TypedDict

BOX_MAX = 64 << 20  # a moov or moof bigger than this is not one of Jellyfin's


class Track(TypedDict):
    timescale: int
    kind: str  # 'vide', 'soun', ...


class Frag(NamedTuple):
    """One moof+mdat: where it is in the file, and what stretch of the movie it holds, in seconds."""

    offset: int
    length: int
    start: float
    dur: float


class Moov(TypedDict):
    """Both by track id. defaults: the trex default sample durations."""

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
    """Child boxes in b[off:end] -> [(type, payload start, box end)]."""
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
    """The first box along path (types, nested) inside b[off:end] -> (payload start, end), or None."""
    for typ, s, e in _boxes(b, off, end):
        if typ == path[0]:
            return (s, e) if len(path) == 1 else _find(b, s, e, path[1:])
    return None


def parse_moov(b: bytes) -> Moov:
    """Read a moov box: its tracks and their default sample durations.

    moov box bytes (header included) -> {track id: {"timescale", "kind" ('vide'|'soun'|...), "dur"}} plus the
    trex default sample durations, under the key "defaults".
    """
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
    """A moof box's bytes -> {track id: (base decode time, summed sample durations)}."""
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
    """The index of a fragmented mp4, made as its bytes go by.

    Fed a file's bytes in order (any chunking), records init_end (the init bytes: ftyp + moov) and each
    complete fragment [offset, length, start s, length s] (rounded to ms).
    """

    def __init__(self) -> None:
        self.pos = 0  # bytes fed so far
        self.need = 0  # where the next top-level box starts
        self.head = bytearray()  # a box header (or a whole moov/moof) being gathered
        self.want = 0  # bytes of self.head wanted (8 for a header, else the box)
        self.box: tuple[bytes, int, int] | None = None  # (type, start, size) of the box being gathered whole
        self.init_end: int | None = None
        self.tracks: dict[int, Track] = {}
        self.defaults: dict[int, int] = {}
        self.video: int | None = None  # the track id times come from
        self.frags: list[Frag] = []
        # (start, {track: (base, dur)}) waiting for its mdat
        self.moof: tuple[int, dict[int, tuple[int, int]]] | None = None
        self.end = 0  # where the last complete fragment ends
        self.bad: str | None = None  # why reading stopped (not a fragmented mp4 as expected)
        self.done_n = 0  # frags[:done_n] have all their bytes
        self.pos_at = 0
        self.mfra_end: int | None = None  # where the mfra box ends: ffmpeg writes it last, on a conversion it finished

    def feed(self, data: bytes) -> None:
        """Read the file's next bytes into the index, and never raise.

        Never raises: the index is a passenger on the copy cache's fetch (copies.py), and a box it can't read
        only stops the index (bad), never the fetch.
        """
        if self.bad is not None:
            self.pos += len(data)
            return
        try:
            self._feed(data)
        except (struct.error, IndexError, ValueError, OverflowError) as e:
            self.bad = "parse: %s" % (type(e).__name__,)
            self.pos = self.pos_at + len(data)

    def _feed(self, data: bytes) -> None:
        self.pos_at = self.pos
        mv, i = memoryview(data), 0
        while i < len(mv) and self.bad is None:
            at = self.pos + i
            if self.box is None and not self.head and at < self.need:
                i += min(len(mv) - i, self.need - at)  # inside a box we skip (an mdat)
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
                    self.want = 16
                    continue
                if size < 8 and size != 0:
                    self.bad = "box size"
                    break
                self._header(typ, start, size)
                continue
            take = min(self.want - len(self.head), len(mv) - i)
            self.head += mv[i : i + take]
            i += take
            if len(self.head) >= self.want:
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
        self.need = start + size
        if typ in (b"moov", b"moof"):
            if size > BOX_MAX:
                self.bad = "box too big"
                return
            self.box, self.want = (typ, start, size), size  # (head keeps the 8 bytes read)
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
        while self.done_n < len(self.frags):
            f = self.frags[self.done_n]
            if f.offset + f.length > self.pos:
                break
            self.end = f.offset + f.length
            self.done_n += 1

    def complete(self) -> list[Frag]:
        """The fragments whose bytes have all been fed."""
        return self.frags[: self.done_n]

    def whole(self) -> bool:
        """Whether the file's closing mfra has all been fed: without it, ffmpeg's output was cut off."""
        return self.mfra_end is not None and self.pos >= self.mfra_end

    def end_s(self) -> float:
        """Where the last complete fragment ends, in seconds of the movie."""
        last = self.frags[self.done_n - 1] if self.done_n else None
        return last.start + last.dur if last else 0

    def view(self, done: bool, since: int = 0) -> IndexView:
        """What /copies/index answers.

        {init, frags (from `since` on), n, end, done, secs, whole}. secs: where the last complete fragment
        ends, in seconds; whole: the closing mfra is in (the conversion wasn't cut off). With done they are
        what a tab's own check of its copy looks for (web/local-copy.js cacheVerdict), for a tab that can't
        look itself.
        """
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
    """A FragIndex of a whole file on disk, reading only box headers, the moov and the moofs."""
    ix = FragIndex()
    with open(path, "rb") as f:
        size = f.seek(0, 2)
        while ix.pos < size and ix.bad is None:
            if ix.box is None and not ix.head and ix.pos < ix.need:
                ix.pos = min(size, ix.need)  # an mdat: passed, not read
                ix._complete()
                continue
            f.seek(ix.pos)
            data = f.read((ix.want if ix.box is not None else 8) - len(ix.head))
            if not data:
                break
            ix.feed(data)
    return ix
