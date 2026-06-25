"""Watch-party server configuration: defaults, validation, JSON persistence."""
import copy, json, os

DEFAULTS = {
    "instanceName": "Watch Party",
    "reactionSet": ["👍", "❤️", "😂", "😮", "😢", "🔥"],
    "sevenTv": {"enabled": True, "setId": "global", "includeGlobal": True},
    "historySize": 50,
    "emoteRev": 0,
}


def _merge_defaults(data):
    out = copy.deepcopy(DEFAULTS)
    if isinstance(data, dict):
        for k in out:
            if k not in data:
                continue
            if k == "sevenTv" and isinstance(data[k], dict):
                for kk in ("enabled", "setId", "includeGlobal"):
                    if kk in data[k]:
                        out[k][kk] = data[k][kk]
            else:
                out[k] = data[k]
    return out


def validate_config(data):
    """Return (clean_config, None) or (None, error_message)."""
    cfg = _merge_defaults(data)
    name = cfg["instanceName"]
    if not isinstance(name, str) or not (0 < len(name) <= 64):
        return None, "instanceName must be a string of 1-64 chars"
    rs = cfg["reactionSet"]
    if (not isinstance(rs, list) or not (1 <= len(rs) <= 24)
            or not all(isinstance(x, str) and 0 < len(x.strip()) <= 16 for x in rs)):
        return None, "reactionSet must be 1-24 short non-blank strings"
    if len(rs) != len(set(rs)):
        return None, "reactionSet must not contain duplicates"
    hs = cfg["historySize"]
    if isinstance(hs, bool) or not isinstance(hs, int) or not (1 <= hs <= 500):
        return None, "historySize must be an integer 1-500"
    stv = cfg["sevenTv"]
    if isinstance(stv, dict) and isinstance(stv.get("setId"), str):
        stv["setId"] = stv["setId"].strip()   # normalize pasted whitespace (a space breaks the 7TV lookup)
    if (not isinstance(stv, dict) or not isinstance(stv.get("enabled"), bool)
            or not isinstance(stv.get("setId"), str) or not stv["setId"]
            or len(stv["setId"]) > 64 or not isinstance(stv.get("includeGlobal"), bool)):
        return None, "sevenTv must be {enabled: bool, setId: non-blank string <=64 chars, includeGlobal: bool}"
    er = cfg["emoteRev"]
    if isinstance(er, bool) or not isinstance(er, int) or not (0 <= er <= 1_000_000_000):
        return None, "emoteRev must be an integer 0-1000000000"
    return cfg, None


def public_subset(cfg):
    """The fields the overlay needs before connecting (no reactionSet — that's in the joined frame)."""
    return {"instanceName": cfg["instanceName"],
            "sevenTv": {"enabled": cfg["sevenTv"]["enabled"], "setId": cfg["sevenTv"]["setId"],
                        "includeGlobal": cfg["sevenTv"]["includeGlobal"]},
            "emoteRev": cfg["emoteRev"]}


def load_config(path):
    """Load + validate; always returns a complete config. Missing/invalid -> defaults."""
    try:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
    except (FileNotFoundError, ValueError, OSError):
        raw = {}
    cfg, err = validate_config(raw)
    return cfg if err is None else copy.deepcopy(DEFAULTS)


def save_config(path, cfg):
    """Atomic write of a (already-validated) config dict."""
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)
