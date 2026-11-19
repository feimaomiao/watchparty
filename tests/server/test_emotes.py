import asyncio

import pytest

from watchparty.chat import emotes


def _emote(name, eid, flags=0, dflags=0):
    return {"name": name, "id": eid, "flags": flags, "data": {"flags": dflags}}


# ---- build_emote_map ----

def test_build_map_shape():
    m = emotes.build_emote_map([_emote("KEKW", "abc")])
    assert m == {"KEKW": {
        "url": "https://cdn.7tv.app/emote/abc/1x.webp",
        "srcset": "https://cdn.7tv.app/emote/abc/1x.webp 1x, https://cdn.7tv.app/emote/abc/2x.webp 2x",
        "zw": False}}


def test_build_map_skips_ids_that_are_not_plain_7tv_ids():
    # the id lands in a srcset as it is: a comma or space would add an image on any host
    bad = ["x/a 1x, https://evil.example/p.webp 9x, y", "a b", "../x", "a,b", "x" * 41, ""]
    m = emotes.build_emote_map([_emote("N%d" % i, eid) for i, eid in enumerate(bad)]
                               + [_emote("OK", "01HZ8Q3K2VJ1V0YB6Q8M4C5R7T"), _emote("HEX", "60ae958e229664e8667aea38")])
    assert sorted(m) == ["HEX", "OK"]


def test_build_map_zero_width_active_emote_bit():
    assert emotes.build_emote_map([_emote("RainTime", "r", flags=1)])["RainTime"]["zw"] is True


def test_build_map_zero_width_emote_data_bit():
    assert emotes.build_emote_map([_emote("PETPET", "p", dflags=256)])["PETPET"]["zw"] is True


def test_build_map_zero_width_both_bits():
    assert emotes.build_emote_map([_emote("SteerR", "s", flags=1, dflags=256)])["SteerR"]["zw"] is True


def test_build_map_not_zero_width_when_neither_bit():
    assert emotes.build_emote_map([_emote("KEKW", "k")])["KEKW"]["zw"] is False


def test_build_map_skips_incomplete_and_junk_entries():
    assert emotes.build_emote_map([{"name": "x"}, {"id": "y"}, None, "nope", 7]) == {}


def test_build_map_tolerates_missing_data_key():
    assert emotes.build_emote_map([{"name": "A", "id": "a"}])["A"]["zw"] is False


def test_build_map_non_list_input():
    assert emotes.build_emote_map(None) == {}
    assert emotes.build_emote_map({"emotes": []}) == {}


# ---- merge_emote_sets ----

def test_merge_first_wins():
    assert emotes.merge_emote_sets([{"a": 1, "b": 2}, {"b": 99, "c": 3}]) == {"a": 1, "b": 2, "c": 3}


def test_merge_empty_and_none_entries():
    assert emotes.merge_emote_sets([]) == {}
    assert emotes.merge_emote_sets([None, {"a": 1}, "junk"]) == {"a": 1}
    assert emotes.merge_emote_sets(None) == {}


def test_merge_name_colliding_with_dict_attribute():
    # an emote literally named "items"/"keys" must not confuse the merge
    assert emotes.merge_emote_sets([{"items": 1}, {"items": 2, "keys": 3}]) == {"items": 1, "keys": 3}


# ---- map_hash ----

def test_hash_is_order_independent_and_stable():
    a = emotes.map_hash({"x": {"url": "u"}, "y": {"url": "v"}})
    b = emotes.map_hash({"y": {"url": "v"}, "x": {"url": "u"}})
    assert a == b == emotes.map_hash({"x": {"url": "u"}, "y": {"url": "v"}})


def test_hash_changes_when_a_value_changes():
    assert emotes.map_hash({"x": {"url": "u"}}) != emotes.map_hash({"x": {"url": "different"}})


def test_hash_empty_map_is_defined():
    assert isinstance(emotes.map_hash({}), str) and len(emotes.map_hash({})) == 16
    assert emotes.map_hash(None) == emotes.map_hash({})


