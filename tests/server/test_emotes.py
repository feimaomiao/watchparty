from __future__ import annotations

import asyncio
import json
from typing import TYPE_CHECKING, cast

import aiohttp
import pytest

from watchparty.chat import emotes

if TYPE_CHECKING:
    from collections.abc import Mapping

    from watchparty.chat.emotes import EmoteMap, Fetcher
    from watchparty.jsonfile import Json


def _emote(name: str, eid: str, flags: int = 0, dflags: int = 0) -> Json:
    return {"name": name, "id": eid, "flags": flags, "data": {"flags": dflags}}


def test_build_map_shape() -> None:
    m = emotes.build_emote_map([_emote("KEKW", "abc")])
    assert m == {
        "KEKW": {
            "url": "https://cdn.7tv.app/emote/abc/1x.webp",
            "srcset": "https://cdn.7tv.app/emote/abc/1x.webp 1x, https://cdn.7tv.app/emote/abc/2x.webp 2x",
            "zw": False,
        }
    }


def test_build_map_skips_ids_that_are_not_plain_7tv_ids() -> None:
    # the id lands in a srcset as it is: a comma or space would add an image on any host
    bad = ["x/a 1x, https://evil.example/p.webp 9x, y", "a b", "../x", "a,b", "x" * 41, ""]
    m = emotes.build_emote_map(
        [_emote("N%d" % i, eid) for i, eid in enumerate(bad)]
        + [_emote("OK", "01HZ8Q3K2VJ1V0YB6Q8M4C5R7T"), _emote("HEX", "60ae958e229664e8667aea38")]
    )
    assert sorted(m) == ["HEX", "OK"]


@pytest.mark.parametrize(
    "flags, dflags, zw",
    [(1, 0, True), (0, 256, True), (1, 256, True), (0, 0, False)],
)
def test_build_map_zero_width_bits(flags: int, dflags: int, zw: bool) -> None:
    assert emotes.build_emote_map([_emote("E", "e", flags=flags, dflags=dflags)])["E"]["zw"] is zw


def test_build_map_skips_incomplete_and_junk_entries() -> None:
    assert emotes.build_emote_map([{"name": "x"}, {"id": "y"}, None, "nope", 7]) == {}


def test_build_map_tolerates_missing_data_key() -> None:
    assert emotes.build_emote_map([{"name": "A", "id": "a"}])["A"]["zw"] is False


def test_build_map_non_list_input() -> None:
    assert emotes.build_emote_map(None) == {}
    assert emotes.build_emote_map({"emotes": []}) == {}


def _merge(maps: object) -> EmoteMap:
    return emotes.merge_emote_sets(cast("list[EmoteMap] | None", maps))


def test_merge_empty_and_none_entries() -> None:
    assert _merge([]) == {}
    assert _merge([None, {"a": 1}, "junk"]) == {"a": 1}
    assert _merge(None) == {}


def test_merge_name_colliding_with_dict_attribute() -> None:
    assert _merge([{"items": 1}, {"items": 2, "keys": 3}]) == {"items": 1, "keys": 3}


def _hash(urls: dict[str, dict[str, str]]) -> str:
    return emotes.map_hash(cast("EmoteMap", urls))


def test_hash_is_order_independent_and_stable() -> None:
    a = _hash({"x": {"url": "u"}, "y": {"url": "v"}})
    b = _hash({"y": {"url": "v"}, "x": {"url": "u"}})
    assert a == b == _hash({"x": {"url": "u"}, "y": {"url": "v"}})


def test_hash_changes_when_a_value_changes() -> None:
    assert _hash({"x": {"url": "u"}}) != _hash({"x": {"url": "different"}})


def test_hash_empty_map_is_defined() -> None:
    assert isinstance(emotes.map_hash({}), str) and len(emotes.map_hash({})) == 16
    assert emotes.map_hash(None) == emotes.map_hash({})


def _fetcher(mapping: Mapping[str, list[Json] | Exception]) -> Fetcher:
    async def fetch(set_id: str) -> list[Json]:
        val = mapping[set_id]
        if isinstance(val, Exception):
            raise val
        return val

    return fetch


def test_refresh_populates_and_bumps_rev() -> None:
    c = emotes.EmoteCache()
    changed = asyncio.run(c.refresh(_fetcher({"s1": [_emote("KEKW", "k")]}), ["s1"]))
    assert changed is True
    assert c.rev == 1
    assert list(c.merged) == ["KEKW"]
    assert c.last_ok is not None and c.last_error is None


def test_the_emotes_json_body_is_encoded_once_per_map() -> None:
    c = emotes.EmoteCache()
    first = c.body()
    assert json.loads(first) == {"rev": 0, "emotes": {}}
    assert c.body() is first
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("KEKW", "k")]}), ["s1"]))
    second = c.body()
    assert second is not first and json.loads(second) == c.snapshot()
    asyncio.run(c.refresh_rooms(_fetcher({"r1": [_emote("PogU", "p")]}), {"room:abc123": ["r1"]}))
    room = c.body("room:abc123")
    assert json.loads(room) == c.snapshot("room:abc123") and list(json.loads(room)["emotes"]) == ["PogU"]
    assert c.body() is second


