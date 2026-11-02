"""A party room's own state as pure data (party.py): its shows, its meta, what it saves."""
from party import PartyRoom, clean_shows, edit_meta

S1, S2, E1, E2 = "1" * 32, "2" * 32, "e" * 32, "f" * 32


def test_the_rooms_shows_are_edited_without_touching_playback():
    p = PartyRoom()
    assert p.timeline.load(1, set(), ("alice", "Ali"), "a" * 32, 0)
    rev = p.timeline.rev
    assert p.shows_edit("add", S1, E1, who="alice") and p.shows == [{"series": S1, "next": E1, "by": "alice"}]
    assert not p.shows_edit("add", S1, E2)                       # already there
    assert p.shows_edit("add", S2, None, who="bob")              # Next Up not known (all watched): no start yet
    assert p.shows_edit("move", S2, index=0) and [x["series"] for x in p.shows] == [S2, S1]
    assert not p.shows_edit("move", S2, index=-5)                # already first
    assert p.shows_edit("next", S1, E2) and p.shows[1]["next"] == E2
    assert not p.shows_edit("next", S1, E2)                      # the room is already there
    assert not p.shows_edit("next", S1, "junk")
    assert p.shows_edit("remove", S2) and [x["series"] for x in p.shows] == [S1]
    assert not p.shows_edit("remove", S2)
    for bad in (("add", "nope"), ("jump", S1), ("move", S1)):
        assert not p.shows_edit(*bad)
    assert p.timeline.rev == rev                                  # nobody's player was told anything new


def test_edit_room_saves_the_whole_list_at_once_keeping_who_added_each():
    p = PartyRoom()
    p.shows_edit("add", S1, E1, who="alice")
    assert p.shows_edit("set", who="bob", shows=[{"series": S2, "next": E2}, {"series": S1, "next": E2}, {"series": "junk"}])
    assert p.shows == [{"series": S2, "next": E2, "by": "bob"}, {"series": S1, "next": E2, "by": "alice"}]
    assert not p.shows_edit("set", who="bob", shows=[{"series": S2, "next": E2}, {"series": S1, "next": E2}])   # no change
    assert p.shows_edit("set", who="bob", shows=[]) and p.shows == []
    assert not p.shows_edit("set", who="bob", shows="nope")
    assert clean_shows([{"series": S1}, {"series": S1}, {"series": "x"}, "junk"]) == [{"series": S1, "next": None, "by": ""}]


def test_what_a_room_saves_and_loads_back():
    p = PartyRoom()
    assert p.to_json(0, 0) is None                               # nothing to keep
    p.shows_edit("add", S1, E1, who="alice")
    back = PartyRoom.from_json(p.to_json(0, 7))
    assert back.shows == p.shows and back.timeline.item is None and back.meta == {}
    p.meta = {"name": "Kept", "by": "alice", "created": 1}
    assert p.timeline.load(1, set(), ("alice", "Ali"), "a" * 32, 12)
    back = PartyRoom.from_json(p.to_json(0, 7))
    assert back.kept and back.timeline.item == "a" * 32 and back.shows == p.shows
    # before 10-31 the shows were saved inside the timeline
    old = PartyRoom.from_json({"meta": {"name": "Old"}, "timeline": {"item": None, "phase": "idle", "shows": p.shows}})
    assert old.shows == p.shows and old.meta == {"name": "Old"}
    assert PartyRoom.from_json("junk").shows == [] and PartyRoom.from_json({"meta": 3, "timeline": 4}).meta == {}


def test_who_may_join_and_who_may_change_it():
    m = edit_meta({}, "alice", {"name": "Fridays", "access": "list", "allowed": ["bob", "bob", ""]}, 5)
    assert m == {"name": "Fridays", "by": "alice", "created": 5, "access": "list", "allowed": ["bob"]}
    assert edit_meta(m, "bob", {"access": "anyone"}, 9) == m     # only the creator opens it up
    assert "access" not in edit_meta(m, "alice", {"access": "anyone"}, 9)
    p = PartyRoom()
    p.meta = m
    assert p.lets_in("alice") and p.lets_in("bob") and not p.lets_in("carol")


def test_each_member_chooses_streaming_only_for_this_room_alone():
    p = PartyRoom()
    assert p.set_stream_only("bob", True) and p.stream_only == {"bob"}
    assert not p.set_stream_only("bob", True)                    # already
    assert not p.set_stream_only("alice", False)                 # she downloads already (the default)
    assert not p.set_stream_only("", True)
    back = PartyRoom.from_json(p.to_json(0, 7))                   # kept with the room, even a room with nothing else
    assert back.stream_only == {"bob"} and "alice" not in back.stream_only
    assert p.set_stream_only("bob", False) and p.to_json(0, 0) is None
    assert PartyRoom.from_json({"streamOnly": ["bob", "bob", 3, ""]}).stream_only == {"bob"}
    assert PartyRoom.from_json({"streamOnly": "bob"}).stream_only == set()


def test_movies_go_on_the_rooms_list_beside_shows():
    # 2026-11-02: a movie listed is downloaded ahead in pieces by every browser (web/local-copy-roll.js)
    M1, M2 = "a" * 32, "b" * 32
    p = PartyRoom()
    assert p.shows_edit("add", S1, E1, who="alice")
    assert p.shows_edit("add", movie=M1, who="bob") and p.shows[-1] == {"movie": M1, "by": "bob"}
    assert not p.shows_edit("add", movie=M1)                    # already there
    assert not p.shows_edit("next", movie=M1, next_ep=E2)       # a movie has no next episode
    assert p.shows_edit("move", movie=M1, index=0) and [x.get("movie") or x["series"] for x in p.shows] == [M1, S1]
    assert p.shows_edit("remove", movie=M1) and p.shows == [{"series": S1, "next": E1, "by": "alice"}]
    assert not p.shows_edit("add", movie="junk")
    # Edit room's Save: movies and shows together, each keeping who listed it
    p.shows_edit("add", movie=M2, who="cara")
    assert p.shows_edit("set", who="dan", shows=[{"movie": M2}, {"series": S1, "next": E1}, {"movie": M1}, {"movie": M2}])
    assert p.shows == [{"movie": M2, "by": "cara"}, {"series": S1, "next": E1, "by": "alice"}, {"movie": M1, "by": "dan"}]
    # saved and read back
    q = PartyRoom.from_json(p.to_json(0, 1))
    assert q.shows == p.shows
    assert clean_shows([{"series": S1, "movie": M1, "next": E1}]) == [{"series": S1, "next": E1, "by": ""}]   # a show wins
