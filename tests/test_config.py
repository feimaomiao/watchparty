import json, os, tempfile
import config as c

def test_defaults_complete():
    cfg, err = c.validate_config({})
    assert err is None
    assert cfg["instanceName"] and isinstance(cfg["reactionSet"], list) and cfg["reactionSet"]
    assert cfg["sevenTv"] == {"enabled": True, "setIds": ["global"]}
    assert cfg["historySize"] == 50

def test_merge_forward_keeps_unknown_out_and_fills_missing():
    cfg, err = c.validate_config({"instanceName": "Movie Night", "extra": "ignored"})
    assert err is None
    assert cfg["instanceName"] == "Movie Night"
    assert "extra" not in cfg
    assert cfg["historySize"] == 50  # filled from defaults

def test_reject_empty_reaction_set():
    cfg, err = c.validate_config({"reactionSet": []})
    assert cfg is None and "reactionSet" in err

def test_reject_bad_history():
    assert c.validate_config({"historySize": 0})[1]
    assert c.validate_config({"historySize": 99999})[1]
    assert c.validate_config({"historySize": True})[1]  # bool is not a valid int here

def test_reject_bad_seventv():
    assert c.validate_config({"sevenTv": {"enabled": "yes", "setId": "x"}})[1]

def test_public_subset():
    cfg, _ = c.validate_config({"instanceName": "X"})
    pub = c.public_subset(cfg)
    assert pub == {"instanceName": "X",
                   "sevenTv": {"enabled": True, "setIds": ["global"]},
                   "emoteRev": 0, "callMaxMembers": None, "partyCopies": True, "jellyfinPublicUrl": ""}
    assert "reactionSet" not in pub  # reactions arrive via the joined frame

def test_load_missing_returns_defaults_and_save_roundtrip():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "sub", "config.json")
        cfg = c.load_config(p)              # missing file -> defaults
        assert cfg["historySize"] == 50
        cfg["instanceName"] = "Roundtrip"
        c.save_config(p, cfg)              # creates dirs
        assert json.load(open(p))["instanceName"] == "Roundtrip"
        assert c.load_config(p)["instanceName"] == "Roundtrip"

def test_load_invalid_file_falls_back_to_defaults():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "config.json")
        open(p, "w").write('{"historySize": 0}')   # invalid
        assert c.load_config(p)["historySize"] == 50

def test_load_config_migrates_legacy_setid_file():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "config.json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump({"instanceName": "Movie Night",
                       "sevenTv": {"enabled": True, "setId": "01ABC", "includeGlobal": True}}, f)
        cfg = c.load_config(p)
        assert cfg["sevenTv"] == {"enabled": True, "setIds": ["01ABC", "global"]}  # migrated, not defaults
        assert cfg["instanceName"] == "Movie Night"                                 # NOT a defaults-fallback

def test_reject_blank_reaction_item():
    assert c.validate_config({"reactionSet": ["👍", "   "]})[1]

def test_reject_duplicate_reactions():
    assert c.validate_config({"reactionSet": ["👍", "👍"]})[1]

def test_seventv_setids_default_and_emoterev_default():
    cfg, err = c.validate_config({})
    assert err is None
    assert cfg["sevenTv"]["setIds"] == ["global"]
    assert cfg["emoteRev"] == 0

def test_seventv_setids_validation():
    assert c.validate_config({"sevenTv": {"enabled": True, "setIds": []}})[1]          # empty
    assert c.validate_config({"sevenTv": {"enabled": True, "setIds": ["   "]}})[1]      # blank entry
    assert c.validate_config({"sevenTv": {"enabled": True, "setIds": ["x" * 65]}})[1]   # oversized
    assert c.validate_config({"sevenTv": {"enabled": True, "setIds": [123]}})[1]        # non-string
    assert c.validate_config({"sevenTv": {"enabled": True, "setIds": ["a"] * 21}})[1]   # over cap
    assert c.validate_config({"sevenTv": {"enabled": "yes", "setIds": ["a"]}})[1]       # bad enabled

def test_seventv_setids_trimmed_and_deduped():
    cfg, err = c.validate_config({"sevenTv": {"enabled": True, "setIds": ["  A ", "B", "A"]}})
    assert err is None and cfg["sevenTv"]["setIds"] == ["A", "B"]   # trimmed + first-wins dedup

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
    cfg, err = c.validate_config({"sevenTv": {"enabled": True, "setIds": ["new"], "setId": "old", "includeGlobal": True}})
    assert err is None and cfg["sevenTv"]["setIds"] == ["new"]

