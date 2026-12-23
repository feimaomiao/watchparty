"""The party room timeline as pure state (timeline.py): no sockets, no clock."""

from __future__ import annotations

from typing import TYPE_CHECKING

from watchparty.room import timeline as tlmod
from watchparty.room.timeline import START_LEAD_MS, Timeline, clean_pos, clean_queue, clean_track

if TYPE_CHECKING:
    from watchparty.room.timeline import Players, TimelineWire
    from watchparty.wire import Play

A, B, C = "a" * 32, "b" * 32, "c" * 32
ALICE, BOB = ("alice", "Ali"), ("bob", "Bob")
T0 = 1_700_000_000_000


def started(
    players: Players = (),
    item: str = A,
    pos: int = 0,
    audio: int | None = None,
    sub: int | None = None,
    queue: list[str] | None = None,
    play: bool = True,
) -> Timeline:
    t = Timeline()
    assert t.load(T0, set(players), ALICE, item, pos, audio, sub, queue, play)
    return t


def to_save(t: Timeline, now: int | None = None) -> TimelineWire:
    """What history.json keeps of a timeline with something loaded."""
    d = t.to_json(now)
    assert d is not None
    return d


def test_inputs_are_checked() -> None:
    assert clean_pos(12.34567) == 12.346 and clean_pos(0) == 0.0
    for junk in (None, "3", True, -1, float("nan"), float("inf"), 1e7, 10**400, []):
        assert clean_pos(junk) is None, junk
    assert clean_track(None) == (True, None) and clean_track(3) == (True, 3) and clean_track(-1) == (True, -1)
    for junk in (True, 1.5, "2", -2, 1000):
        assert clean_track(junk) == (False, None), junk
    assert clean_queue([A, "x", B.upper(), 7, B]) == [A, B] and clean_queue("nope") == []
    assert clean_queue([A] * 500) == [A] * tlmod.QUEUE_MAX
    assert tlmod.is_room("room:abc123") and not tlmod.is_room("8b3c-guid") and not tlmod.is_room(None)
    assert not tlmod.is_room("room:abc") and not tlmod.is_room("room:ABC123") and not tlmod.is_room("room:abc/123")


def test_a_load_nobody_else_is_playing_starts_at_once_a_moment_ahead() -> None:
    t = started(pos=30)
    assert (t.phase, t.pos, t.at, t.rev) == ("playing", 30.0, T0 + START_LEAD_MS, 2)
    assert (t.by, t.by_nick, t.why) == ("alice", "Ali", "load")
    assert t.position(T0) == 30.0  # before `at`: not moving yet
    assert t.position(T0 + START_LEAD_MS + 1500) == 31.5


def test_a_start_waits_for_every_player_to_be_ready_for_this_rev() -> None:
    t = started({1, 2})
    assert t.phase == "starting"
    rev = t.rev
    assert not t.mark_ready(T0, {1, 2}, 1, rev - 1)  # an older rev's ready doesn't count
    assert not t.mark_ready(T0, {1, 2}, 1, rev)  # one of two
    assert t.phase == "starting"
    assert t.mark_ready(T0 + 900, {1, 2}, 2, rev)
    assert (t.phase, t.at, t.rev) == ("playing", T0 + 900 + START_LEAD_MS, rev + 1)


def test_someone_joining_during_a_start_is_waited_for_too() -> None:
    t = started({1})
    rev = t.rev
    assert not t.mark_ready(T0, {1, 2}, 1, rev)  # 2 joined meanwhile
    assert t.mark_ready(T0, {1, 2}, 2, rev) and t.phase == "playing"


def test_a_load_paused_settles_paused_once_everyone_is_ready() -> None:
    t = started({1}, pos=5, play=False)
    assert t.phase == "loading"
    assert t.mark_ready(T0, {1}, 1, t.rev) and (t.phase, t.pos) == ("paused", 5.0)


def test_pause_keeps_the_position_and_play_starts_again_through_the_gate() -> None:
    t = started()
    assert t.command(T0 + START_LEAD_MS + 10_000, set(), BOB, "pause")
    assert (t.phase, t.pos, t.by, t.why) == ("paused", 10.0, "bob", "pause")
    assert not t.command(T0, set(), BOB, "pause")  # already paused: nothing to send
    assert t.command(T0 + 60_000, {1}, ALICE, "play")
    assert (t.phase, t.pos) == ("starting", 10.0)
    assert t.mark_ready(T0 + 61_000, {1}, 1, t.rev)
    assert t.phase == "playing" and t.position(T0 + 61_000 + START_LEAD_MS + 2000) == 12.0
    assert not t.command(T0, {1}, ALICE, "play")  # already playing


def test_seeking_while_playing_lines_everyone_up_again_and_while_paused_just_moves() -> None:
    t = started({1})
    t.mark_ready(T0, {1}, 1, t.rev)
    assert t.command(T0 + 5000, {1}, BOB, "seek", 600)
    assert (t.phase, t.pos, t.why, t.pos_rev) == ("starting", 600.0, "seek", t.rev)
    t.command(T0, {1}, BOB, "pause")
    assert t.command(T0, {1}, BOB, "seek", 42) and (t.phase, t.pos) == ("paused", 42.0)
    assert not t.command(T0, {1}, BOB, "seek", -3) and not t.command(T0, {1}, BOB, "seek", "9")
    assert not t.command(T0, {1}, BOB, "jump", 9)


def test_a_seek_made_before_someone_elses_later_seek_is_dropped() -> None:
    t = started()
    seen = t.rev  # both saw this
    assert t.command(T0, set(), ALICE, "seek", 100, rev=seen)
    assert not t.command(T0, set(), BOB, "seek", 200, rev=seen)  # Bob's view predates Alice's seek
    assert t.pos == 100.0
    assert t.command(T0, set(), BOB, "seek", 200, rev=t.rev) and t.pos == 200.0
    t.command(T0, set(), BOB, "pause")  # a pause doesn't make a seek stale
    assert t.command(T0, set(), ALICE, "seek", 300, rev=t.rev - 1) and t.pos == 300.0


