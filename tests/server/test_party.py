"""A party room's own state as pure data (party.py): its shows, its meta, what it saves."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, cast

from helpers import own_scripts

from watchparty.room.party import (
    SHOWS_MAX,
    PartyRoom,
    clean_duck,
    clean_shows,
    clean_sub_style,
    clean_theme,
    edit_meta,
    room_meta,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from watchparty.messages import RoomMetaIn
    from watchparty.room.party import RoomMeta

S1, S2, E1, E2 = "1" * 32, "2" * 32, "e" * 32, "f" * 32


def saved(meta: RoomMeta, user: str, changes: Mapping[str, object]) -> RoomMeta:
    """The meta after `user` saves these changes in Settings (a room-meta message without its type)."""
    return edit_meta(meta, user, cast("RoomMetaIn", changes))


def test_the_rooms_shows_are_edited_without_touching_playback() -> None:
    p = PartyRoom()
    assert p.timeline.load(1, set(), ("alice", "Ali"), "a" * 32, 0)
    rev = p.timeline.rev
    assert p.shows_edit("add", S1, E1, who="alice") and p.shows == [{"series": S1, "next": E1, "by": "alice"}]
    assert not p.shows_edit("add", S1, E2)  # already there
    assert p.shows_edit("add", S2, None, who="bob")  # Next Up not known (all watched): no start yet
    assert p.shows_edit("next", S1, E2) and p.shows[0]["next"] == E2
    assert not p.shows_edit("next", S1, E2)  # the room is already there
    assert not p.shows_edit("next", S1, "junk")
    assert not p.shows_edit("next", "9" * 32, E2)  # not listed
    for bad in (("add", "nope"), ("jump", S1), ("remove", S2)):
        assert not p.shows_edit(*bad)
    assert p.timeline.rev == rev  # nobody's player was told anything new


def test_edit_room_saves_the_whole_list_at_once_keeping_who_added_each() -> None:
    p = PartyRoom()
    p.shows_edit("add", S1, E1, who="alice")
    assert p.shows_edit(
        "set", who="bob", shows=[{"series": S2, "next": E2}, {"series": S1, "next": E2}, {"series": "junk"}]
    )
    assert p.shows == [{"series": S2, "next": E2, "by": "bob"}, {"series": S1, "next": E2, "by": "alice"}]
    assert not p.shows_edit(
        "set", who="bob", shows=[{"series": S2, "next": E2}, {"series": S1, "next": E2}]
    )  # no change
    assert p.shows_edit("set", who="bob", shows=[]) and p.shows == []
    assert not p.shows_edit("set", who="bob", shows="nope")
    assert clean_shows([{"series": S1}, {"series": S1}, {"series": "x"}, "junk"]) == [
        {"series": S1, "next": None, "by": ""}
    ]


def test_what_a_room_saves_and_loads_back() -> None:
    p = PartyRoom()
    assert p.to_json(0, 0) is None  # nothing to keep
    p.shows_edit("add", S1, E1, who="alice")
    back = PartyRoom.from_json(p.to_json(0, 7))
    assert back.shows == p.shows and back.timeline.item is None and back.meta == {}
    p.meta = {"name": "Kept", "by": "alice", "created": 1}
    assert p.timeline.load(1, set(), ("alice", "Ali"), "a" * 32, 12)
    back = PartyRoom.from_json(p.to_json(0, 7))
    assert back.kept and back.timeline.item == "a" * 32 and back.shows == p.shows
    assert PartyRoom.from_json("junk").shows == [] and PartyRoom.from_json({"meta": 3, "timeline": 4}).meta == {}


def test_who_may_join_and_who_may_change_it() -> None:
    m = saved(
        room_meta({"by": "alice", "created": 5}),
        "alice",
        {"name": "Fridays", "access": "list", "allowed": ["bob", "bob", ""]},
    )
    assert m == {"name": "Fridays", "by": "alice", "created": 5, "access": "list", "allowed": ["bob"]}
    assert saved(m, "bob", {"access": "anyone"}) == m  # only the creator opens it up
    assert "access" not in saved(m, "alice", {"access": "anyone"})
    p = PartyRoom()
    p.meta = m
    assert p.lets_in("alice") and p.lets_in("bob") and not p.lets_in("carol")


def test_each_member_chooses_streaming_only_for_this_room_alone() -> None:
    p = PartyRoom()
    assert p.set_stream_only("bob", True) and p.stream_only == {"bob"}
    assert not p.set_stream_only("bob", True)  # already
    assert not p.set_stream_only("alice", False)  # she downloads already (the default)
    assert not p.set_stream_only("", True)
    back = PartyRoom.from_json(p.to_json(0, 7))  # kept with the room, even a room with nothing else
    assert back.stream_only == {"bob"} and "alice" not in back.stream_only
    assert p.set_stream_only("bob", False) and p.to_json(0, 0) is None
    assert PartyRoom.from_json({"streamOnly": ["bob", "bob", 3, ""]}).stream_only == {"bob"}
    assert PartyRoom.from_json({"streamOnly": "bob"}).stream_only == set()


def test_movies_go_on_the_rooms_list_beside_shows() -> None:
    # 2026-11-02: a movie listed is downloaded ahead in pieces by every browser (web/local-copy-roll.js)
    M1, M2 = "a" * 32, "b" * 32
    p = PartyRoom()
    assert p.shows_edit("add", S1, E1, who="alice")
    assert p.shows_edit("add", movie=M1, who="bob") and p.shows[-1] == {"movie": M1, "by": "bob"}
    assert not p.shows_edit("add", movie=M1)  # already there
    assert not p.shows_edit("next", movie=M1, next_ep=E2)  # a movie has no next episode
    assert not p.shows_edit("add", movie="junk")
    # the whole list: movies and shows together, each keeping who listed it
    p.shows_edit("add", movie=M2, who="cara")
    assert p.shows_edit(
        "set", who="dan", shows=[{"movie": M2}, {"series": S1, "next": E1}, {"movie": M1}, {"movie": M2}]
    )
    assert p.shows == [
        {"movie": M2, "by": "cara"},
        {"series": S1, "next": E1, "by": "alice"},
        {"movie": M1, "by": "bob"},
    ]
    # saved and read back
    q = PartyRoom.from_json(p.to_json(0, 1))
    assert q.shows == p.shows
    assert clean_shows([{"series": S1, "movie": M1, "next": E1}]) == [
        {"series": S1, "next": E1, "by": ""}
    ]  # a show wins


# ---- room settings (spec 2026-11-06) ----
def test_room_settings_default_to_on_and_store_only_a_difference() -> None:
    p = PartyRoom()
    assert p.drop_pause
    assert room_meta({"name": "x"}) == {"name": "x"}
    assert room_meta({"name": "x", "dropPause": True, "duck": {"on": True, "db": 12}}) == {"name": "x"}
    assert room_meta({"name": "x", "dropPause": False})["dropPause"] is False
    assert room_meta({"duck": {"on": False, "db": 12}})["duck"] == {"on": False, "db": 12}
    assert room_meta({"duck": {"on": True, "db": 20}})["duck"] == {"on": True, "db": 20}
    p.meta = room_meta({"dropPause": False})
    assert not p.drop_pause
    for junk in (None, "off", 0, 1, []):
        assert "dropPause" not in room_meta({"dropPause": junk}), junk


def test_duck_is_clamped_and_junk_reads_as_the_default() -> None:
    assert clean_duck({"on": True, "db": 1}) == {"on": True, "db": 3}
    assert clean_duck({"on": True, "db": 99}) == {"on": True, "db": 30}
    assert clean_duck({"on": True, "db": 15.6}) == {"on": True, "db": 16}
    assert clean_duck({"on": False}) == {"on": False, "db": 12}
    for junk in (
        None,
        "x",
        [],
        {},
        {"on": True},
        {"db": "loud"},
        {"db": True},
        {"db": float("nan")},
        {"db": float("inf")},
    ):
        assert clean_duck(junk) is None, junk


def test_sub_style_stores_only_a_difference_clamped_and_junk_reads_as_the_default() -> None:
    default = {"font": "sans", "size": 100, "color": "#ffffff", "bg": "#000000", "opacity": 0, "pos": 6}
    assert clean_sub_style(default) is None
    assert room_meta({"name": "x", "subStyle": default}) == {"name": "x"}
    assert clean_sub_style({**default, "opacity": 75, "color": "#FFE27A"}) == {"opacity": 75, "color": "#ffe27a"}
    assert clean_sub_style({"size": 9999, "opacity": -5, "pos": 99.6}) == {"size": 250, "pos": 85}
    assert clean_sub_style({"font": "serif", "size": 120.4}) == {"font": "serif", "size": 120}
    for junk in (
        None,
        "x",
        [],
        {},
        {"font": "Papyrus"},
        {"font": ["serif"]},
        {"color": "red"},
        {"color": "#fff;}"},
        {"color": "#12345\n"},
        {"bg": 7},
        {"size": True},
        {"size": "200"},
        {"pos": float("nan")},
        {"url": "x"},
    ):
        assert clean_sub_style(junk) is None, junk


def test_anyone_styles_the_subtitles_and_it_outlives_a_rename_and_a_restart() -> None:
    p = PartyRoom()
    p.meta = saved(room_meta({"name": "x", "by": "alice"}), "bob", {"subStyle": {"pos": 20, "opacity": 75}})
    p.meta = saved(p.meta, "bob", {"name": "y"})
    assert p.meta["subStyle"] == {"pos": 20, "opacity": 75}
    assert PartyRoom.from_json(p.to_json(0, 0)).meta == p.meta
    assert "subStyle" not in saved(p.meta, "alice", {"subStyle": None})  # Reset


def test_a_theme_stores_only_a_difference_and_junk_reads_as_the_default() -> None:
    assert clean_theme({"accent": "#ffb454"}) is None  # the default accent, its own background
    assert room_meta({"name": "x", "theme": {"accent": "#FFB454"}}) == {"name": "x"}
    assert clean_theme({"accent": "#93B5FF", "bg": "#10101A"}) == {"accent": "#93b5ff", "bg": "#10101a"}
    assert clean_theme({"accent": "#ffb454", "bg": "#102030"}) == {"bg": "#102030"}
    assert clean_theme({"accent": "red", "bg": "#102030", "x": 1}) == {"bg": "#102030"}  # a bad part costs itself
    for junk in (
        None,
        "#93b5ff",
        [],
        {},
        {"accent": "red"},
        {"accent": "#fff"},
        {"accent": "#93b5ff\n"},
        {"accent": "#93b5ff;}"},
        {"accent": ["#93b5ff"]},
        {"bg": 7},
        {"bg": None},
        {"url": "#93b5ff"},
    ):
        assert clean_theme(junk) is None, junk


def test_anyone_changes_the_colors_all_at_once_and_they_outlive_a_rename_and_a_restart() -> None:
    p = PartyRoom()
    p.meta = saved(room_meta({"name": "x", "by": "alice"}), "bob", {"theme": {"accent": "#93b5ff", "bg": "#102030"}})
    p.meta = saved(p.meta, "bob", {"name": "y"})
    assert p.meta["theme"] == {"accent": "#93b5ff", "bg": "#102030"}
    assert PartyRoom.from_json(p.to_json(0, 0)).meta == p.meta
    # a frame's theme replaces the whole of it: one without a bg is a background that follows the accent
    assert saved(p.meta, "alice", {"theme": {"accent": "#f7a1cf"}})["theme"] == {"accent": "#f7a1cf"}
    assert "theme" not in saved(p.meta, "alice", {"theme": None})
    assert PartyRoom.from_json({"meta": {"name": "x", "theme": {"accent": "url(x)"}}}).meta == {"name": "x"}


def test_the_gif_filter_is_one_of_klipys_and_the_default_is_not_stored() -> None:
    for v in ("off", "low", "high"):
        p = PartyRoom()
        p.meta = saved(room_meta({"name": "x", "by": "alice"}), "bob", {"gifFilter": v})
        p.meta = saved(p.meta, "bob", {"name": "y"})
        assert p.meta["gifFilter"] == v
        assert PartyRoom.from_json(p.to_json(0, 0)).meta == p.meta
        assert "gifFilter" not in saved(p.meta, "alice", {"gifFilter": "medium"})
        for junk in ("OFF", "none", "", None, True, 0, ["off"], {"off": 1}):
            assert "gifFilter" not in saved(p.meta, "alice", {"gifFilter": junk}), junk
            assert PartyRoom.from_json({"meta": {"name": "x", "gifFilter": junk}}).meta == {"name": "x"}, junk


def test_anyone_changes_the_settings_and_they_outlive_a_rename() -> None:
    meta = room_meta({"name": "x", "by": "alice", "created": 5})
    m = saved(meta, "bob", {"dropPause": False, "duck": {"on": False, "db": 20}})
    assert m["dropPause"] is False and m["duck"] == {"on": False, "db": 20} and m["by"] == "alice"
    m = saved(m, "bob", {"name": "y"})
    assert m["name"] == "y" and m["dropPause"] is False and m["duck"] == {"on": False, "db": 20}
    m = saved(m, "alice", {"dropPause": True, "duck": {"on": True, "db": 12}})
    assert "dropPause" not in m and "duck" not in m


def test_room_settings_survive_a_save_and_restore() -> None:
    p = PartyRoom()
    p.meta = room_meta({"name": "x", "dropPause": False, "duck": {"on": True, "db": 18}})
    r = PartyRoom.from_json(p.to_json(0, 0))
    assert r.meta == p.meta and not r.drop_pause
    # a hand-edited file can't carry a value the rules refuse
    r = PartyRoom.from_json({"meta": {"name": "x", "dropPause": "no", "duck": {"on": True, "db": 500}}})
    assert r.meta == {"name": "x", "duck": {"on": True, "db": 30}} and r.drop_pause


def test_a_shows_next_is_stamped_when_it_changes_and_only_then() -> None:
    """next_at (room.js healNext): when each show's next last changed.

    A list that keeps a show's next keeps its stamp (else moving another show over a stale next would make it look
    freshly picked).
    """
    M1 = "a" * 32
    p = PartyRoom()
    assert p.shows_edit("add", S1, E1, who="a", now=100) and p.next_at == {S1: 100}
    assert p.shows_edit("add", movie=M1, who="a", now=110) and p.next_at == {S1: 100}  # a movie has no next
    assert p.shows_edit("next", S1, E2, now=130) and p.next_at == {S1: 130}
    assert not p.shows_edit("next", S1, E2, now=140) and p.next_at == {S1: 130}
    assert p.shows_edit("set", who="b", shows=[{"series": S1, "next": E2}, {"series": S2, "next": E1}], now=150)
    assert p.next_at == {S1: 130, S2: 150}  # S1 kept, S2 new
    assert p.shows_edit("set", who="b", shows=[{"series": S1, "next": E1}, {"series": S2, "next": E1}], now=160)
    assert p.next_at == {S1: 160, S2: 150}
    assert p.shows_wire()[0] == {"series": S1, "next": E1, "by": "a", "nextAt": 160}
    q = PartyRoom.from_json(p.to_json(0, 1))
    assert q.shows == p.shows and q.next_at == {S1: 160, S2: 150}
    bad = PartyRoom.from_json({"shows": [{"series": S1, "next": E1, "by": "a", "nextAt": "x"}]})
    assert bad.shows_wire() == [{"series": S1, "next": E1, "by": "a", "nextAt": 0}]  # (a stamp a hand edit broke)


def test_a_rooms_emote_sets_are_plain_7tv_ids_and_anyone_sets_them() -> None:
    from watchparty.room.party import EMOTE_SETS_MAX, clean_emote_sets

    assert clean_emote_sets([" 01ABCdef ", "global", "global", "", "../x", "a/b", 7, "x" * 41]) == [
        "01ABCdef",
        "global",
    ]
    assert len(clean_emote_sets(["s%d" % i for i in range(9)])) == EMOTE_SETS_MAX
    assert clean_emote_sets("global") == []
    m = saved({"by": "alice", "created": 1}, "bob", {"emoteSets": ["abc"]})
    assert m["emoteSets"] == ["abc"]
    assert "emoteSets" not in saved(m, "bob", {"emoteSets": []})  # empty: the server's
    assert "emoteSets" not in room_meta({"emoteSets": ["no way"]})


def test_rooms_settings_are_their_own() -> None:
    """Two rooms: what one sets (its settings, its shows, who streams only) is never the other's."""
    a, b = PartyRoom(), PartyRoom()
    a.meta = saved(
        room_meta({"by": "alice", "created": 1}),
        "alice",
        {
            "name": "A",
            "dropPause": False,
            "duck": {"on": False, "db": 20},
            "emoteSets": ["abc"],
            "access": "list",
            "allowed": ["bob"],
        },
    )
    a.shows_edit("add", movie="a" * 32, who="alice")
    a.set_stream_only("bob", True)
    assert (b.meta, b.shows, b.stream_only, b.drop_pause) == ({}, [], set(), True)
    back = PartyRoom.from_json(a.to_json(1, 1))
    b.meta = saved(b.meta, "bob", {"name": "B", "dropPause": True})
    assert back.meta == a.meta and a.meta["dropPause"] is False and "dropPause" not in b.meta
    assert back.stream_only == {"bob"} and "duck" not in b.meta and "emoteSets" not in b.meta


def test_the_page_knows_how_long_the_list_can_get() -> None:
    """The page says the list is full (SHOWS_MAX): the server takes no more and answers nothing."""
    page = "".join(p.read_text(encoding="utf-8") for p in own_scripts())
    assert re.findall(r"\bSHOWS_MAX(?:: \w+)? = (\w+)", page) == [str(SHOWS_MAX)]
