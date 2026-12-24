from __future__ import annotations

import json
import os
import re
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Literal, get_type_hints

import pytest
from helpers import checked_cfg, default_cfg, scratch_path

from watchparty import config as c

type Switch = Literal["partyCopies", "relayProbe", "turnForce"]


def why_refused(settings: Mapping[str, object]) -> str:
    """What validate_config says of settings it refuses."""
    cfg, why = c.validate_config(settings)
    assert cfg is None and why is not None, settings
    return why


def test_the_defaults_are_valid() -> None:
    cfg, err = c.validate_config({})
    assert err is None and cfg == c.DEFAULTS


def test_merge_forward_keeps_unknown_out_and_fills_missing() -> None:
    cfg = checked_cfg({"instanceName": "Movie Night", "extra": "ignored"})
    assert cfg["instanceName"] == "Movie Night"
    assert "extra" not in cfg
    assert cfg["historySize"] == 50  # filled from defaults
    assert checked_cfg({"emoteRev": 7})["emoteRev"] == 7  # the saved rev comes back


def test_a_file_with_settings_since_removed_loads_without_them() -> None:
    # the Tailscale wire sampler's settings (removed 2026-12-12) stay in a config.json until its next save
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "config.json")
        old = {"instanceName": "Movie Night", "netSampler": False, "tailscaleBin": "", "tailscaleApiHost": "x"}
        with open(p, "w", encoding="utf-8") as f:
            json.dump(dict(old, tailscaleProofGlob=""), f)
        cfg = c.load_config(p)
        assert cfg["instanceName"] == "Movie Night"  # kept, not a defaults fallback
        assert not [k for k in cfg if k == "netSampler" or k.startswith("tailscale")]
        c.save_config(p, cfg)
        assert "netSampler" not in json.load(open(p, encoding="utf-8"))


def test_a_bad_value_is_refused_by_name() -> None:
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
        assert list(bad)[0] in why_refused(bad), bad


def test_the_page_reads_the_settings_the_server_sends() -> None:
    """readConfig() takes a field it doesn't get, or that is something else, for one that is missing."""
    page = (Path(__file__).parents[2] / "web/src/shared/config.ts").read_text(encoding="utf-8")
    readers = {str: "text", bool: "flag"}
    sent = {key: readers[kind] for key, kind in get_type_hints(c.PublicConfig).items()}
    assert dict(re.findall(r"(\w+): (text|flag|number)\b", page)) == sent


def test_public_subset() -> None:
    cfg = checked_cfg({"instanceName": "X"})
    pub = c.public_subset(cfg)
    assert pub == {
        "instanceName": "X",
        "partyCopies": True,
        "jellyfinPublicUrl": "",
    }
    assert "reactionSet" not in pub  # reactions arrive via the joined frame, emotes from /emotes.json


def test_load_missing_returns_defaults_and_save_roundtrip() -> None:
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "sub", "config.json")
        cfg = c.load_config(p)  # missing file -> defaults
        assert cfg["historySize"] == 50
        cfg["instanceName"] = "Roundtrip"
        c.save_config(p, cfg)  # creates dirs
        assert json.load(open(p, encoding="utf-8"))["instanceName"] == "Roundtrip"
        assert c.load_config(p)["instanceName"] == "Roundtrip"


def test_seventv_setids_trimmed_and_deduped() -> None:
    cfg = checked_cfg({"sevenTv": {"enabled": True, "setIds": ["  A ", "B", "A"]}})
    assert cfg["sevenTv"]["setIds"] == ["A", "B"]  # trimmed + first-wins dedup


def test_seventv_keeps_only_its_two_keys() -> None:
    cfg = checked_cfg({"sevenTv": {"enabled": True, "setIds": ["new"], "setId": "old"}})
    assert cfg["sevenTv"] == {"enabled": True, "setIds": ["new"]}
    assert why_refused({"sevenTv": {"setId": "old"}}).startswith("sevenTv")  # not {enabled, setIds}


@pytest.mark.parametrize(
    "key, default, public",
    [
        ("partyCopies", True, True),  # local-copy.js reads it in /config.json
        ("relayProbe", False, False),  # callers learn these from call-ok
        ("turnForce", False, False),
    ],
)
def test_a_switch_is_a_plain_bool(key: Switch, default: bool, public: bool) -> None:
    assert checked_cfg({"instanceName": "Old"})[key] is default  # a config.json from before it existed
    cfg = checked_cfg({key: not default})
    assert cfg[key] is (not default)
    assert (c.public_subset(cfg).get(key) is (not default)) if public else key not in c.public_subset(cfg)
    for bad in ("yes", 1, None):
        assert key in why_refused({key: bad}), bad


# ---- roomGraceMin (an empty party room keeps its chat + timeline this long; spec 2026-10-30) ----


def test_room_grace_default_validated_and_not_public() -> None:
    assert default_cfg()["roomGraceMin"] == 240
    cfg = checked_cfg({"roomGraceMin": 2})
    assert cfg["roomGraceMin"] == 2
    assert checked_cfg({"roomGraceMin": 10080})["roomGraceMin"] == 10080
    for bad in (1, 10081, True, 30.5, "60", None):
        assert "roomGraceMin" in why_refused({"roomGraceMin": bad}), bad
    assert "roomGraceMin" not in c.public_subset(default_cfg())  # the server's business only


# ---- jellyfinPublicUrl (Jellyfin as the party room page reaches it; spec 2026-10-30 §3) ----


def test_jellyfin_public_url_validated_trimmed_and_public() -> None:
    assert default_cfg()["jellyfinPublicUrl"] == ""
    cfg = checked_cfg({"jellyfinPublicUrl": " https://jellyfin.example.ts.net/ "})
    assert cfg["jellyfinPublicUrl"] == "https://jellyfin.example.ts.net"
    assert c.public_subset(cfg)["jellyfinPublicUrl"] == "https://jellyfin.example.ts.net"  # the room page reads it
    assert (
        checked_cfg({"jellyfinPublicUrl": "http://10.0.0.5:8096/jf"})["jellyfinPublicUrl"] == "http://10.0.0.5:8096/jf"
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
        assert "jellyfinPublicUrl" in why_refused({"jellyfinPublicUrl": bad}), bad


# ---- calls: the STUN servers every caller is handed (2026-12-10) ----


def test_call_stun_has_a_built_in_default_and_can_be_emptied() -> None:
    assert default_cfg()["callStun"] == ["stun:stun.cloudflare.com:3478"]
    assert checked_cfg({"instanceName": "Old"})["callStun"]  # a config.json from before it existed
    cfg = checked_cfg({"callStun": []})  # none: a tailnet or a LAN only
    assert cfg["callStun"] == []
    cfg = checked_cfg({"callStun": ["stun:a.example:3478", "stun:b.example", "stun:a.example:3478"]})
    assert cfg["callStun"] == ["stun:a.example:3478", "stun:b.example"]  # (twice is once)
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
        assert "callStun" in why_refused({"callStun": bad}), bad
    assert "callStun" not in c.public_subset(default_cfg())  # callers get it in call-ok


@pytest.mark.skipif(os.name == "nt", reason="Windows has no permission modes: the folder decides who can read")
def test_config_json_is_readable_by_its_owner_only() -> None:
    path = scratch_path()
    c.save_config(path, default_cfg())  # (it holds the TURN and ntfy secrets)
    assert os.stat(path).st_mode & 0o777 == 0o600