def test_buffering_holds_the_room_with_no_time_cap_until_every_waiter_recovers() -> None:
    t = started({1, 2})
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    t.mark_ready(T0, {1, 2}, 2, t.rev)
    rev = t.rev
    assert t.wait(T0 + START_LEAD_MS + 4000, {1, 2}, 1, BOB, rev, True)
    assert (t.phase, t.pos, t.by, t.why) == ("waiting", 4.0, "bob", "buffering")
    assert not t.wait(T0, {1, 2}, 2, ALICE, rev, True)  # a second staller joins the wait quietly
    assert t.position(T0 + 3_600_000) == 4.0  # an hour later: still waiting, still at 4 s
    assert not t.wait(T0, {1, 2}, 1, BOB, t.rev, False)
    assert t.phase == "waiting"  # 2 still buffering
    assert t.wait(T0, {1, 2}, 2, ALICE, t.rev, False)
    assert (t.phase, t.why) == ("starting", "resume")  # everyone lines up again before playing
    assert not t.wait(T0, {1, 2}, 1, BOB, t.rev - 1, True)  # a stall from an older rev: ignored


def test_a_player_leaving_stops_counting_for_the_gate_and_the_wait() -> None:
    t = started({1, 2})
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    assert t.leave(T0, {1}, 2) and t.phase == "playing"  # the one we waited for closed its tab
    t.wait(T0 + START_LEAD_MS, {1}, 1, ALICE, t.rev, True)
    assert t.leave(T0, set(), 1) and t.phase == "starting"  # the waiter left; nobody else to wait for
    assert not t.leave(T0, set(), 99)


def test_the_last_player_out_stops_the_clock_and_the_room_holds_its_place() -> None:
    t = started({1})
    t.mark_ready(T0, {1}, 1, t.rev)
    now = T0 + START_LEAD_MS + 10_000
    assert t.leave(now, set(), 1) and (t.phase, t.pos) == ("starting", 10.0)
    assert t.position(now + 3_600_000) == 10.0  # an hour later it hasn't moved
    assert not t.leave(now, set(), 2)  # a chat page going: nothing more to do
    assert t.mark_ready(now + 3_600_000, {3}, 3, t.rev) and t.phase == "playing"  # the first one back
    assert t.position(t.at + 2000) == 12.0


def test_the_last_player_out_of_a_load_or_a_start_leaves_it_for_whoever_comes_back() -> None:
    t = started({1})
    assert not t.leave(T0, set(), 1) and t.phase == "starting"
    t = Timeline()
    t.load(T0, {1}, ALICE, A, play=False)
    assert not t.leave(T0, set(), 1) and t.phase == "loading"


def test_the_end_moves_on_to_the_queue_with_the_same_tracks_then_stops() -> None:
    t = started(audio=2, sub=5, queue=[A, B, "junk", C])
    assert t.queue == [B, C]  # not the item itself
    rev = t.rev
    assert not t.ended(T0, set(), BOB, rev - 1)
    assert t.ended(T0, set(), BOB, rev)
    assert (t.item, t.pos, t.audio, t.sub, t.queue, t.why, t.phase) == (B, 0.0, 2, 5, [C], "next", "playing")
    assert not t.ended(T0, set(), ALICE, rev)  # the second tab's ended for the same rev
    t.ended(T0, set(), BOB, t.rev)
    assert t.item == C and t.ended(T0 + START_LEAD_MS + 1000, set(), BOB, t.rev)
    assert (t.phase, t.why, t.pos) == ("paused", "ended", 1.0)


def test_bad_frames_change_nothing() -> None:
    t = Timeline()
    assert not t.command(T0, set(), ALICE, "play")  # nothing loaded
    assert not t.load(T0, set(), ALICE, "not-an-id")
    assert not t.load(T0, set(), ALICE, A, pos=-1)
    assert not t.load(T0, set(), ALICE, A, audio="2")
    assert (t.phase, t.rev, t.item) == ("idle", 0, None)


def test_a_saved_timeline_comes_back_without_its_ready_or_waiting_sets() -> None:
    t = started({1, 2}, audio=1, queue=[B])
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    t.mark_ready(T0, {1, 2}, 2, t.rev)
    t.wait(T0 + START_LEAD_MS + 3000, {1, 2}, 1, BOB, t.rev, True)
    back = Timeline.from_json(t.to_json())
    assert (back.item, back.pos, back.audio, back.queue, back.rev) == (A, 3.0, 1, [B], t.rev)
    assert back.phase == "starting" and back.ready == set() and back.waiters == set()
    assert Timeline().to_json() is None
    for junk in (
        None,
        {},
        {"item": "x", "phase": "paused"},
        {"item": A, "phase": "flying"},
        dict(t.wire(), rev="3"),
        dict(t.wire(), pos=-5),
    ):
        assert Timeline.from_json(junk).phase == "idle", junk


def test_the_end_also_counts_while_the_room_waits_on_a_stall_at_the_end() -> None:
    t = started({1, 2}, queue=[B])
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    t.mark_ready(T0, {1, 2}, 2, t.rev)
    t.wait(T0 + START_LEAD_MS + 1000, {1, 2}, 2, BOB, t.rev, True)
    assert t.phase == "waiting"
    assert t.ended(T0, {1, 2}, ALICE, t.rev) and (t.item, t.why) == (B, "next")
    assert t.waiters == set()


def test_starting_an_item_keeps_the_queue_unless_one_is_given() -> None:
    t = started(queue=[B, C])
    assert t.load(T0, set(), ALICE, B) and t.queue == [C]  # B came off it as it started
    assert t.load(T0, set(), ALICE, A, queue=[C, B]) and t.queue == [C, B]


