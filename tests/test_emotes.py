import emotes


def _emote(name, eid, flags=0, dflags=0):
    return {"name": name, "id": eid, "flags": flags, "data": {"flags": dflags}}


# ---- build_emote_map ----

def test_build_map_shape():
    m = emotes.build_emote_map([_emote("KEKW", "abc")])
    assert m == {"KEKW": {
        "url": "https://cdn.7tv.app/emote/abc/1x.webp",
        "srcset": "https://cdn.7tv.app/emote/abc/1x.webp 1x, https://cdn.7tv.app/emote/abc/2x.webp 2x",
        "zw": False}}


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