# ---- EmoteCache ----

def _fetcher(mapping):
    """mapping: set_id -> emote list, or an Exception instance to raise."""
    async def fetch(set_id):
        val = mapping[set_id]
        if isinstance(val, Exception):
            raise val
        return val
    return fetch


def test_refresh_populates_and_bumps_rev():
    c = emotes.EmoteCache()
    changed = asyncio.run(c.refresh(_fetcher({"s1": [_emote("KEKW", "k")]}), ["s1"]))
    assert changed is True
    assert c.rev == 1
    assert list(c.merged) == ["KEKW"]
    assert c.last_ok is not None and c.last_error is None


def test_refresh_does_not_bump_rev_when_unchanged():
    c = emotes.EmoteCache()
    f = _fetcher({"s1": [_emote("KEKW", "k")]})
    asyncio.run(c.refresh(f, ["s1"]))
    assert asyncio.run(c.refresh(f, ["s1"])) is False
    assert c.rev == 1


def test_refresh_seeded_rev_keeps_counting_from_there():
    c = emotes.EmoteCache(rev=7)
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    assert c.rev == 8


def test_refresh_falls_back_to_last_good_on_failure():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("KEKW", "k")]}), ["s1"]))
    changed = asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("7tv down")}), ["s1"]))
    assert changed is False                 # map identical -> no bump
    assert list(c.merged) == ["KEKW"]       # NOT blanked
    assert c.rev == 1
    assert "7tv down" in c.last_error


def test_refresh_partial_failure_keeps_healthy_set_and_falls_back_on_broken_one():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")], "s2": [_emote("B", "b")]}),
                          ["s1", "s2"]))
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a"), _emote("C", "c")],
                                    "s2": RuntimeError("boom")}), ["s1", "s2"]))
    assert sorted(c.merged) == ["A", "B", "C"]   # s2's B survives from last-known-good
    assert c.last_error is not None


def test_refresh_never_updates_last_ok_on_failure():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    first_ok = c.last_ok
    asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("x")}), ["s1"]))
    assert c.last_ok == first_ok


def test_refresh_first_call_all_failing_yields_empty_not_crash():
    c = emotes.EmoteCache()
    assert asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("x")}), ["s1"])) is False
    assert c.merged == {} and c.rev == 0


def test_refresh_priority_order_first_set_wins():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"hi": [_emote("DUP", "win")], "lo": [_emote("DUP", "lose")]}),
                          ["hi", "lo"]))
    assert c.merged["DUP"]["url"].endswith("/win/1x.webp")


def test_refresh_disabled_empties_map_without_fetching():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))

    async def explode(set_id):
        raise AssertionError("must not fetch when disabled")

    assert asyncio.run(c.refresh(explode, ["s1"], enabled=False)) is True
    assert c.merged == {}


def test_refresh_disabled_clears_a_stale_error():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("boom")}), ["s1"]))
    assert c.last_error is not None

    async def explode(set_id):
        raise AssertionError("must not fetch when disabled")

    asyncio.run(c.refresh(explode, ["s1"], enabled=False))
    assert c.last_error is None      # admin status must not show a stale error when off


def test_refresh_prunes_dropped_set_ids():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")], "s2": [_emote("B", "b")]}),
                          ["s1", "s2"]))
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    assert list(c.per_set) == ["s1"]
    assert list(c.merged) == ["A"]


def test_snapshot_shape():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    snap = c.snapshot()
    assert snap["rev"] == 1 and "A" in snap["emotes"]


# ---- http_fetcher (review fix: must raise, never silently return None/non-list) ----

class _FakeResp:
    """Stands in for the object aiohttp's `session.get(...)` yields as an async
    context manager — enough of the surface for http_fetcher: raise_for_status() and
    an awaitable .json()."""

    def __init__(self, payload):
        self._payload = payload

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    def raise_for_status(self):
        pass

    async def json(self):
        return self._payload