# ---- a viewer who dropped (spec 2026-11-06 A) ----
BOB_GONE = {1, 3}  # alice's socket and a third viewer's: bob's (2) has gone


def dropped(players: tuple[int, int, int] = (1, 2, 3), pos: int = 60) -> Timeline:
    """Playing with bob's socket 2 about to go."""
    t = started(pos=pos)
    assert t.phase == "playing"
    assert t.leave(T0 + 1250, BOB_GONE, 2, BOB)
    return t


def test_a_drop_holds_the_room_where_it_had_reached() -> None:
    t = dropped()
    assert (t.phase, t.why, t.by, t.by_nick) == ("waiting", "dropped", "bob", "Bob")
    assert t.pos == 61.0 and t.waiters == {"drop:bob"}
    assert t.wire()["phase"] == "waiting"


def test_a_drop_while_starting_holds_too_and_forgets_who_was_ready() -> None:
    t = started({1, 2}, pos=30)
    assert t.phase == "starting"
    t.mark_ready(T0, {1, 2}, 1, t.rev)
    assert t.leave(T0, {1}, 2, BOB)
    assert (t.phase, t.pos, t.ready) == ("waiting", 30.0, set())


def test_a_drop_while_loading_paused_or_idle_changes_nothing() -> None:
    t = started({1, 2}, play=False)
    assert t.phase == "loading"
    rev = t.rev
    assert not t.leave(T0, {1, 2}, 3, BOB) and t.phase == "loading" and t.rev == rev
    t = started()
    t.command(T0, set(), ALICE, "pause")
    rev = t.rev
    assert not t.leave(T0, {1}, 2, BOB) and t.phase == "paused" and t.rev == rev and not t.waiters
    t = Timeline()
    assert not t.leave(T0, {1}, 2, BOB) and t.phase == "idle" and not t.waiters


def test_the_last_player_out_is_no_drop() -> None:
    t = started()
    assert t.leave(T0 + 1250, set(), 2, BOB)
    assert (t.phase, t.why, t.pos, t.waiters) == ("starting", "resume", 1.0, set())


def test_coming_back_clears_the_drop_and_the_gate_waits_for_everyone() -> None:
    t = dropped()
    assert not t.back(T0 + 2000, {1, 3}, "alice")  # someone else's return: no such waiter
    assert t.back(T0 + 2000, {1, 3, 4}, "bob")
    assert (t.phase, t.why, t.waiters) == ("starting", "resume", set())
    assert t.pos == 61.0
    rev = t.rev
    assert not t.mark_ready(T0 + 2100, {1, 3, 4}, 1, rev) and not t.mark_ready(T0 + 2100, {1, 3, 4}, 3, rev)
    assert t.phase == "starting"  # bob's new socket isn't ready yet
    assert t.mark_ready(T0 + 2200, {1, 3, 4}, 4, rev)
    assert t.phase == "playing" and t.at == T0 + 2200 + START_LEAD_MS


def test_coming_back_after_someone_released_it_changes_nothing() -> None:
    t = dropped()
    assert t.command(T0 + 2000, BOB_GONE, ALICE, "play")  # Keep watching
    assert (t.phase, t.why, t.waiters) == ("starting", "play", set())
    t.mark_ready(T0 + 2000, BOB_GONE, 1, t.rev)
    t.mark_ready(T0 + 2000, BOB_GONE, 3, t.rev)
    assert t.phase == "playing"
    rev = t.rev
    assert not t.back(T0 + 3000, {1, 3, 4}, "bob")
    assert t.phase == "playing" and t.rev == rev


def test_pause_ends_a_drops_hold_too() -> None:
    t = dropped()
    assert t.command(T0 + 2000, BOB_GONE, ALICE, "pause")
    assert (t.phase, t.waiters) == ("paused", set())


def test_a_seek_moves_a_held_room_and_the_room_stays_held() -> None:
    # Skip Intro or an arrow key is no decision to go on without them: only play is
    t = dropped()
    rev = t.rev
    assert t.command(T0 + 2000, BOB_GONE, ALICE, "seek", pos=10, rev=rev)
    assert (t.phase, t.why, t.pos, t.by, t.waiters) == ("waiting", "dropped", 10.0, "bob", {"drop:bob"})
    assert t.rev > rev and t.pos_rev == t.rev
    assert t.back(T0 + 3000, {1, 2, 3}, "bob") and (t.phase, t.pos) == ("starting", 10.0)


def test_the_drops_on_hold_can_be_named() -> None:
    t = dropped()
    assert t.dropped_users() == ["bob"]
    assert t.command(T0 + 2000, BOB_GONE, ALICE, "play") and t.dropped_users() == []


def test_two_viewers_dropping_hold_until_both_are_back() -> None:
    t = dropped()
    rev = t.rev
    assert t.leave(T0 + 2000, {1}, 3, ("cara", "Car"))
    assert (t.phase, t.by, t.by_nick, t.waiters) == ("waiting", "cara", "Car", {"drop:bob", "drop:cara"})
    assert t.pos == 61.0 and t.rev == rev + 1
    assert t.back(T0 + 3000, {1, 5}, "cara")
    assert (t.phase, t.why, t.by, t.waiters) == ("waiting", "dropped", "bob", {"drop:bob"})  # who's left is who's shown
    assert t.back(T0 + 4000, {1, 5, 6}, "bob")
    assert (t.phase, t.why) == ("starting", "resume")


def test_two_viewers_dropping_one_press_of_play_releases_both() -> None:
    t = dropped()
    t.leave(T0 + 2000, {1}, 3, ("cara", "Car"))
    assert t.command(T0 + 2100, {1}, ALICE, "play")
    assert (t.phase, t.waiters) == ("starting", set())
    assert t.mark_ready(T0 + 2200, {1}, 1, t.rev)
    assert t.phase == "playing"  # alice alone: nobody else to wait for


