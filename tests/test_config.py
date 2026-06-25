import json, os, tempfile
import config as c

def test_defaults_complete():
    cfg, err = c.validate_config({})
    assert err is None
    assert cfg["instanceName"] and isinstance(cfg["reactionSet"], list) and cfg["reactionSet"]
    assert cfg["sevenTv"] == {"enabled": True, "setId": "global", "includeGlobal": True}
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
                   "sevenTv": {"enabled": True, "setId": "global", "includeGlobal": True},
                   "emoteRev": 0}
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

def test_reject_blank_reaction_item():
    assert c.validate_config({"reactionSet": ["👍", "   "]})[1]

def test_reject_duplicate_reactions():
    assert c.validate_config({"reactionSet": ["👍", "👍"]})[1]

def test_reject_blank_or_oversized_setid():
    assert c.validate_config({"sevenTv": {"enabled": True, "setId": "   "}})[1]
    assert c.validate_config({"sevenTv": {"enabled": True, "setId": "x" * 65}})[1]

def test_seventv_includeglobal_and_emoterev_defaults():
    cfg, err = c.validate_config({})
    assert err is None
    assert cfg["sevenTv"]["includeGlobal"] is True
    assert cfg["emoteRev"] == 0

def test_reject_bad_includeglobal():
    assert c.validate_config({"sevenTv": {"enabled": True, "setId": "global", "includeGlobal": "yes"}})[1]

def test_reject_bad_emoterev():
    assert c.validate_config({"emoteRev": -1})[1]
    assert c.validate_config({"emoteRev": True})[1]   # bool is not a valid int here
    assert c.validate_config({"emoteRev": 1_000_000_001})[1]   # over the cap
    assert c.validate_config({"emoteRev": 1.5})[1]             # float not accepted

def test_emoterev_preserved_through_validate():
    cfg, err = c.validate_config({"emoteRev": 7})
    assert err is None and cfg["emoteRev"] == 7

def test_seventv_setid_is_trimmed():
    cfg, err = c.validate_config({"sevenTv": {"enabled": True, "setId": "  01ABC  ", "includeGlobal": True}})
    assert err is None and cfg["sevenTv"]["setId"] == "01ABC"