class _FakeSession:
    def __init__(self, payload):
        self._payload = payload

    def get(self, url, timeout=None):
        return _FakeResp(self._payload)


def test_http_fetcher_raises_when_emotes_key_missing():
    fetch = emotes.http_fetcher(_FakeSession({"other": 1}))
    with pytest.raises(ValueError):
        asyncio.run(fetch("s1"))


def test_http_fetcher_raises_when_emotes_is_not_a_list():
    fetch = emotes.http_fetcher(_FakeSession({"emotes": "nope"}))
    with pytest.raises(ValueError):
        asyncio.run(fetch("s1"))


def test_http_fetcher_returns_empty_list_for_legitimately_empty_set():
    fetch = emotes.http_fetcher(_FakeSession({"emotes": []}))
    assert asyncio.run(fetch("s1")) == []


# ---- refresh() serialization (review fix: overlapping calls must not interleave) ----

def test_refresh_serializes_overlapping_calls():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))

    call1_started = asyncio.Event()
    release_call1 = asyncio.Event()
    order = []

    async def held_fetch(set_id):
        order.append("call1-fetch-start")
        call1_started.set()
        await release_call1.wait()
        order.append("call1-fetch-end")
        return [_emote("A", "a"), _emote("B", "b")]

    async def call2_fetch(set_id):
        order.append("call2-fetch")
        return [_emote("C", "c")]

    async def scenario():
        t1 = asyncio.create_task(c.refresh(held_fetch, ["s1"]))
        await call1_started.wait()          # call 1 holds the lock, blocked mid-fetch

        t2 = asyncio.create_task(c.refresh(call2_fetch, ["s1"]))
        await asyncio.sleep(0)               # give t2 a turn: it must block on the lock,
        order.append("checked-blocked")      # not race ahead and call its own fetcher
        assert list(c.merged) == ["A"]       # call 1's write hasn't landed; no torn state

        release_call1.set()
        return await asyncio.gather(t1, t2)

    r1, r2 = asyncio.run(scenario())
    # call2's fetcher only runs after call1 fully finished -> no interleaving.
    assert order == ["call1-fetch-start", "checked-blocked", "call1-fetch-end", "call2-fetch"]
    assert (r1, r2) == (True, True)
    assert list(c.merged) == ["C"]           # call2 ran strictly after call1, so it wins
    assert c.rev == 3                        # seed(1) -> call1(2) -> call2(3), never skipped


# ---- fail_streak: drives the poll-loop backoff (see emotepoll._next_poll_delay) ----

def test_fail_streak_zero_after_clean_refresh():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    assert c.fail_streak == 0


def test_fail_streak_increments_per_failing_cycle():
    c = emotes.EmoteCache()
    f = _fetcher({"s1": RuntimeError("down")})
    asyncio.run(c.refresh(f, ["s1"]))
    assert c.fail_streak == 1
    asyncio.run(c.refresh(f, ["s1"]))
    assert c.fail_streak == 2


def test_fail_streak_increments_on_partial_failure_too():
    # one bad id among good ones is the case that pinned the poll at the retry interval
    c = emotes.EmoteCache()
    f = _fetcher({"good": [_emote("A", "a")], "typo": RuntimeError("404")})
    asyncio.run(c.refresh(f, ["good", "typo"]))
    asyncio.run(c.refresh(f, ["good", "typo"]))
    assert c.fail_streak == 2
    assert "A" in c.merged            # the healthy set still resolves


def test_fail_streak_resets_after_a_clean_cycle():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("blip")}), ["s1"]))
    assert c.fail_streak == 1
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    assert c.fail_streak == 0


def test_fail_streak_resets_when_disabled():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("x")}), ["s1"]))

    async def explode(set_id):
        raise AssertionError("must not fetch when disabled")

    asyncio.run(c.refresh(explode, ["s1"], enabled=False))
    assert c.fail_streak == 0