def test_a_drop_takes_over_a_buffering_wait_and_outlasts_it() -> None:
    t = started({1, 2, 3}, pos=0)
    for k in (1, 2, 3):
        t.mark_ready(T0, {1, 2, 3}, k, t.rev)
    assert t.wait(T0 + 2250, {1, 2, 3}, 1, ALICE, t.rev, True)
    assert (t.why, t.waiters) == ("buffering", {1})
    assert t.leave(T0 + 2300, {1, 3}, 2, BOB)
    assert (t.phase, t.why, t.by, t.waiters) == ("waiting", "dropped", "bob", {1, "drop:bob"})
    assert not t.wait(T0 + 2400, {1, 3}, 1, ALICE, t.rev, False)  # alice caught up: bob still holds it
    assert (t.phase, t.why, t.waiters) == ("waiting", "dropped", {"drop:bob"})


def test_the_staller_dropping_swaps_their_waiter_for_the_drop() -> None:
    t = started({1, 2}, pos=0)
    for k in (1, 2):
        t.mark_ready(T0, {1, 2}, k, t.rev)
    assert t.wait(T0 + 2250, {1, 2}, 2, BOB, t.rev, True)
    assert t.leave(T0 + 2300, {1}, 2, BOB)
    assert (t.phase, t.why, t.waiters) == ("waiting", "dropped", {"drop:bob"})


def test_a_buffering_waiter_left_after_a_drop_comes_back() -> None:
    t = dropped()
    assert not t.wait(T0 + 2000, BOB_GONE, 1, ALICE, t.rev, True)  # alice stalls behind the hold
    assert t.back(T0 + 2100, {1, 3, 4}, "bob")
    assert (t.phase, t.why, t.waiters) == ("waiting", "buffering", {1})  # the room still waits, for buffering now
    assert t.wait(T0 + 2200, {1, 3, 4}, 1, ALICE, t.rev, False)
    assert t.phase == "starting"


def test_the_last_player_out_ends_a_drops_hold() -> None:
    t = dropped()
    assert not t.leave(T0 + 2000, {3}, 1)  # alice goes (not a drop): bob still holds it
    assert t.phase == "waiting"
    assert t.leave(T0 + 3000, set(), 3)
    assert (t.phase, t.waiters) == ("starting", set())


def test_a_page_that_gave_up_or_a_socket_leaving_normally_holds_nothing() -> None:
    t = started(pos=60)
    assert not t.leave(T0 + 1250, {1}, 2)  # no `dropped`: hub.py says it wasn't one
    assert t.phase == "playing"


def test_a_saved_hold_comes_back_lined_up_with_nobody_waited_for() -> None:
    t = dropped()
    saved = to_save(t, T0 + 5000)
    assert (saved["phase"], saved["pos"], saved["why"]) == ("waiting", 61.0, "dropped")
    r = Timeline.from_json(saved)
    assert (r.phase, r.pos, r.waiters) == ("starting", 61.0, set())
    assert not r.back(T0, {1}, "bob")


# ---- up next (spec 2026-11-06, B): the room moves on at an item position, unless someone cancels ----
def credits(queue: tuple[str, ...] = (B, C), pos: int = 100, audio: int = 2, sub: int = 3) -> Timeline:
    """Playing item A at `pos` from T0 on (the start lead over), with something queued."""
    t = started(pos=pos, queue=list(queue), audio=audio, sub=sub)
    assert t.phase == "playing"
    return t


AT = T0 + START_LEAD_MS  # credits() is at `pos` here
NOBODY: set[int] = set()


def test_arm_stores_the_value_keeps_the_rev_and_later_arms_change_nothing() -> None:
    t = credits()
    rev = t.rev
    assert t.up_next(AT, NOBODY, ALICE, "arm", A, rev, 115.5)
    assert (t.next_at, t.rev, t.phase) == (115.5, rev, "playing")
    assert t.wire()["nextAt"] == 115.5 and t.wire()["stay"] == ""
    assert not t.up_next(AT, NOBODY, BOB, "arm", A, rev, 120)  # one number for both screens
    assert t.next_at == 115.5


def test_arm_keeps_a_ready_or_ended_already_in_flight_good() -> None:
    t = credits()
    rev = t.rev
    assert t.up_next(AT, NOBODY, ALICE, "arm", A, rev, 200)
    assert t.ended(AT + 1000, NOBODY, ALICE, rev) and t.item == B  # named the rev before the arm


def test_arm_is_refused_paused_for_another_item_stale_or_with_nothing_queued() -> None:
    t = credits()
    rev = t.rev
    assert not t.up_next(AT, NOBODY, ALICE, "arm", B, rev, 115)
    assert not t.up_next(AT, NOBODY, ALICE, "arm", None, rev, 115)
    assert not t.up_next(AT, NOBODY, ALICE, "arm", A, "1", 115) and not t.up_next(
        AT, NOBODY, ALICE, "arm", A, True, 115
    )
    assert not t.up_next(AT, NOBODY, ALICE, "arm", A, rev, "soon")
    assert not t.up_next(AT, NOBODY, ALICE, "jump", A, rev, 115)
    t.command(AT, NOBODY, BOB, "seek", 50)  # a seek came first: that arm is stale
    assert not t.up_next(AT, NOBODY, ALICE, "arm", A, rev, 115)
    t.command(AT, NOBODY, BOB, "pause")
    assert not t.up_next(AT, NOBODY, ALICE, "arm", A, t.rev, 115)
    assert t.next_at is None
    empty = credits(queue=())
    assert not empty.up_next(AT, NOBODY, ALICE, "arm", A, empty.rev, 115) and empty.next_at is None
    idle = Timeline()
    assert not idle.up_next(T0, NOBODY, ALICE, "arm", None, 0, 115)
    assert not idle.up_next(T0, NOBODY, ALICE, "go", None, 0)


