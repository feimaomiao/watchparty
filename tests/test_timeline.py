"""The party room timeline as pure state (timeline.py): no sockets, no clock."""
import timeline as tlmod
from timeline import START_LEAD_MS, Timeline, clean_pos, clean_queue, clean_track

A, B, C = "a" * 32, "b" * 32, "c" * 32
ALICE, BOB = ("alice", "Ali"), ("bob", "Bob")
T0 = 1_700_000_000_000


def started(players=(), item=A, pos=0, **kw):
    t = Timeline()
    assert t.load(T0, set(players), ALICE, item, pos, **kw)
    return t


def test_inputs_are_checked():
    assert clean_pos(12.34567) == 12.346 and clean_pos(0) == 0.0
    for junk in (None, "3", True, -1, float("nan"), float("inf"), 1e7, 10 ** 400, []):
        assert clean_pos(junk) is None, junk
    assert clean_track(None) == (True, None) and clean_track(3) == (True, 3) and clean_track(-1) == (True, -1)
    for junk in (True, 1.5, "2", -2, 1000):
        assert clean_track(junk) == (False, None), junk
    assert clean_queue([A, "x", B.upper(), 7, B]) == [A, B] and clean_queue("nope") == []
    assert clean_queue([A] * 500) == [A] * tlmod.QUEUE_MAX
    assert tlmod.is_room("room:abc") and not tlmod.is_room("8b3c-guid") and not tlmod.is_room(None)


def test_a_load_nobody_else_is_playing_starts_at_once_a_moment_ahead():
    t = started(pos=30)
    assert (t.phase, t.pos, t.at, t.rev) == ("playing", 30.0, T0 + START_LEAD_MS, 2)
    assert (t.by, t.by_nick, t.why) == ("alice", "Ali", "load")
    assert t.position(T0) == 30.0                       # before `at`: not moving yet
    assert t.position(T0 + START_LEAD_MS + 1500) == 31.5


def test_a_start_waits_for_every_player_to_be_ready_for_this_rev():
    t = started({1, 2})
    assert t.phase == "starting"
    rev = t.rev
    assert not t.mark_ready(T0, {1, 2}, 1, rev - 1)    # an older rev's ready doesn't count
    assert not t.mark_ready(T0, {1, 2}, 1, rev)        # one of two
    assert t.phase == "starting"
    assert t.mark_ready(T0 + 900, {1, 2}, 2, rev)
    assert (t.phase, t.at, t.rev) == ("playing", T0 + 900 + START_LEAD_MS, rev + 1)


def test_someone_joining_during_a_start_is_waited_for_too():
    t = started({1})
    rev = t.rev
    assert not t.mark_ready(T0, {1, 2}, 1, rev)        # 2 joined meanwhile
    assert t.mark_ready(T0, {1, 2}, 2, rev) and t.phase == "playing"


def test_a_load_paused_settles_paused_once_everyone_is_ready():
    t = started({1}, pos=5, play=False)
    assert t.phase == "loading"
    assert t.mark_ready(T0, {1}, 1, t.rev) and (t.phase, t.pos) == ("paused", 5.0)


def test_pause_keeps_the_position_and_play_starts_again_through_the_gate():
    t = started()
    assert t.command(T0 + START_LEAD_MS + 10_000, set(), BOB, "pause")
    assert (t.phase, t.pos, t.by, t.why) == ("paused", 10.0, "bob", "pause")
    assert not t.command(T0, set(), BOB, "pause")       # already paused: nothing to send
    assert t.command(T0 + 60_000, {1}, ALICE, "play")
    assert (t.phase, t.pos) == ("starting", 10.0)
    assert t.mark_ready(T0 + 61_000, {1}, 1, t.rev)
    assert t.phase == "playing" and t.position(T0 + 61_000 + START_LEAD_MS + 2000) == 12.0
    assert not t.command(T0, {1}, ALICE, "play")        # already playing


def test_seeking_while_playing_lines_everyone_up_again_and_while_paused_just_moves():
    t = started({1})
    t.mark_ready(T0, {1}, 1, t.rev)
    assert t.command(T0 + 5000, {1}, BOB, "seek", 600)
    assert (t.phase, t.pos, t.why, t.pos_rev) == ("starting", 600.0, "seek", t.rev)
    t.command(T0, {1}, BOB, "pause")
    assert t.command(T0, {1}, BOB, "seek", 42) and (t.phase, t.pos) == ("paused", 42.0)
    assert not t.command(T0, {1}, BOB, "seek", -3) and not t.command(T0, {1}, BOB, "seek", "9")
    assert not t.command(T0, {1}, BOB, "jump", 9)


def test_a_seek_made_before_someone_elses_later_seek_is_dropped():
    t = started()
    seen = t.rev                                         # both saw this
    assert t.command(T0, set(), ALICE, "seek", 100, rev=seen)
    assert not t.command(T0, set(), BOB, "seek", 200, rev=seen)       # Bob's view predates Alice's seek
    assert t.pos == 100.0
    assert t.command(T0, set(), BOB, "seek", 200, rev=t.rev) and t.pos == 200.0
    t.command(T0, set(), BOB, "pause")                  # a pause doesn't make a seek stale
    assert t.command(T0, set(), ALICE, "seek", 300, rev=t.rev - 1) and t.pos == 300.0