def test_refresh_seeded_rev_keeps_counting_from_there() -> None:
    c = emotes.EmoteCache(rev=7)
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    assert c.rev == 8


def test_refresh_falls_back_to_last_good_on_failure() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("KEKW", "k")]}), ["s1"]))
    first_ok = c.last_ok
    changed = asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("7tv down")}), ["s1"]))
    assert changed is False
    assert list(c.merged) == ["KEKW"]
    assert c.rev == 1
    assert c.last_error is not None and "7tv down" in c.last_error
    assert c.last_ok == first_ok


def test_refresh_partial_failure_keeps_healthy_set_and_falls_back_on_broken_one() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")], "s2": [_emote("B", "b")]}), ["s1", "s2"]))
    asyncio.run(
        c.refresh(_fetcher({"s1": [_emote("A", "a"), _emote("C", "c")], "s2": RuntimeError("boom")}), ["s1", "s2"])
    )
    assert sorted(c.merged) == ["A", "B", "C"]
    assert c.last_error is not None


def test_refresh_first_call_all_failing_yields_empty_not_crash() -> None:
    c = emotes.EmoteCache()
    assert asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("x")}), ["s1"])) is False
    assert c.merged == {} and c.rev == 0


def test_refresh_priority_order_first_set_wins() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"hi": [_emote("DUP", "win")], "lo": [_emote("DUP", "lose")]}), ["hi", "lo"]))
    assert c.merged["DUP"]["url"].endswith("/win/1x.webp")


def test_refresh_disabled_empties_map_without_fetching() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))

    async def explode(set_id: str) -> list[Json]:
        raise AssertionError("must not fetch when disabled")

    assert asyncio.run(c.refresh(explode, ["s1"], enabled=False)) is True
    assert c.merged == {}


def test_refresh_disabled_clears_a_stale_error_and_the_fail_streak() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("boom")}), ["s1"]))
    assert c.last_error is not None and c.fail_streak == 1

    async def explode(set_id: str) -> list[Json]:
        raise AssertionError("must not fetch when disabled")

    asyncio.run(c.refresh(explode, ["s1"], enabled=False))
    assert c.last_error is None
    assert c.fail_streak == 0


def test_refresh_prunes_dropped_set_ids() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")], "s2": [_emote("B", "b")]}), ["s1", "s2"]))
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    assert list(c.per_set) == ["s1"]
    assert list(c.merged) == ["A"]


class _FakeResp:
    def __init__(self, payload: Json) -> None:
        self._payload = payload

    async def __aenter__(self) -> _FakeResp:
        return self

    async def __aexit__(self, *exc_info: object) -> bool:
        return False

    def raise_for_status(self) -> None:
        pass

    async def json(self) -> Json:
        return self._payload


class _FakeSession:
    def __init__(self, payload: Json) -> None:
        self._payload = payload

    def get(self, url: str, timeout: aiohttp.ClientTimeout | None = None) -> _FakeResp:
        return _FakeResp(self._payload)


def _http_fetcher(payload: Json) -> Fetcher:
    return emotes.http_fetcher(cast("aiohttp.ClientSession", _FakeSession(payload)))


async def _fetched(fetch: Fetcher) -> list[Json]:
    return await fetch("s1")


def test_http_fetcher_raises_when_emotes_key_missing() -> None:
    fetch = _http_fetcher({"other": 1})
    with pytest.raises(ValueError):
        asyncio.run(_fetched(fetch))


def test_http_fetcher_raises_when_emotes_is_not_a_list() -> None:
    fetch = _http_fetcher({"emotes": "nope"})
    with pytest.raises(ValueError):
        asyncio.run(_fetched(fetch))


def test_http_fetcher_returns_empty_list_for_legitimately_empty_set() -> None:
    fetch = _http_fetcher({"emotes": []})
    assert asyncio.run(_fetched(fetch)) == []


def test_refresh_serializes_overlapping_calls() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))

    call1_started = asyncio.Event()
    release_call1 = asyncio.Event()
    order: list[str] = []

    async def held_fetch(set_id: str) -> list[Json]:
        order.append("call1-fetch-start")
        call1_started.set()
        await release_call1.wait()
        order.append("call1-fetch-end")
        return [_emote("A", "a"), _emote("B", "b")]

    async def call2_fetch(set_id: str) -> list[Json]:
        order.append("call2-fetch")
        return [_emote("C", "c")]

    async def scenario() -> tuple[bool, bool]:
        t1 = asyncio.create_task(c.refresh(held_fetch, ["s1"]))
        await call1_started.wait()

        t2 = asyncio.create_task(c.refresh(call2_fetch, ["s1"]))
        await asyncio.sleep(0)
        order.append("checked-blocked")
        assert list(c.merged) == ["A"]

        release_call1.set()
        return await asyncio.gather(t1, t2)

    r1, r2 = asyncio.run(scenario())
    assert order == ["call1-fetch-start", "checked-blocked", "call1-fetch-end", "call2-fetch"]
    assert (r1, r2) == (True, True)
    assert list(c.merged) == ["C"]
    assert c.rev == 3