def test_auto_waits_for_the_deadline_and_keeps_the_tracks() -> None:
    t = credits()
    rev = t.rev
    t.up_next(AT, NOBODY, ALICE, "arm", A, rev, 110)
    assert not t.up_next(AT + 8900, NOBODY, ALICE, "auto", A, rev)  # 108.9: more than the slack early
    assert t.item == A and t.next_at == 110
    assert t.up_next(AT + 9000, NOBODY, BOB, "auto", A, rev)  # 109: within the slack
    assert (t.item, t.why, t.queue, t.audio, t.sub, t.pos) == (B, "next", [C], 2, 3, 0.0)
    assert (t.next_at, t.stay) == (None, "")


def test_two_autos_advance_once_and_a_late_ended_for_the_old_rev_is_refused() -> None:
    t = credits()
    rev = t.rev
    t.up_next(AT, NOBODY, ALICE, "arm", A, rev, 110)
    assert t.up_next(AT + 10_000, NOBODY, ALICE, "auto", A, rev)
    assert not t.up_next(AT + 10_000, NOBODY, BOB, "auto", A, rev)
    assert not t.ended(AT + 10_000, NOBODY, BOB, rev)
    assert (t.item, t.queue) == (B, [C])


def test_auto_needs_an_armed_room_and_it_holds_while_paused() -> None:
    t = credits()
    rev = t.rev
    assert not t.up_next(AT + 99_000, NOBODY, ALICE, "auto", A, rev)  # never armed
    t.up_next(AT, NOBODY, ALICE, "arm", A, rev, 110)
    t.command(AT + 2000, NOBODY, BOB, "pause")
    assert not t.up_next(AT + 99_000, NOBODY, ALICE, "auto", A, t.rev)  # paused: the position stopped too
    assert t.next_at == 110 and t.item == A
    t.command(AT + 99_000, NOBODY, BOB, "play")  # (nobody to wait for: playing at once)
    assert not t.up_next(AT + 99_000 + START_LEAD_MS, NOBODY, ALICE, "auto", A, t.rev)
    assert t.up_next(AT + 99_000 + START_LEAD_MS + 7000, NOBODY, ALICE, "auto", A, t.rev)


def test_auto_goes_past_someone_buffering_but_never_past_someone_who_dropped() -> None:
    t = started({1, 2, 3}, pos=100, queue=[B])
    for k in (1, 2, 3):
        t.mark_ready(T0, {1, 2, 3}, k, t.rev)
    t.up_next(AT, {1, 2, 3}, ALICE, "arm", A, t.rev, 100.5)
    assert t.wait(AT + 1000, {1, 2, 3}, 2, BOB, t.rev, True)  # stuck at the deadline: looks like buffering
    assert t.phase == "waiting"
    t2 = started({1, 2, 3}, pos=100, queue=[B])
    for k in (1, 2, 3):
        t2.mark_ready(T0, {1, 2, 3}, k, t2.rev)
    t2.up_next(AT, {1, 2, 3}, ALICE, "arm", A, t2.rev, 100.5)
    assert t2.leave(AT + 1000, {1, 2}, 3, BOB) and t2.why == "dropped"  # bob's connection went
    assert not t2.up_next(AT + 60_000, {1, 2}, ALICE, "auto", A, t2.rev)
    assert t2.item == A and t2.next_at == 100.5
    assert t2.up_next(AT + 60_000, {1, 2}, ALICE, "go", A, t2.rev)  # a person may
    assert (t2.item, t2.why) == (B, "next")
    assert t.up_next(AT + 1000, {1, 2, 3}, ALICE, "auto", A, t.rev)  # buffering doesn't stop it
    assert (t.item, t.why) == (B, "next")


def test_stay_blocks_auto_and_arm_and_the_room_stops_at_the_end_with_its_queue() -> None:
    t = credits()
    rev = t.rev
    t.up_next(AT, NOBODY, ALICE, "arm", A, rev, 110)
    assert t.up_next(AT + 1000, NOBODY, BOB, "stay", A, rev)
    assert (t.stay, t.next_at, t.rev) == ("Bob", None, rev)
    assert not t.up_next(AT + 1000, NOBODY, ALICE, "stay", A, rev)  # already: Bob's name stays
    assert t.stay == "Bob"
    assert not t.up_next(AT + 99_000, NOBODY, ALICE, "auto", A, rev)
    assert not t.up_next(AT + 1000, NOBODY, ALICE, "arm", A, rev, 110)
    assert t.ended(AT + 20_000, NOBODY, ALICE, rev)
    assert (t.item, t.phase, t.why, t.queue, t.stay, t.next_at) == (A, "paused", "ended", [B, C], "", None)


def test_stay_with_no_nick_is_the_user_name() -> None:
    t = credits()
    assert t.up_next(AT, NOBODY, ("bob", ""), "stay", A, t.rev)
    assert t.stay == "bob"


def test_play_next_from_the_end() -> None:
    t = credits()
    t.up_next(AT, NOBODY, BOB, "stay", A, t.rev)
    t.ended(AT + 20_000, NOBODY, ALICE, t.rev)
    assert t.up_next(AT + 90_000, NOBODY, BOB, "go", A, t.rev)
    assert (t.item, t.why, t.by, t.queue, t.audio, t.sub) == (B, "next", "bob", [C], 2, 3)


def test_go_made_before_a_seek_is_dropped_and_go_after_a_pause_counts() -> None:
    t = credits()
    rev = t.rev
    t.command(AT, NOBODY, BOB, "seek", 30)
    assert not t.up_next(AT, NOBODY, ALICE, "go", A, rev) and t.item == A  # stale: the seek came after it
    t = credits()
    rev = t.rev
    t.command(AT, NOBODY, BOB, "pause")
    assert t.up_next(AT, NOBODY, ALICE, "go", A, rev) and t.item == B  # a pause doesn't move the position


