"""Watch-party server configuration: defaults, validation, JSON persistence."""

import copy
import json
import re
from watchparty.jsonfile import write_json

DEFAULTS = {
    "instanceName": "Watch Party",
    "reactionSet": ["👍", "❤️", "😂", "😮", "😢", "🔥"],
    "sevenTv": {"enabled": True, "setIds": ["global"]},
    "historySize": 50,
    "emoteRev": 0,
    # STUN servers handed to every caller, so two browsers behind home routers find each other
    # (calls.py). A public one by default: calls then connect the same on a tailnet and through a
    # public proxy or tunnel. [] = none (a tailnet or LAN only, and nothing outside is contacted).
    "callStun": ["stun:stun.cloudflare.com:3478"],
    # the relay probe (relayprobe.py): callers' pages also time test packets through this server
    "relayProbe": False,
    "partyCopies": True,  # viewers may play a party from a copy downloaded ahead (local-copy.js)
    "roomGraceMin": 240,  # an empty party room (`room:` id) keeps its chat + timeline this long
    "jellyfinPublicUrl": "",  # Jellyfin as the party room page (a browser) reaches it; "" = no rooms
}

_PUBLIC_URL_RE = re.compile(r"^https?://[^\s/?#]+(/[^\s?#]*)?$")
_STUN_URL_RE = re.compile(r"^stun:[^\s,]{1,200}$")


def _migrate_seventv(src):
    """Normalize a sevenTv config to {enabled, setIds}. Accepts the new {setIds} shape and the
    legacy {setId, includeGlobal} shape. Non-dict input is passed through so validate rejects it."""
    if not isinstance(src, dict):
        return src
    out = {"enabled": src.get("enabled", DEFAULTS["sevenTv"]["enabled"])}
    if "setIds" in src:
        out["setIds"] = src["setIds"]  # pass through; validate_config type-checks the value
    elif "setId" in src:
        sid = src["setId"]
        out["setIds"] = [sid] + (["global"] if src.get("includeGlobal") and sid != "global" else [])
    else:
        out["setIds"] = list(DEFAULTS["sevenTv"]["setIds"])
    return out


def _merge_defaults(data):
    out = copy.deepcopy(DEFAULTS)
    if isinstance(data, dict):
        for k in out:
            if k not in data:
                continue
            if k == "sevenTv":
                out[k] = _migrate_seventv(data[k])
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
    if (
        not isinstance(rs, list)
        or not (1 <= len(rs) <= 24)
        or not all(isinstance(x, str) and 0 < len(x.strip()) <= 16 for x in rs)
    ):
        return None, "reactionSet must be 1-24 short non-blank strings"
    if len(rs) != len(set(rs)):
        return None, "reactionSet must not contain duplicates"
    hs = cfg["historySize"]
    if isinstance(hs, bool) or not isinstance(hs, int) or not (1 <= hs <= 500):
        return None, "historySize must be an integer 1-500"
    stv = cfg["sevenTv"]
    if not isinstance(stv, dict) or not isinstance(stv.get("enabled"), bool):
        return None, "sevenTv must be {enabled: bool, setIds: [1-20 non-blank ids]}"
    ids = stv.get("setIds")
    if not isinstance(ids, list):
        return None, "sevenTv.setIds must be a list of emote-set ids"
    clean, seen = [], set()
    for x in ids:
        if not isinstance(x, str):
            return None, "sevenTv.setIds entries must be strings"
        s = x.strip()  # normalize pasted whitespace
        if not s or len(s) > 64:
            return None, "sevenTv.setIds entries must be non-blank strings <=64 chars"
        if s not in seen:
            seen.add(s)
            clean.append(s)  # first-wins de-dup preserves order
    # cap on the raw submitted count (pre-dedup): 21 entries is rejected even if <=20 are unique
    if not (1 <= len(ids) <= 20):
        return None, "sevenTv.setIds must have 1-20 entries"
    stv["setIds"] = clean
    er = cfg["emoteRev"]
    if isinstance(er, bool) or not isinstance(er, int) or not (0 <= er <= 1_000_000_000):
        return None, "emoteRev must be an integer 0-1000000000"
    cs = cfg["callStun"]
    if not isinstance(cs, list) or len(cs) > 4 or not all(isinstance(u, str) and _STUN_URL_RE.match(u) for u in cs):
        return None, "callStun must be up to 4 stun: addresses (e.g. stun:stun.cloudflare.com:3478)"
    cfg["callStun"] = list(dict.fromkeys(cs))  # (the same one twice is one)
    if not isinstance(cfg["relayProbe"], bool):
        return None, "relayProbe must be true or false"
    if not isinstance(cfg["partyCopies"], bool):
        return None, "partyCopies must be true or false"
    ju = cfg["jellyfinPublicUrl"]
    if not isinstance(ju, str) or len(ju) > 200 or (ju and not _PUBLIC_URL_RE.match(ju.strip())):
        return None, "jellyfinPublicUrl must be empty or an http(s) address (no query), up to 200 chars"
    cfg["jellyfinPublicUrl"] = ju.strip().rstrip("/")
    rg = cfg["roomGraceMin"]
    if isinstance(rg, bool) or not isinstance(rg, int) or not (2 <= rg <= 10080):
        return None, "roomGraceMin must be an integer 2-10080 (minutes)"
    return cfg, None


def public_subset(cfg):
    """The fields the overlay needs before connecting (no reactionSet — that's in the joined frame)."""
    return {
        "instanceName": cfg["instanceName"],
        "sevenTv": {"enabled": cfg["sevenTv"]["enabled"], "setIds": list(cfg["sevenTv"]["setIds"])},
        "emoteRev": cfg["emoteRev"],
        "partyCopies": cfg["partyCopies"],
        "jellyfinPublicUrl": cfg["jellyfinPublicUrl"],
    }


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
    write_json(path, cfg, mkdir=True, indent=2, ensure_ascii=False)