def test_fail_streak_increments_on_partial_failure_too() -> None:
    c = emotes.EmoteCache()
    f = _fetcher({"good": [_emote("A", "a")], "typo": RuntimeError("404")})
    asyncio.run(c.refresh(f, ["good", "typo"]))
    asyncio.run(c.refresh(f, ["good", "typo"]))
    assert c.fail_streak == 2
    assert "A" in c.merged


def test_fail_streak_resets_after_a_clean_cycle() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh(_fetcher({"s1": RuntimeError("blip")}), ["s1"]))
    assert c.fail_streak == 1
    asyncio.run(c.refresh(_fetcher({"s1": [_emote("A", "a")]}), ["s1"]))
    assert c.fail_streak == 0


def _counting(mapping: Mapping[str, list[Json] | Exception]) -> tuple[Fetcher, list[str]]:
    calls: list[str] = []
    inner = _fetcher(mapping)

    async def fetch(set_id: str) -> list[Json]:
        calls.append(set_id)
        return await inner(set_id)

    return fetch, calls


def test_room_sets_get_their_own_map_and_others_the_default() -> None:
    c = emotes.EmoteCache()
    f, calls = _counting({"d": [_emote("KEKW", "k")], "r": [_emote("Room", "r1")]})
    asyncio.run(c.refresh(f, ["d"]))
    changed = asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r", "d"]}))
    assert changed == ["room:aaaaaa"]
    assert calls == ["d", "r"]
    merged, h, rev = c.view("room:aaaaaa")
    assert list(merged) == ["Room", "KEKW"] and rev == int(h[:7], 16) + 1
    assert c.view("room:bbbbbb") == (c.merged, c.hash, c.rev)
    assert c.snapshot() == {"rev": c.rev, "emotes": c.merged} and "KEKW" in c.merged
    assert c.snapshot("room:aaaaaa") == {"rev": rev, "emotes": merged}
    assert asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r", "d"]})) == []


def test_room_rev_is_the_same_after_a_restart() -> None:
    f = _fetcher({"r": [_emote("Room", "r1")]})
    revs = []
    for _ in range(2):
        c = emotes.EmoteCache(rev=3)
        asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}))
        revs.append(c.view("room:aaaaaa")[2])
    assert revs[0] == revs[1]


def test_a_room_that_drops_its_sets_is_back_on_the_default() -> None:
    c = emotes.EmoteCache()
    f = _fetcher({"r": [_emote("Room", "r1")]})
    asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}))
    assert asyncio.run(c.refresh_rooms(f, {})) == ["room:aaaaaa"]
    assert c.view("room:aaaaaa")[2] == c.rev and c.room_per_set == {}


def test_room_sets_keep_their_last_good_map_on_a_failure() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh_rooms(_fetcher({"r": [_emote("Room", "r1")]}), {"room:aaaaaa": ["r"]}))
    assert asyncio.run(c.refresh_rooms(_fetcher({"r": RuntimeError("7tv down")}), {"room:aaaaaa": ["r"]})) == []
    assert list(c.view("room:aaaaaa")[0]) == ["Room"]


def test_a_room_whose_sets_never_resolved_uses_the_default() -> None:
    c = emotes.EmoteCache()
    asyncio.run(c.refresh_rooms(_fetcher({"r": RuntimeError("nope")}), {"room:aaaaaa": ["r"]}))
    assert "room:aaaaaa" not in c.rooms


def test_only_fetches_just_that_rooms_sets() -> None:
    c = emotes.EmoteCache()
    f, calls = _counting({"a": [_emote("A", "a1")], "b": [_emote("B", "b1")]})
    sets = {"room:aaaaaa": ["a"], "room:bbbbbb": ["b"]}
    asyncio.run(c.refresh_rooms(f, sets))
    calls.clear()
    asyncio.run(c.refresh_rooms(f, sets, only="room:bbbbbb"))
    assert calls == ["b"] and list(c.view("room:aaaaaa")[0]) == ["A"]


def test_room_set_fetches_are_capped_across_rooms() -> None:
    n = emotes.ROOM_SET_IDS_MAX + 3
    mapping = {"s%d" % i: [_emote("E%d" % i, "e%d" % i)] for i in range(n)}
    f, calls = _counting(mapping)
    c = emotes.EmoteCache()
    asyncio.run(c.refresh_rooms(f, {"room:%06d" % i: ["s%d" % i] for i in range(n)}))
    assert len(calls) == emotes.ROOM_SET_IDS_MAX and len(c.rooms) == emotes.ROOM_SET_IDS_MAX


def test_7tv_off_drops_every_rooms_map() -> None:
    c = emotes.EmoteCache()
    f = _fetcher({"r": [_emote("Room", "r1")]})
    asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}))
    assert asyncio.run(c.refresh_rooms(f, {"room:aaaaaa": ["r"]}, enabled=False)) == ["room:aaaaaa"]
    assert c.rooms == {}