def test_a_seek_clears_next_at_a_seek_back_clears_stay_and_a_load_clears_both() -> None:
    t = credits()
    t.up_next(AT, NOBODY, ALICE, "arm", A, t.rev, 110)
    t.command(AT, NOBODY, BOB, "seek", 30)
    assert t.next_at is None
    t = credits()
    t.up_next(AT, NOBODY, BOB, "stay", A, t.rev)
    t.command(AT, NOBODY, BOB, "seek", 115)  # on through the credits (Skip Credits after a Cancel)
    assert t.stay == "Bob"
    t.command(AT, NOBODY, BOB, "seek", 30)  # back before it: the cancel was for that ending
    assert t.stay == ""
    assert t.ended(AT + 1000, NOBODY, ALICE, t.rev) and t.item == B  # so this ending moves on
    t = credits()
    t.up_next(AT, NOBODY, BOB, "stay", A, t.rev)
    t.load(AT, NOBODY, ALICE, C)
    assert (t.next_at, t.stay) == (None, "")
    t = credits()
    t.up_next(AT, NOBODY, ALICE, "arm", A, t.rev, 110)
    t.load(AT, NOBODY, ALICE, C)
    assert (t.next_at, t.stay) == (None, "")


def test_next_at_and_stay_survive_a_restart() -> None:
    t = credits()
    t.up_next(AT, NOBODY, ALICE, "arm", A, t.rev, 110.25)
    saved = to_save(t, AT + 2000)
    assert saved["nextAt"] == 110.25 and saved["stay"] == ""
    r = Timeline.from_json(saved)
    assert (r.next_at, r.stay, r.phase) == (110.25, "", "starting")
    t = credits()
    t.up_next(AT, NOBODY, BOB, "stay", A, t.rev)
    r = Timeline.from_json(t.to_json(AT))
    assert (r.next_at, r.stay) == (None, "Bob")


def test_an_old_save_or_a_bad_next_at_is_none() -> None:
    saved: dict[str, object] = {**to_save(credits(), AT)}
    del saved["nextAt"], saved["stay"]
    r = Timeline.from_json(saved)
    assert (r.item, r.next_at, r.stay) == (A, None, "")
    for junk in ("soon", -1, True, float("nan"), [], 1e9):
        saved["nextAt"] = junk
        assert Timeline.from_json(saved).next_at is None, junk


# ---- one viewer, two tabs (2026-11-09: a background tab never loaded its video and held a start) ----
TABS = {1: "alice", 2: "bob", 3: "bob"}  # bob has two tabs in the room


def test_a_viewer_with_two_tabs_is_ready_when_either_tab_is() -> None:
    t = started(TABS)
    assert t.phase == "starting" and t.unready(TABS) == ["alice", "bob"]
    assert not t.mark_ready(T0, TABS, 2, t.rev) and t.unready(TABS) == ["alice"]
    assert t.mark_ready(T0, TABS, 1, t.rev)  # tab 3 never got ready: bob is anyway
    assert t.phase == "playing" and t.unready(TABS) == []


def test_a_plain_set_of_keys_is_still_one_viewer_per_key() -> None:
    t = started({1, 2})
    assert t.unready({1, 2}) == ["1", "2"]
    assert not t.mark_ready(T0, {1, 2}, 1, t.rev) and t.unready({1, 2}) == ["2"]


def test_a_stall_from_a_tab_that_never_got_ready_holds_nobody_when_its_viewer_has_one_that_did() -> None:
    t = started(TABS)
    for k in (1, 2):
        t.mark_ready(T0, TABS, k, t.rev)
    assert t.phase == "playing"
    assert not t.wait(T0 + 1000, TABS, 3, BOB, t.rev, True)  # the background duplicate
    assert t.phase == "playing"
    assert t.wait(T0 + 1000, TABS, 2, BOB, t.rev, True)  # the tab bob watches: it holds
    assert (t.phase, t.why) == ("waiting", "buffering")


def test_the_good_tab_leaving_lets_the_other_tabs_stalls_count_again() -> None:
    t = started(TABS)
    for k in (1, 2):
        t.mark_ready(T0, TABS, k, t.rev)
    rest = {1: "alice", 3: "bob"}
    t.leave(T0 + 500, rest, 2)
    assert t.phase == "playing"
    assert t.wait(T0 + 1000, rest, 3, BOB, t.rev, True) and t.phase == "waiting"


def test_a_viewer_with_one_tab_that_never_got_ready_still_holds_the_room_when_it_stalls() -> None:
    t = started({1: "alice"})
    assert t.mark_ready(T0, {1: "alice"}, 1, t.rev) and t.phase == "playing"
    players = {1: "alice", 2: "bob"}  # bob came in during play: never "ready"
    assert t.wait(T0 + 1000, players, 2, BOB, t.rev, True) and t.phase == "waiting"


def test_a_new_item_forgets_which_tabs_got_ready() -> None:
    t = started(TABS)
    for k in (1, 2):
        t.mark_ready(T0, TABS, k, t.rev)
    t.load(T0 + 9000, TABS, ALICE, B)
    for k in (1, 3):  # this time tab 3 is the one that loads
        t.mark_ready(T0 + 9000, TABS, k, t.rev)
    assert t.phase == "playing"
    assert t.wait(T0 + 10000, TABS, 3, BOB, t.rev, True) and t.phase == "waiting"


# ---- a drop with no goodbye: the room plays on for a grace, then a returner is reconciled (2026-11-10) ----
GRACE_MS = int(tlmod.DROP_GRACE_S * 1000)


def soft_dropped(pos: int = 60, heard_at: int | None = None) -> Timeline:
    """Playing (61.0 s at T0 + 1250), and bob's socket 2 dies without a goodbye then."""
    t = started(pos=pos)
    rev = t.rev
    assert not t.leave(T0 + 1250, BOB_GONE, 2, BOB, grace=True, heard_at=heard_at)
    assert t.phase == "playing" and t.rev == rev and not t.waiters  # nothing anyone sees changes
    return t


