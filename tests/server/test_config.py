import json
import os
import tempfile

import pytest

from watchparty import config as c


def test_the_defaults_are_valid():
    cfg, err = c.validate_config({})
    assert err is None and cfg == c.DEFAULTS


def test_merge_forward_keeps_unknown_out_and_fills_missing():
    cfg, err = c.validate_config({"instanceName": "Movie Night", "extra": "ignored"})
    assert err is None
    assert cfg["instanceName"] == "Movie Night"
    assert "extra" not in cfg
    assert cfg["historySize"] == 50  # filled from defaults
    assert c.validate_config({"emoteRev": 7})[0]["emoteRev"] == 7  # the saved rev comes back


def test_a_bad_value_is_refused_by_name():
    for bad in (
        {"reactionSet": []},
        {"reactionSet": ["👍", "   "]},  # a blank one
        {"reactionSet": ["👍", "👍"]},
        {"historySize": 0},
        {"historySize": 99999},
        {"historySize": True},  # bool is not a valid int here
        {"sevenTv": {"enabled": "yes", "setIds": ["a"]}},
        {"sevenTv": {"enabled": True, "setIds": []}},
        {"sevenTv": {"enabled": True, "setIds": ["   "]}},
        {"sevenTv": {"enabled": True, "setIds": ["x" * 65]}},
        {"sevenTv": {"enabled": True, "setIds": [123]}},
        {"sevenTv": {"enabled": True, "setIds": ["a"] * 21}},  # over the cap
        {"sevenTv": {"enabled": True, "setIds": "nope"}},
        {"sevenTv": {"enabled": True, "setIds": {"a": 1}}},
        {"emoteRev": -1},
        {"emoteRev": True},
        {"emoteRev": 1_000_000_001},
        {"emoteRev": 1.5},
    ):
        cfg, err = c.validate_config(bad)
        assert cfg is None and list(bad)[0] in err, bad


def test_public_subset():
    cfg, _ = c.validate_config({"instanceName": "X"})
    pub = c.public_subset(cfg)
    assert pub == {
        "instanceName": "X",
        "sevenTv": {"enabled": True, "setIds": ["global"]},
        "emoteRev": 0,
        "partyCopies": True,
        "jellyfinPublicUrl": "",
    }
    assert "reactionSet" not in pub  # reactions arrive via the joined frame


def test_load_missing_returns_defaults_and_save_roundtrip():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "sub", "config.json")
        cfg = c.load_config(p)  # missing file -> defaults
        assert cfg["historySize"] == 50
        cfg["instanceName"] = "Roundtrip"
        c.save_config(p, cfg)  # creates dirs
        assert json.load(open(p))["instanceName"] == "Roundtrip"
        assert c.load_config(p)["instanceName"] == "Roundtrip"


def test_load_config_migrates_legacy_setid_file():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "config.json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(
                {"instanceName": "Movie Night", "sevenTv": {"enabled": True, "setId": "01ABC", "includeGlobal": True}},
                f,
            )
        cfg = c.load_config(p)
        assert cfg["sevenTv"] == {"enabled": True, "setIds": ["01ABC", "global"]}  # migrated, not defaults
        assert cfg["instanceName"] == "Movie Night"  # NOT a defaults-fallback


def test_seventv_setids_trimmed_and_deduped():
    cfg, err = c.validate_config({"sevenTv": {"enabled": True, "setIds": ["  A ", "B", "A"]}})
    assert err is None and cfg["sevenTv"]["setIds"] == ["A", "B"]  # trimmed + first-wins dedup


def test_migrate_legacy_setid_with_includeglobal():
    cfg, err = c.validate_config({"sevenTv": {"enabled": True, "setId": "01ABC", "includeGlobal": True}})
    assert err is None and cfg["sevenTv"] == {"enabled": True, "setIds": ["01ABC", "global"]}


def test_migrate_legacy_setid_without_includeglobal():
    cfg, err = c.validate_config({"sevenTv": {"enabled": False, "setId": "01ABC", "includeGlobal": False}})
    assert err is None and cfg["sevenTv"] == {"enabled": False, "setIds": ["01ABC"]}


def test_migrate_legacy_global_setid_dedupes():
    cfg, err = c.validate_config({"sevenTv": {"enabled": True, "setId": "global", "includeGlobal": True}})
    assert err is None and cfg["sevenTv"]["setIds"] == ["global"]