# ---- party rooms' own sets (Edit room) ----

def _counting(mapping):
    calls = []
    inner = _fetcher(mapping)

    async def fetch(set_id):
        calls.append(set_id)
        return await inner(set_id)
    return fetch, calls


def test_room_sets_get_their_own_map_and_others_the_default():
    c = emotes.EmoteCache()
    f, calls = _counting({"d": [_emote("KEKW", "k")], "r": [_emote("Room", "r1")]})
    asyncio.run(c.refresh(f, ["d"]))
    changed = asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r", "d"]}))
    assert changed == ["room:aaaaaa"]
    assert calls == ["d", "r"]                       # the default's set came from its own fetch
    merged, h, rev = c.view("room:aaaaaa")
    assert list(merged) == ["Room", "KEKW"] and rev == int(h[:7], 16) + 1
    assert c.view("room:bbbbbb") == (c.merged, c.hash, c.rev)
    assert c.snapshot("room:aaaaaa") == {"rev": rev, "emotes": merged}
    assert asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r", "d"]})) == []    # unchanged: no news


def test_room_rev_is_the_same_after_a_restart():
    f = _fetcher({"r": [_emote("Room", "r1")]})
    revs = []
    for _ in range(2):
        c = emotes.EmoteCache(rev=3)
        asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}))
        revs.append(c.view("room:aaaaaa")[2])
    assert revs[0] == revs[1]


def test_a_room_that_drops_its_sets_is_back_on_the_default():
    c = emotes.EmoteCache()
    f = _fetcher({"r": [_emote("Room", "r1")]})
    asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}))
    assert asyncio.run(c.refresh_rooms(f, {})) == ["room:aaaaaa"]
    assert c.view("room:aaaaaa")[2] == c.rev and c.room_per_set == {}


def test_room_sets_keep_their_last_good_map_on_a_failure():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh_rooms(_fetcher({"r": [_emote("Room", "r1")]}), {"room:aaaaaa": ["r"]}))
    assert asyncio.run(c.refresh_rooms(_fetcher({"r": RuntimeError("7tv down")}), {"room:aaaaaa": ["r"]})) == []
    assert list(c.view("room:aaaaaa")[0]) == ["Room"]


def test_a_room_whose_sets_never_resolved_uses_the_default():
    c = emotes.EmoteCache()
    asyncio.run(c.refresh_rooms(_fetcher({"r": RuntimeError("nope")}), {"room:aaaaaa": ["r"]}))
    assert "room:aaaaaa" not in c.rooms


def test_only_fetches_just_that_rooms_sets():
    c = emotes.EmoteCache()
    f, calls = _counting({"a": [_emote("A", "a1")], "b": [_emote("B", "b1")]})
    sets = {"room:aaaaaa": ["a"], "room:bbbbbb": ["b"]}
    asyncio.run(c.refresh_rooms(f, sets))
    calls.clear()
    asyncio.run(c.refresh_rooms(f, sets, only="room:bbbbbb"))
    assert calls == ["b"] and list(c.view("room:aaaaaa")[0]) == ["A"]


def test_room_set_fetches_are_capped_across_rooms():
    n = emotes.ROOM_SET_IDS_MAX + 3
    mapping = {"s%d" % i: [_emote("E%d" % i, "e%d" % i)] for i in range(n)}
    f, calls = _counting(mapping)
    c = emotes.EmoteCache()
    asyncio.run(c.refresh_rooms(f, {"room:%06d" % i: ["s%d" % i] for i in range(n)}))
    assert len(calls) == emotes.ROOM_SET_IDS_MAX and len(c.rooms) == emotes.ROOM_SET_IDS_MAX


def test_7tv_off_drops_every_rooms_map():
    c = emotes.EmoteCache()
    f = _fetcher({"r": [_emote("Room", "r1")]})
    asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}))
    assert asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}, enabled=False)) == ["room:aaaaaa"]
    assert c.rooms == {}