def play(pos: float, at: int, playing: bool = True, item: str = A) -> Play:
    return {"item": item, "pos": pos, "at": at, "playing": playing}


def test_a_drop_with_no_goodbye_plays_on_and_says_who_it_is_for() -> None:
    t = soft_dropped(heard_at=T0 + 1250 - 9000)  # their link last answered 9 s before the close
    assert t.in_grace("bob") and not t.in_grace("alice")
    assert t.dropped_users() == ["bob"]
    assert t.drops["bob"]["lo"] == 60.0  # (9 s before: the start, 60 s, as `at` was later)
    assert t.drops["bob"]["until"] == T0 + 1250 + GRACE_MS


def test_back_inside_the_grace_on_the_rooms_clock_changes_nothing() -> None:
    t = soft_dropped()
    rev = t.rev
    now = T0 + 9000  # the room is at 68.75 s
    assert not t.back(now, {1, 3, 4}, "bob", play(68.5, now - 200))  # 68.7 projected: on the clock
    assert t.phase == "playing" and t.rev == rev and not t.drops and t.note == "back in grace: kept"
    assert not t.grace_over(T0 + 1250 + GRACE_MS, {1, 3, 4}, "bob")  # its timer then finds nothing
    assert t.phase == "playing" and t.rev == rev


def test_back_inside_the_grace_behind_lines_everyone_up_where_they_are() -> None:
    t = soft_dropped()
    now = T0 + 9000
    assert t.back(now, {1, 3, 4}, "bob", play(63.0, now, playing=False))  # their stream stalled at 63 s
    assert (t.phase, t.why, t.by, t.by_nick, t.pos) == ("starting", "recon", "bob", "Bob", 63.0)
    assert t.pos_rev == t.rev and not t.drops
    for k in (1, 3):
        assert not t.mark_ready(now + 100, {1, 3, 4}, k, t.rev)
    assert t.phase == "starting"  # the gate waits for bob too
    assert t.mark_ready(now + 200, {1, 3, 4}, 4, t.rev) and t.phase == "playing"


def test_a_returner_is_never_lined_up_before_where_their_link_last_answered() -> None:
    t = soft_dropped(heard_at=T0 + 1250)  # lo 61.0
    now = T0 + 9000
    assert t.back(now, {1, 3, 4}, "bob", play(20.0, now))
    assert t.pos == 61.0


def test_a_returner_a_little_behind_carries_on_and_one_ahead_too() -> None:
    t = soft_dropped()
    now = T0 + 9000  # room 68.75
    assert not t.back(now, {1, 3, 4}, "bob", play(68.75 - tlmod.RECON_SLACK_S + 0.1, now))
    t = soft_dropped()
    assert not t.back(now, {1, 3, 4}, "bob", play(80.0, now))  # ahead (their clock): the drift loop's
    assert t.phase == "playing"


def test_a_stale_or_odd_play_projects_no_further() -> None:
    t = soft_dropped()
    now = T0 + 20000  # room 79.75
    assert t.back(now, {1, 3, 4}, "bob", play(70.0, now - 60000))  # a minute old: not 130 s
    assert t.pos == 70.0


def test_back_inside_the_grace_with_no_word_from_the_player_carries_on() -> None:
    # an old page, or no player yet: nothing says they're behind, and it would rewind everyone for nothing
    t = soft_dropped()
    assert not t.back(T0 + 9000, {1, 3, 4}, "bob")
    assert t.phase == "playing" and t.note == "back in grace: kept (no play)"


def test_back_inside_the_grace_after_the_room_moved_follows_the_room() -> None:
    t = soft_dropped()
    assert t.command(T0 + 3000, BOB_GONE, ALICE, "seek", pos=200, rev=t.rev)  # someone skipped the intro
    t.mark_ready(T0 + 3000, BOB_GONE, 1, t.rev)
    t.mark_ready(T0 + 3000, BOB_GONE, 3, t.rev)
    assert t.phase == "playing"
    rev = t.rev
    assert not t.back(T0 + 9000, {1, 3, 4}, "bob", play(70.0, T0 + 9000, playing=False))
    assert t.rev == rev
    t = soft_dropped()
    assert t.command(T0 + 3000, BOB_GONE, ALICE, "pause")
    assert not t.back(T0 + 9000, {1, 3, 4}, "bob", play(70.0, T0 + 9000, playing=False))
    assert t.phase == "paused"


def test_the_grace_over_holds_the_room_where_it_has_reached() -> None:
    t = soft_dropped()
    end = T0 + 1250 + GRACE_MS
    assert not t.grace_over(end - 1000, BOB_GONE, "bob")  # too early: a stale timer
    assert t.grace_over(end, BOB_GONE, "bob")
    assert (t.phase, t.why, t.by, t.by_nick, t.waiters) == ("waiting", "dropped", "bob", "Bob", {"drop:bob"})
    assert t.pos == round(60 + (end - T0 - START_LEAD_MS) / 1000, 3)
    assert not t.in_grace("bob") and t.dropped_users() == ["bob"]
    assert not t.grace_over(end + 10, BOB_GONE, "bob")  # once


def test_the_grace_over_in_a_room_that_stopped_holds_nothing() -> None:
    t = soft_dropped()
    t.command(T0 + 3000, BOB_GONE, ALICE, "pause")
    rev = t.rev
    assert not t.grace_over(T0 + 1250 + GRACE_MS, BOB_GONE, "bob")
    assert t.phase == "paused" and t.rev == rev and not t.drops


def test_back_after_the_grace_still_playing_resumes_where_it_held() -> None:
    t = soft_dropped()
    end = T0 + 1250 + GRACE_MS
    t.grace_over(end, BOB_GONE, "bob")
    held = t.pos
    now = end + 10000
    assert t.back(now, {1, 3, 4}, "bob", play(held + 10, now))  # their copy played on through the hold
    assert (t.phase, t.why, t.pos) == ("starting", "resume", held)


