"""Watch-party server configuration: defaults, validation, JSON persistence."""

import copy
import json
import logging
import re
from typing import Any

from watchparty.jsonfile import write_json

log = logging.getLogger("watchparty")

DEFAULTS: dict[str, Any] = {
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
    # ---- Jellyfin (identity.py JellyfinFinder) ----
    # The address viewers' browsers reach Jellyfin at ("" = no rooms). The server uses it too when it
    # can reach it, else it finds its own way to the same Jellyfin (by jellyfinId, which /admin learns
    # from the browser): Jellyfin on the Docker host, or on this machine.
    "jellyfinPublicUrl": "",
    "jellyfinServerUrl": "",  # optional: where this server reaches Jellyfin, when it can't find it
    "jellyfinId": "",  # Jellyfin's server Id, as the admin's browser saw it at jellyfinPublicUrl
    # Off: each chat socket's own user name is trusted and /admin takes adminPassword instead (README
    # Security). Turned off only in this file: /admin can only turn it on (admin._save). adminPassword is kept hashed (admin.hash_password); a plain one typed into this file
    # is hashed at the next start.
    "jellyfinAuth": True,
    "adminPassword": "",
    # ---- party copies ----
    "copyCacheGb": 40,  # disk for converted copies (copies/ beside this file); 0 = no cache
    "copyCacheDays": 30,  # a cached copy nobody read for this long is deleted; 0 = the size limit only
    "ffmpeg": "ffmpeg",  # for the subtitle check; "" = none
    # an ntfy server to tell about each party copy (copies.py ntfy_publish); "" = no notices
    "ntfyUrl": "",
    "ntfyToken": "",
    "ntfyTopic": "watchparty",
    # ---- calls: a TURN relay (calls.Turn), for the networks where browsers can't meet directly ----
    "turnKeyId": "",  # Cloudflare Realtime TURN: the key's id ...
    "turnKeyToken": "",  # ... and its API token (wins over the next two)
    "turnUrls": [],  # turn:/turns: (and more stun:) URLs of a TURN server of your own
    "turnSecret": "",  # ... and its shared secret (coturn static-auth-secret)
    "turnTtlS": 86400,  # what a TURN credential lasts
    "turnForce": False,  # every call through the relay (when one is handed out), never direct
    # ---- the server ----
    "clientIpHeader": "X-Forwarded-For",  # the header with a viewer's address (CF-Connecting-IP behind Cloudflare)
    "emotePollMin": 20,  # minutes between 7TV refreshes
    # wire numbers (telemetry.py's net sampler): Tailscale's per-peer byte counters beside the players'
    # own rows. Off unless Tailscale runs on this host (in a container: its LocalAPI proof mounted, docs/telemetry.md).
    "netSampler": False,
    # where that Tailscale is, set only in this file (FILE_ONLY): the program this server runs, the file
    # it reads the LocalAPI's token from, the host it sends that token to. "" = the usual place,
    # natively (macOS) or in a container (telemetry.set_tailscale).
    "tailscaleBin": "",
    "tailscaleProofGlob": "",
    "tailscaleApiHost": "",
}

# Set only in config.json, by whoever runs the server, never from /admin (which every Jellyfin
# administrator opens): a program the server runs, a file it reads a token from, a host it sends one to.
FILE_ONLY = ("ffmpeg", "tailscaleBin", "tailscaleProofGlob", "tailscaleApiHost")

# Never shown back by /admin, never in /config.json: a form that leaves one out keeps it.
SECRET_KEYS = ("adminPassword", "ntfyToken", "turnKeyToken", "turnSecret")

_PUBLIC_URL_RE = re.compile(r"^https?://[^\s/?#]+(/[^\s?#]*)?$")
_STUN_URL_RE = re.compile(r"^stun:[^\s,]{1,200}$")
_ICE_URL_RE = re.compile(r"^(stun|turns?):[^\s,]{1,200}$")
_JELLYFIN_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_TOKENISH_RE = re.compile(r"^[\x21-\x7e]{1,512}$")  # one printable word: an API token or a secret
_KEY_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")  # a Cloudflare key's id (it goes into an API path)
_HEADER_RE = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_TOPIC_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_API_HOST_RE = re.compile(r"^[A-Za-z0-9.:\[\]-]{0,253}$")  # a host name or an IPv4/IPv6 address, or ""


def _url_or_empty(v, max_len=200):
    """A clean http(s) address with no trailing slash, "" kept; None when it is neither."""
    if not isinstance(v, str) or len(v) > max_len:
        return None
    v = v.strip()
    if not v:
        return ""
    return v.rstrip("/") if _PUBLIC_URL_RE.match(v) else None


