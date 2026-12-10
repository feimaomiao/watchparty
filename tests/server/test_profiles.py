import json
import os
import tempfile
from watchparty import profiles as p


def _path(d):
    return os.path.join(d, "profiles.json")


def test_round_trip_nick_and_color():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        assert s.get("alice") == {"nick": "", "color": ""}
        s.set_nick("alice", "Ali")
        s.set_color("alice", "#7fd1c0")
        again = p.ProfileStore(_path(d)).load()
        assert again.get("alice") == {"nick": "Ali", "color": "#7fd1c0"}


def test_empty_values_clear_the_entry():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        s.set_nick("alice", "Ali")
        s.set_nick("alice", "")
        assert p.ProfileStore(_path(d)).load().get("alice")["nick"] == ""


def test_missing_file_is_not_an_error():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        assert s.profiles == {} and s.recovered == "" and s.last_error == ""


def test_unparseable_file_is_quarantined_and_store_starts_empty():
    # profiles.json is machine-owned: refusing to write would disable persistence forever,
    # so a corrupt file is moved aside (forensics kept) rather than left in place.
    with tempfile.TemporaryDirectory() as d:
        with open(_path(d), "w") as f:
            f.write("{not json")
        s = p.ProfileStore(_path(d)).load()
        assert s.profiles == {}
        assert s.recovered.endswith("profiles.json.bad")
        assert os.path.exists(_path(d) + ".bad")
        s.set_nick("alice", "Ali")  # persistence still works afterwards
        assert p.ProfileStore(_path(d)).load().get("alice")["nick"] == "Ali"


def test_malformed_entries_are_dropped_and_good_ones_survive():
    with tempfile.TemporaryDirectory() as d:
        with open(_path(d), "w") as f:
            json.dump(
                {
                    "version": 1,
                    "profiles": {
                        "alice": {"nick": "Ali", "color": "#7fd1c0", "seen": 10},
                        "bob": {"nick": 5, "color": "", "seen": 10},  # nick not a string
                        "carol": {"nick": "C", "color": "red", "seen": 10},  # color not #rrggbb
                        "dave": "nope",  # not a dict
                        "": {"nick": "X", "color": "", "seen": 10},  # empty username
                    },
                },
                f,
            )
        s = p.ProfileStore(_path(d)).load()
        assert list(s.profiles) == ["alice"]
        assert s.dropped == 4


def test_eviction_drops_the_least_recently_seen():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        for i in range(p.LIMIT):
            s.set_nick("u%d" % i, "n%d" % i)
            s.profiles["u%d" % i]["seen"] = i  # u0 is the oldest
        s.set_nick("newcomer", "New")
        assert len(s.profiles) == p.LIMIT
        assert "u0" not in s.profiles and "newcomer" in s.profiles


def test_touch_does_not_write_but_flush_does():
    # A reconnect storm calls touch() repeatedly; none of those may become a disk write.
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        s.touch("alice")
        s.touch("alice")
        assert not os.path.exists(_path(d))
        s.flush()
        assert json.load(open(_path(d)))["profiles"]["alice"]["seen"] > 0


def test_save_leaves_no_tmp_file_behind():
    with tempfile.TemporaryDirectory() as d:
        p.ProfileStore(_path(d)).load().set_nick("alice", "Ali")
        assert sorted(os.listdir(d)) == ["profiles.json"]


def test_memory_only_store_never_writes():
    s = p.ProfileStore(None).load()
    s.set_nick("alice", "Ali")
    assert s.get("alice")["nick"] == "Ali"  # works in RAM, writes nowhere


def test_has_is_false_for_unknown_user_and_for_a_touch_only_record():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        assert s.has("alice", "nick") is False
        assert s.has("alice", "color") is False
        s.touch("alice")  # creates a record, but sets neither field
        assert s.has("alice", "nick") is False
        assert s.has("alice", "color") is False


def test_has_is_true_after_set_nick_even_when_reset_to_empty():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        s.set_nick("alice", "Ali")
        assert s.has("alice", "nick") is True
        s.set_nick("alice", "")  # a deliberate reset is still a known field, not "unset"
        assert s.has("alice", "nick") is True


def test_reset_to_empty_survives_a_reload():
    with tempfile.TemporaryDirectory() as d:
        p.ProfileStore(_path(d)).load().set_nick("alice", "")
        again = p.ProfileStore(_path(d)).load()
        assert again.has("alice", "nick") is True
        assert again.get("alice")["nick"] == ""


def test_a_field_never_written_stays_absent_across_a_reload():
    # A record whose stored nick is present but whose color was never set round-trips
    # with color still absent -- not manufactured into an empty string that a naive
    # emptiness check would mistake for "this user's color was reset".
    with tempfile.TemporaryDirectory() as d:
        with open(_path(d), "w") as f:
            json.dump(
                {
                    "version": 1,
                    "profiles": {
                        "alice": {"nick": "Ali", "seen": 10},  # no "color" key at all
                    },
                },
                f,
            )
        s = p.ProfileStore(_path(d)).load()
        assert s.has("alice", "nick") is True
        assert s.has("alice", "color") is False
        assert s.get("alice") == {"nick": "Ali", "color": ""}


def test_unwritable_path_records_an_error_instead_of_raising():
    with tempfile.TemporaryDirectory() as d:
        bad = os.path.join(d, "nope")
        open(bad, "w").close()  # a FILE where a DIRECTORY is needed
        s = p.ProfileStore(os.path.join(bad, "profiles.json")).load()
        s.set_nick("alice", "Ali")  # must not raise
        assert s.last_error and s.get("alice")["nick"] == "Ali"


def test_setting_the_same_value_again_does_not_write():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        s.set_nick("alice", "Ali")
        s.set_color("alice", "#7fd1c0")
        os.remove(_path(d))
        s.set_nick("alice", "Ali")
        s.set_color("alice", "#7fd1c0")
        assert not os.path.exists(_path(d))


def test_a_lone_surrogate_is_saved_as_its_escape_and_loads_back():
    # Defence in depth behind the server's input cleaning: a lone surrogate can't be written as
    # UTF-8, and that used to escape save() as UnicodeEncodeError -- on every save after it.
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        s.set_nick("alice", "Ali")
        s.set_nick("bob", "B" + chr(0xD83D))
        assert s.last_error == ""
        again = p.ProfileStore(_path(d)).load()
        assert again.get("alice")["nick"] == "Ali" and again.get("bob")["nick"] == "B" + chr(0xD83D)


def test_streaming_only_is_kept_per_account_and_unset_until_chosen():
    with tempfile.TemporaryDirectory() as d:
        s = p.ProfileStore(_path(d)).load()
        assert s.stream_only("alice") is None  # never chosen: a browser may seed it
        s.set_nick("alice", "Ali")
        assert s.stream_only("alice") is None
        s.set_stream_only("alice", True)
        again = p.ProfileStore(_path(d)).load()
        assert again.stream_only("alice") is True and again.get("alice")["nick"] == "Ali"
        again.set_stream_only("alice", False)
        assert p.ProfileStore(_path(d)).load().stream_only("alice") is False
        with open(_path(d), "w") as f:
            json.dump({"profiles": {"bob": {"seen": 1, "streamOnly": "yes"}}}, f)
        assert p.ProfileStore(_path(d)).load().stream_only("bob") is None  # malformed: dropped