def test_back_after_the_grace_behind_lines_up_where_they_are() -> None:
    t = soft_dropped()
    end = T0 + 1250 + GRACE_MS
    t.grace_over(end, BOB_GONE, "bob")
    rev = t.rev
    now = end + 10000
    assert t.back(now, {1, 3, 4}, "bob", play(70.0, now, playing=False))
    assert (t.phase, t.why, t.pos) == ("starting", "resume", 70.0)
    assert t.pos_rev > rev  # a seek from before the move is stale


def test_a_goodbye_or_a_drop_at_a_start_holds_at_once_grace_or_not() -> None:
    t = started({1, 2}, pos=30)
    assert t.leave(T0, {1}, 2, BOB, grace=True)  # starting: it would open without him
    assert (t.phase, t.why) == ("waiting", "dropped") and not t.in_grace("bob")
    t = dropped()  # (grace False: a reload, a closed tab)
    assert not t.in_grace("bob") and t.waiters == {"drop:bob"}


def test_back_after_keep_watching_doesnt_rewind_anyone() -> None:
    t = soft_dropped()
    t.grace_over(T0 + 1250 + GRACE_MS, BOB_GONE, "bob")
    assert t.command(T0 + 40000, BOB_GONE, ALICE, "play")
    t.mark_ready(T0 + 40000, BOB_GONE, 1, t.rev)
    t.mark_ready(T0 + 40000, BOB_GONE, 3, t.rev)
    rev = t.rev
    assert not t.back(T0 + 50000, {1, 3, 4}, "bob", play(40.0, T0 + 50000, playing=False))
    assert t.phase == "playing" and t.rev == rev


def test_dropping_again_inside_the_grace_starts_a_new_one_and_the_old_timer_is_stale() -> None:
    t = soft_dropped()
    assert not t.back(T0 + 5000, {1, 3, 4}, "bob", play(64.75, T0 + 5000))
    assert not t.leave(T0 + 20000, BOB_GONE, 4, BOB, grace=True)
    assert not t.grace_over(T0 + 1250 + GRACE_MS, BOB_GONE, "bob")  # the first drop's timer
    assert t.phase == "playing" and t.in_grace("bob")
    assert t.grace_over(T0 + 20000 + GRACE_MS, BOB_GONE, "bob") and t.phase == "waiting"


def test_letting_a_drop_in_grace_go_forgets_it() -> None:
    t = soft_dropped()  # (rooms.py: the setting went off)
    assert not t.back(T0 + 3000, BOB_GONE, "bob")
    assert not t.in_grace("bob") and t.dropped_users() == []
    assert not t.grace_over(T0 + 1250 + GRACE_MS, BOB_GONE, "bob") and t.phase == "playing"


def test_the_last_one_out_forgets_the_drops() -> None:
    t = soft_dropped()
    assert t.leave(T0 + 3000, set(), 1)
    assert t.phase == "starting" and not t.drops


# ---- Play again right after the end (2026-11-26: the room sat on a finished episode overnight) ----
def ended_room(queue: tuple[str, ...] = (B, C)) -> Timeline:
    t = credits(queue=queue)
    t.up_next(AT, NOBODY, BOB, "stay", A, t.rev)
    assert t.ended(AT + 20_000, {1, 2}, ALICE, t.rev) and t.why == "ended"
    return t


def test_a_restart_left_at_once_moves_the_room_on_paused() -> None:
    t = ended_room()
    t.command(AT + 27_000, {1, 2}, ALICE, "seek", 0)
    t.command(AT + 27_000, {1, 2}, ALICE, "play")
    assert t.again
    t.command(AT + 29_000, {1, 2}, BOB, "pause")
    assert t.leave(AT + 30_000, {2}, 1) is not None
    assert t.item == A  # someone's still here: nothing moves
    assert t.leave(AT + 32_000, set(), 2)
    assert (t.item, t.pos, t.phase, t.why, t.queue, t.again) == (B, 0, "paused", "next", [C], False)
    assert t.note.startswith("restarted after the end")


def test_a_restart_watched_past_again_s_or_a_later_seek_stays() -> None:
    t = ended_room()
    t.command(AT + 27_000, {1}, ALICE, "seek", 0)
    t.command(AT + 27_000, {1}, ALICE, "play")
    t.mark_ready(AT + 27_000, {1}, 1, t.rev)
    assert t.phase == "playing"
    t.leave(AT + 27_000 + int(tlmod.AGAIN_S * 1000) + 5000, set(), 1)
    assert t.item == A and not t.again  # they meant it: the room holds its place
    t = ended_room()
    t.command(AT + 27_000, {1}, ALICE, "seek", 0)
    t.command(AT + 28_000, {1}, ALICE, "seek", 5)  # not a restart of the end any more
    t.leave(AT + 29_000, set(), 1)
    assert t.item == A


def test_a_restart_with_nothing_queued_or_not_from_the_end_holds_its_place() -> None:
    t = ended_room(queue=())
    t.command(AT + 27_000, {1}, ALICE, "seek", 0)
    assert not t.again
    t.leave(AT + 29_000, set(), 1)
    assert t.item == A
    t = credits()
    t.command(AT, {1}, ALICE, "seek", 0)
    assert not t.again


def test_again_survives_a_restart() -> None:
    t = ended_room()
    t.command(AT + 27_000, {1}, ALICE, "seek", 0)
    saved = to_save(t, AT + 28_000)
    assert saved["again"] is True and "again" not in t.wire()
    t2 = Timeline.from_json(saved)
    assert t2.again
    assert t2.leave(AT + 29_000, set(), 1) and t2.item == B
    assert "again" not in to_save(t2, AT + 30_000)