def _num(v, lo, hi, integer=True):
    if isinstance(v, bool) or not isinstance(v, (int, float) if not integer else int):
        return None
    return v if lo <= v <= hi else None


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
    if not isinstance(cfg["turnForce"], bool):
        return None, "turnForce must be true or false"
    if not isinstance(cfg["partyCopies"], bool):
        return None, "partyCopies must be true or false"
    for k in ("jellyfinPublicUrl", "jellyfinServerUrl", "ntfyUrl"):
        u = _url_or_empty(cfg[k])
        if u is None:
            return None, k + " must be empty or an http(s) address (no query), up to 200 chars"
        cfg[k] = u
    ji = cfg["jellyfinId"]
    ji = ji.strip().lower().replace("-", "") if isinstance(ji, str) else None
    if ji is None or (ji and not _JELLYFIN_ID_RE.match(ji)):
        return None, "jellyfinId must be empty or Jellyfin's server Id (32 hex digits)"
    cfg["jellyfinId"] = ji
    if not isinstance(cfg["jellyfinAuth"], bool):
        return None, "jellyfinAuth must be true or false"
    for k in ("ntfyToken", "turnKeyToken", "turnSecret"):
        v = cfg[k]
        if not isinstance(v, str) or (v and not _TOKENISH_RE.match(v)):
            return None, k + " must be empty or one word of printable characters, up to 512"
    pw = cfg["adminPassword"]
    if not isinstance(pw, str) or len(pw) > 1024 or re.search(r"[\x00-\x1f\x7f]", pw):
        return None, "adminPassword must be text, up to 1024 chars"
    rg = cfg["roomGraceMin"]
    if isinstance(rg, bool) or not isinstance(rg, int) or not (2 <= rg <= 10080):
        return None, "roomGraceMin must be an integer 2-10080 (minutes)"
    if _num(cfg["copyCacheGb"], 0, 100000, integer=False) is None:
        return None, "copyCacheGb must be a number 0-100000 (GB; 0 = no cache)"
    if _num(cfg["copyCacheDays"], 0, 3650, integer=False) is None:
        return None, "copyCacheDays must be a number 0-3650 (days; 0 = the size limit only)"
    ff = cfg["ffmpeg"]
    if not isinstance(ff, str) or len(ff) > 256 or any(c in ff for c in "\r\n\t\0"):
        return None, "ffmpeg must be a command name or path, up to 256 chars (empty: none)"
    cfg["ffmpeg"] = ff.strip()
    if not isinstance(cfg["netSampler"], bool):
        return None, "netSampler must be true or false"
    for k in ("tailscaleBin", "tailscaleProofGlob"):
        v = cfg[k]
        if not isinstance(v, str) or len(v) > 256 or re.search(r"[\x00-\x1f\x7f]", v):
            return None, "%s must be a path, up to 256 chars (empty: the usual place)" % k
        cfg[k] = v.strip()
    th = cfg["tailscaleApiHost"]
    if not isinstance(th, str) or not _API_HOST_RE.match(th.strip()):
        return None, "tailscaleApiHost must be a host name or address (empty: the usual one)"
    cfg["tailscaleApiHost"] = th.strip()
    if not isinstance(cfg["ntfyTopic"], str) or not _TOPIC_RE.match(cfg["ntfyTopic"].strip()):
        return None, "ntfyTopic must be 1-64 letters, digits, - or _"
    cfg["ntfyTopic"] = cfg["ntfyTopic"].strip()
    kid = cfg["turnKeyId"]
    if not isinstance(kid, str) or (kid.strip() and not _KEY_ID_RE.match(kid.strip())):
        return None, "turnKeyId must be empty or a key id (letters, digits, - and _)"
    cfg["turnKeyId"] = kid.strip()
    tu = cfg["turnUrls"]
    if isinstance(tu, str):  # (a hand-written config may give them comma-separated)
        tu = [u.strip() for u in tu.split(",") if u.strip()]
    if not isinstance(tu, list) or len(tu) > 8 or not all(isinstance(u, str) and _ICE_URL_RE.match(u) for u in tu):
        return None, "turnUrls must be up to 8 turn:, turns: or stun: addresses"
    cfg["turnUrls"] = list(dict.fromkeys(tu))
    if _num(cfg["turnTtlS"], 600, 604800) is None:
        return None, "turnTtlS must be an integer 600-604800 (seconds)"
    if not isinstance(cfg["clientIpHeader"], str) or not _HEADER_RE.match(cfg["clientIpHeader"].strip()):
        return None, "clientIpHeader must be a header name (letters, digits and -)"
    cfg["clientIpHeader"] = cfg["clientIpHeader"].strip()
    if _num(cfg["emotePollMin"], 1, 1440) is None:
        return None, "emotePollMin must be an integer 1-1440 (minutes)"
    return cfg, None


def overlay(current, changes):
    """What /admin's save makes of the config: the keys it sent over the current ones. A key it left
    out keeps its value (a page that predates a setting, a secret nobody retyped)."""
    out = copy.deepcopy(current)
    if isinstance(changes, dict):
        for k, v in changes.items():
            if k in DEFAULTS:
                out[k] = v
    return out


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
    """Load + validate; always returns a complete config. No file, or not JSON: the defaults. A setting
    that fails its check is at its default (and logged); the others are kept, so one bad hand edit
    can't take the admin password, Jellyfin sign-in being off or Jellyfin's Id with it."""
    try:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
    except FileNotFoundError:
        raw = {}
    except (ValueError, OSError) as e:
        log.warning("config: %s can't be read (%s); running with the defaults", path, e)
        raw = {}
    raw = dict(raw) if isinstance(raw, dict) else {}
    for _ in range(len(DEFAULTS) + 1):
        cfg, err = validate_config(raw)
        if err is None:
            return cfg
        m = re.match(r"[A-Za-z]*", err)
        key = m.group(0) if m else ""  # (every message starts with its setting's name)
        if key not in raw:
            break
        log.warning("config: %s; %s is at its default until it is fixed or saved in /admin", err, key)
        del raw[key]
    log.warning("config: %s; running with the defaults", err)
    return copy.deepcopy(DEFAULTS)


def save_config(path, cfg):
    """Atomic write of a (already-validated) config dict."""
    write_json(path, cfg, mkdir=True, indent=2, ensure_ascii=False)
