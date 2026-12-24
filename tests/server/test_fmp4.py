from __future__ import annotations

# fmp4.py: where each moment of a converted party copy is in its bytes (spec 2026-11-02 movie chunks).
# The fixture is shaped like Jellyfin's conversion: ffmpeg -movflags frag_keyframe+empty_moov+delay_moov
# (8 s, a keyframe each second; tfhd with an absolute base-data-offset, an mfra at the end).
import os
import random

from watchparty.media import fmp4

FIXTURE = os.path.join(os.path.dirname(__file__), "..", "fixtures", "frag.mp4")


def _body() -> bytes:
    with open(FIXTURE, "rb") as f:
        return f.read()


def test_the_whole_file_scanned_gives_every_fragment_in_order() -> None:
    body = _body()
    ix = fmp4.scan_file(FIXTURE)
    frags = ix.complete()
    assert ix.bad is None and ix.init_end == 1355 and len(frags) == 8
    assert [f[2] for f in frags] == [float(k) for k in range(8)] and all(f[3] == 1.0 for f in frags)
    assert frags[0][0] == ix.init_end
    for a, b in zip(frags, frags[1:], strict=False):
        assert a[0] + a[1] == b[0]  # moof+mdat back to back
    assert body[frags[0][0] + 4 : frags[0][0] + 8] == b"moof"
    assert ix.end == frags[-1][0] + frags[-1][1] and body[ix.end + 4 : ix.end + 8] == b"mfra"
    assert ix.tracks[1]["kind"] == "vide" and ix.tracks[2]["kind"] == "soun"


def test_fed_in_any_pieces_it_finds_the_same_and_only_complete_fragments() -> None:
    body, want = _body(), fmp4.scan_file(FIXTURE).complete()
    rnd = random.Random(7)
    for sizes in ([1], [7], [8], [1 << 20], None):
        ix, i, seen = fmp4.FragIndex(), 0, []
        while i < len(body):
            n = sizes[0] if sizes else rnd.randint(1, 5000)
            ix.feed(body[i : i + n])
            i += n
            for f in ix.complete():
                assert f[0] + f[1] <= ix.pos  # never one whose bytes aren't all here
            seen.append(len(ix.complete()))
        assert ix.complete() == want and ix.bad is None
        assert seen == sorted(seen)


def test_mid_fetch_the_view_has_what_is_here_from_a_given_fragment_on() -> None:
    body = _body()
    ix = fmp4.FragIndex()
    ix.feed(body[:30000])
    v = ix.view(False)
    assert (
        v["init"] == 1355 and v["n"] == 2 and v["done"] is False and v["end"] == v["frags"][-1][0] + v["frags"][-1][1]
    )
    ix.feed(body[30000:])
    v = ix.view(True, since=6)
    assert v["n"] == 8 and v["from"] == 6 and len(v["frags"]) == 2 and v["frags"][0][2] == 6.0 and v["done"]


def test_the_view_says_how_long_it_is_and_whether_it_is_whole() -> None:
    # web/src/copies/check.ts cacheVouches: a hidden tab saves its copy on these (2026-11-09)
    body = _body()
    ix = fmp4.FragIndex()
    ix.feed(body[:30000])
    v = ix.view(False)
    assert v["whole"] is False and v["secs"] == ix.end_s() and 0 < v["secs"] < 8
    ix.feed(body[30000:])
    v = ix.view(True, since=999999999)
    assert v["whole"] is True and v["secs"] == 8.0 and v["frags"] == []


def test_not_a_fragmented_mp4_stops_reading_and_says_why() -> None:
    ix = fmp4.FragIndex()
    ix.feed(b"\x00\x00\x00\x03junk" + b"\x00" * 64)
    assert ix.bad == "box size" and ix.complete() == []
    body = _body()
    ix = fmp4.FragIndex()  # a moof with no moov before it
    ix.feed(body[1355:])
    assert ix.bad == "moof before moov" and ix.complete() == []
    ix = fmp4.FragIndex()
    ix.feed(b"")
    assert ix.view(False)["init"] is None


def test_a_box_it_cannot_read_stops_the_index_never_the_feed() -> None:
    # the index rides on the copy cache's fetch (copies.py _run): a raise there would fail the download
    import struct

    def box(t: bytes, payload: bytes = b"") -> bytes:
        return struct.pack(">I4s", 8 + len(payload), t) + payload

    hdlr = box(b"hdlr", b"\0" * 8 + b"vide" + b"\0" * 12)
    mdhd = box(b"mdhd", b"\0" * 12 + struct.pack(">I", 1000) + b"\0" * 8)
    moov = box(b"moov", box(b"trak", box(b"mdia", mdhd + hdlr) + box(b"tkhd")))  # an empty tkhd, last
    ix = fmp4.FragIndex()
    ix.feed(box(b"ftyp", b"isom") + moov)
    assert ix.bad and ix.bad.startswith("parse")
    ix.feed(b"\0" * 1000)  # more bytes: taken, nothing read
    assert ix.pos == len(box(b"ftyp", b"isom") + moov) + 1000 and ix.complete() == []
    assert ix.view(False)["bad"] == ix.bad


def test_it_notes_a_whole_mfra_and_where_the_fragments_end() -> None:
    body = _body()
    ix = fmp4.FragIndex()
    assert not ix.whole() and ix.end_s() == 0
    ix.feed(body)
    assert ix.whole() and ix.end_s() == 8.0
    assert fmp4.scan_file(FIXTURE).whole()  # (scanning finds it too)
    cut = fmp4.FragIndex()
    cut.feed(body[: ix.end])
    assert not cut.whole() and cut.end_s() == 8.0
    partly = fmp4.FragIndex()  # the mfra begun, not all of it here
    partly.feed(body[: ix.end + 9])
    assert not partly.whole()
    in_mdat = fmp4.FragIndex()
    in_mdat.feed(body[: ix.complete()[4][0] + 200])
    assert not in_mdat.whole() and in_mdat.end_s() == 4.0  # only fragments with all their bytes count