def test_buffering_holds_the_room_with_no_time_cap_until_every_waiter_recovers():
    t = started({1, 2})
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    t.mark_ready(T0, {1, 2}, 2, t.rev)
    rev = t.rev
    assert t.wait(T0 + START_LEAD_MS + 4000, {1, 2}, 1, BOB, rev, True)
    assert (t.phase, t.pos, t.by, t.why) == ("waiting", 4.0, "bob", "buffering")
    assert not t.wait(T0, {1, 2}, 2, ALICE, rev, True)  # a second staller joins the wait quietly
    assert t.position(T0 + 3_600_000) == 4.0            # an hour later: still waiting, still at 4 s
    assert not t.wait(T0, {1, 2}, 1, BOB, t.rev, False)
    assert t.phase == "waiting"                          # 2 still buffering
    assert t.wait(T0, {1, 2}, 2, ALICE, t.rev, False)
    assert (t.phase, t.why) == ("starting", "resume")   # everyone lines up again before playing
    assert not t.wait(T0, {1, 2}, 1, BOB, t.rev - 1, True)   # a stall from an older rev: ignored


def test_a_player_leaving_stops_counting_for_the_gate_and_the_wait():
    t = started({1, 2})
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    assert t.leave(T0, {1}, 2) and t.phase == "playing"   # the one we waited for closed its tab
    t.wait(T0 + START_LEAD_MS, {1}, 1, ALICE, t.rev, True)
    assert t.leave(T0, set(), 1) and t.phase == "starting"  # the waiter left; nobody else to wait for
    assert not t.leave(T0, set(), 99)


def test_the_last_player_out_stops_the_clock_and_the_room_holds_its_place():
    t = started({1})
    t.mark_ready(T0, {1}, 1, t.rev)
    now = T0 + START_LEAD_MS + 10_000
    assert t.leave(now, set(), 1) and (t.phase, t.pos) == ("starting", 10.0)
    assert t.position(now + 3_600_000) == 10.0             # an hour later it hasn't moved
    assert not t.leave(now, set(), 2)                      # a chat page going: nothing more to do
    assert t.mark_ready(now + 3_600_000, {3}, 3, t.rev) and t.phase == "playing"   # the first one back
    assert t.position(t.at + 2000) == 12.0


def test_the_last_player_out_of_a_load_or_a_start_leaves_it_for_whoever_comes_back():
    t = started({1})
    assert not t.leave(T0, set(), 1) and t.phase == "starting"
    t = Timeline()
    t.load(T0, {1}, ALICE, A, play=False)
    assert not t.leave(T0, set(), 1) and t.phase == "loading"


def test_the_end_moves_on_to_the_queue_with_the_same_tracks_then_stops():
    t = started(audio=2, sub=5, queue=[A, B, "junk", C])
    assert t.queue == [B, C]                             # not the item itself
    rev = t.rev
    assert not t.ended(T0, set(), BOB, rev - 1)
    assert t.ended(T0, set(), BOB, rev)
    assert (t.item, t.pos, t.audio, t.sub, t.queue, t.why, t.phase) == (B, 0.0, 2, 5, [C], "next", "playing")
    assert not t.ended(T0, set(), ALICE, rev)            # the second tab's ended for the same rev
    t.ended(T0, set(), BOB, t.rev)
    assert t.item == C and t.ended(T0 + START_LEAD_MS + 1000, set(), BOB, t.rev)
    assert (t.phase, t.why, t.pos) == ("paused", "ended", 1.0)


def test_bad_frames_change_nothing():
    t = Timeline()
    assert not t.command(T0, set(), ALICE, "play")       # nothing loaded
    assert not t.load(T0, set(), ALICE, "not-an-id")
    assert not t.load(T0, set(), ALICE, A, pos=-1)
    assert not t.load(T0, set(), ALICE, A, audio="2")
    assert (t.phase, t.rev, t.item) == ("idle", 0, None)


def test_a_saved_timeline_comes_back_without_its_ready_or_waiting_sets():
    t = started({1, 2}, audio=1, queue=[B])
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    t.mark_ready(T0, {1, 2}, 2, t.rev)
    t.wait(T0 + START_LEAD_MS + 3000, {1, 2}, 1, BOB, t.rev, True)
    back = Timeline.from_json(t.to_json())
    assert (back.item, back.pos, back.audio, back.queue, back.rev) == (A, 3.0, 1, [B], t.rev)
    assert back.phase == "starting" and back.ready == set() and back.waiters == set()
    assert Timeline().to_json() is None
    for junk in (None, {}, {"item": "x", "phase": "paused"}, {"item": A, "phase": "flying"},
                 dict(t.wire(), rev="3"), dict(t.wire(), pos=-5)):
        assert Timeline.from_json(junk).phase == "idle", junk


def test_the_end_also_counts_while_the_room_waits_on_a_stall_at_the_end():
    t = started({1, 2}, queue=[B])
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    t.mark_ready(T0, {1, 2}, 2, t.rev)
    t.wait(T0 + START_LEAD_MS + 1000, {1, 2}, 2, BOB, t.rev, True)
    assert t.phase == "waiting"
    assert t.ended(T0, {1, 2}, ALICE, t.rev) and (t.item, t.why) == (B, "next")
    assert t.waiters == set()


def test_starting_an_item_keeps_the_queue_unless_one_is_given():
    t = started(queue=[B, C])
    assert t.load(T0, set(), ALICE, B) and t.queue == [C]          # B came off it as it started
    assert t.load(T0, set(), ALICE, A, queue=[C, B]) and t.queue == [C, B]