def test_reject_bad_emoterev():
    assert c.validate_config({"emoteRev": -1})[1]
    assert c.validate_config({"emoteRev": True})[1]   # bool is not a valid int here
    assert c.validate_config({"emoteRev": 1_000_000_001})[1]   # over the cap
    assert c.validate_config({"emoteRev": 1.5})[1]             # float not accepted

def test_emoterev_preserved_through_validate():
    cfg, err = c.validate_config({"emoteRev": 7})
    assert err is None and cfg["emoteRev"] == 7

def test_reject_non_list_setids():
    assert c.validate_config({"sevenTv": {"enabled": True, "setIds": "nope"}})[1]
    assert c.validate_config({"sevenTv": {"enabled": True, "setIds": {"a": 1}}})[1]


# ---- callMaxMembers (voice/video call participant limit; None = no limit) ----

def test_callmax_defaults_to_none():
    cfg, err = c.validate_config({})
    assert err is None and cfg["callMaxMembers"] is None

def test_callmax_accepts_none_and_2_to_20():
    for v in (None, 2, 7, 20):
        cfg, err = c.validate_config({"callMaxMembers": v})
        assert err is None and cfg["callMaxMembers"] == v

def test_callmax_rejects_out_of_range_and_wrong_types():
    for v in (0, 1, 21, -3, "4", 4.0, True, False, [], {}):
        cfg, err = c.validate_config({"callMaxMembers": v})
        assert cfg is None and "callMaxMembers" in err, v

def test_callmax_old_config_merges_to_none():
    # a live pre-call config.json has no key: it must validate (not reset to defaults)
    old = {"instanceName": "Movie Night", "sevenTv": {"enabled": True, "setIds": ["abc"]}}
    cfg, err = c.validate_config(old)
    assert err is None and cfg["callMaxMembers"] is None and cfg["instanceName"] == "Movie Night"

def test_callmax_in_public_subset():
    cfg, _ = c.validate_config({"callMaxMembers": 4})
    assert c.public_subset(cfg)["callMaxMembers"] == 4

def test_callmax_survives_save_load_roundtrip():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "config.json")
        cfg, _ = c.validate_config({"callMaxMembers": 5})
        c.save_config(p, cfg)
        assert c.load_config(p)["callMaxMembers"] == 5


# ---- partyCopies (viewers may play a party from a copy downloaded ahead; on by default) ----

def test_party_copies_default_on_validated_and_public():
    # on by default (2026-10-13): a config.json from before the switch existed gets it too
    assert c.validate_config({})[0]["partyCopies"] is True
    assert c.validate_config({"instanceName": "Old"})[0]["partyCopies"] is True
    cfg, err = c.validate_config({"partyCopies": False})
    assert err is None and cfg["partyCopies"] is False
    assert c.public_subset(cfg)["partyCopies"] is False
    for bad in ("yes", 1, None):
        cfg, err = c.validate_config({"partyCopies": bad})
        assert cfg is None and "partyCopies" in err, bad


# ---- roomGraceMin (an empty party room keeps its chat + timeline this long; spec 2026-10-30) ----

def test_room_grace_default_validated_and_not_public():
    assert c.validate_config({})[0]["roomGraceMin"] == 240
    cfg, err = c.validate_config({"roomGraceMin": 2})
    assert err is None and cfg["roomGraceMin"] == 2
    assert c.validate_config({"roomGraceMin": 10080})[0]["roomGraceMin"] == 10080
    for bad in (1, 10081, True, 30.5, "60", None):
        cfg, err = c.validate_config({"roomGraceMin": bad})
        assert cfg is None and "roomGraceMin" in err, bad
    assert "roomGraceMin" not in c.public_subset(c.validate_config({})[0])     # the server's business only


# ---- jellyfinPublicUrl (Jellyfin as the party room page reaches it; spec 2026-10-30 §3) ----

def test_jellyfin_public_url_validated_trimmed_and_public():
    assert c.validate_config({})[0]["jellyfinPublicUrl"] == ""
    cfg, err = c.validate_config({"jellyfinPublicUrl": " https://jellyfin.example.ts.net/ "})
    assert err is None and cfg["jellyfinPublicUrl"] == "https://jellyfin.example.ts.net"
    assert c.public_subset(cfg)["jellyfinPublicUrl"] == "https://jellyfin.example.ts.net"   # the room page reads it
    assert c.validate_config({"jellyfinPublicUrl": "http://10.0.0.5:8096/jf"})[0]["jellyfinPublicUrl"] == "http://10.0.0.5:8096/jf"
    for bad in ("jellyfin.example", "ftp://x", "https://x/?a=1", "https://x/#frag", "javascript:alert(1)", 7, None, "https://" + "x" * 200):
        cfg, err = c.validate_config({"jellyfinPublicUrl": bad})
        assert cfg is None and "jellyfinPublicUrl" in err, bad