def test_setids_preferred_when_both_present():
    cfg, err = c.validate_config(
        {"sevenTv": {"enabled": True, "setIds": ["new"], "setId": "old", "includeGlobal": True}}
    )
    assert err is None and cfg["sevenTv"]["setIds"] == ["new"]


@pytest.mark.parametrize(
    "key, default, public",
    [
        ("partyCopies", True, True),  # local-copy.js reads it in /config.json
        ("relayProbe", False, False),  # callers learn these from call-ok
        ("turnForce", False, False),
    ],
)
def test_a_switch_is_a_plain_bool(key, default, public):
    assert c.validate_config({"instanceName": "Old"})[0][key] is default  # a config.json from before it existed
    cfg, err = c.validate_config({key: not default})
    assert err is None and cfg[key] is (not default)
    assert (c.public_subset(cfg).get(key) is (not default)) if public else key not in c.public_subset(cfg)
    for bad in ("yes", 1, None):
        cfg, err = c.validate_config({key: bad})
        assert cfg is None and key in err, bad


# ---- roomGraceMin (an empty party room keeps its chat + timeline this long; spec 2026-10-30) ----


def test_room_grace_default_validated_and_not_public():
    assert c.validate_config({})[0]["roomGraceMin"] == 240
    cfg, err = c.validate_config({"roomGraceMin": 2})
    assert err is None and cfg["roomGraceMin"] == 2
    assert c.validate_config({"roomGraceMin": 10080})[0]["roomGraceMin"] == 10080
    for bad in (1, 10081, True, 30.5, "60", None):
        cfg, err = c.validate_config({"roomGraceMin": bad})
        assert cfg is None and "roomGraceMin" in err, bad
    assert "roomGraceMin" not in c.public_subset(c.validate_config({})[0])  # the server's business only


# ---- jellyfinPublicUrl (Jellyfin as the party room page reaches it; spec 2026-10-30 §3) ----


def test_jellyfin_public_url_validated_trimmed_and_public():
    assert c.validate_config({})[0]["jellyfinPublicUrl"] == ""
    cfg, err = c.validate_config({"jellyfinPublicUrl": " https://jellyfin.example.ts.net/ "})
    assert err is None and cfg["jellyfinPublicUrl"] == "https://jellyfin.example.ts.net"
    assert c.public_subset(cfg)["jellyfinPublicUrl"] == "https://jellyfin.example.ts.net"  # the room page reads it
    assert (
        c.validate_config({"jellyfinPublicUrl": "http://10.0.0.5:8096/jf"})[0]["jellyfinPublicUrl"]
        == "http://10.0.0.5:8096/jf"
    )
    for bad in (
        "jellyfin.example",
        "ftp://x",
        "https://x/?a=1",
        "https://x/#frag",
        "javascript:alert(1)",
        7,
        None,
        "https://" + "x" * 200,
    ):
        cfg, err = c.validate_config({"jellyfinPublicUrl": bad})
        assert cfg is None and "jellyfinPublicUrl" in err, bad


# ---- calls: the STUN servers every caller is handed (2026-12-10) ----


def test_call_stun_has_a_built_in_default_and_can_be_emptied():
    assert c.validate_config({})[0]["callStun"] == ["stun:stun.cloudflare.com:3478"]
    assert c.validate_config({"instanceName": "Old"})[0]["callStun"]  # a config.json from before it existed
    cfg, err = c.validate_config({"callStun": []})  # none: a tailnet or a LAN only
    assert err is None and cfg["callStun"] == []
    cfg, err = c.validate_config({"callStun": ["stun:a.example:3478", "stun:b.example", "stun:a.example:3478"]})
    assert err is None and cfg["callStun"] == ["stun:a.example:3478", "stun:b.example"]  # (twice is once)
    for bad in (
        "stun:a.example",
        ["turn:a.example:3478"],  # a relay needs credentials: that is the environment's (calls.Turn)
        ["stun:a.example, stun:b.example"],
        ["stun:has space"],
        ["https://a.example"],
        [7],
        ["stun:%d.example" % i for i in range(5)],
        None,
    ):
        cfg, err = c.validate_config({"callStun": bad})
        assert cfg is None and "callStun" in err, bad
    assert "callStun" not in c.public_subset(c.validate_config({})[0])  # callers get it in call-ok
