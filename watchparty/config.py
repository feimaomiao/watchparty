from __future__ import annotations

import copy
import json
import logging
import re
from typing import TYPE_CHECKING, NotRequired, TypedDict, cast

from watchparty.jsonfile import write_json

if TYPE_CHECKING:
    from watchparty.jsonfile import Json

log = logging.getLogger("watchparty")

DEFAULTS: Config = {
    "instanceName": "Watch Party",
    "reactionSet": ["👍", "❤️", "😂", "😮", "😢", "🔥"],
    "sevenTv": {"enabled": True, "setIds": ["global"]},
    "historySize": 50,
    "emoteRev": 0,
    "callStun": ["stun:stun.cloudflare.com:3478"],
    "relayProbe": False,
    "partyCopies": True,
    "roomGraceMin": 240,
    "jellyfinPublicUrl": "",
    "jellyfinServerUrl": "",
    "jellyfinId": "",
    "jellyfinAuth": True,
    "adminPassword": "",
    "copyCacheGb": 40,
    "copyCacheDays": 30,
    "ffmpeg": "ffmpeg",
    "ntfyUrl": "",
    "ntfyToken": "",
    "ntfyTopic": "watchparty",
    "turnKeyId": "",
    "turnKeyToken": "",
    "turnUrls": [],
    "turnSecret": "",
    "turnTtlS": 86400,
    "turnForce": False,
    "klipyKey": "",
    "clientIpHeader": "X-Forwarded-For",
    "emotePollMin": 20,
}

FILE_ONLY = ("ffmpeg",)

SECRET_KEYS = ("adminPassword", "ntfyToken", "turnKeyToken", "turnSecret", "klipyKey")

_PUBLIC_URL_RE = re.compile(r"^https?://[^\s/?#]+(/[^\s?#]*)?$")
_STUN_URL_RE = re.compile(r"^stun:[^\s,]{1,200}$")
_ICE_URL_RE = re.compile(r"^(stun|turns?):[^\s,]{1,200}$")
_JELLYFIN_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_TOKENISH_RE = re.compile(r"^[\x21-\x7e]{1,512}$")
_KEY_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_KLIPY_KEY_RE = re.compile(r"[A-Za-z0-9_-]{1,128}")
_HEADER_RE = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_TOPIC_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class SevenTv(TypedDict):
    enabled: bool
    setIds: list[str]


class Config(TypedDict):
    instanceName: str
    reactionSet: list[str]
    sevenTv: SevenTv
    historySize: int
    emoteRev: int
    callStun: list[str]
    relayProbe: bool
    partyCopies: bool
    roomGraceMin: int
    jellyfinPublicUrl: str
    jellyfinServerUrl: str
    jellyfinId: str
    jellyfinAuth: bool
    adminPassword: str
    copyCacheGb: float
    copyCacheDays: float
    ffmpeg: str
    ntfyUrl: str
    ntfyToken: str
    ntfyTopic: str
    turnKeyId: str
    turnKeyToken: str
    turnUrls: list[str]
    turnSecret: str
    turnTtlS: int
    turnForce: bool
    klipyKey: str
    clientIpHeader: str
    emotePollMin: int


class PublicConfig(TypedDict):
    instanceName: str
    partyCopies: bool
    jellyfinPublicUrl: str
    subsync: NotRequired[bool]
    build: NotRequired[str]
    jellyfinMin: NotRequired[str]


def _url_or_empty(v: object, max_len: int = 200) -> str | None:
    if not isinstance(v, str) or len(v) > max_len:
        return None
    v = v.strip()
    if not v:
        return ""
    return v.rstrip("/") if _PUBLIC_URL_RE.match(v) else None


def _num(v: object, lo: float, hi: float, integer: bool = True) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float) if not integer else int):
        return None
    return v if lo <= v <= hi else None


def _merge_defaults(data: object) -> dict[str, Json]:
    out: dict[str, Json] = {**copy.deepcopy(DEFAULTS)}
    if isinstance(data, dict):
        for k in out:
            if k in data:
                out[k] = data[k]
    return out


def validate_config(data: object) -> tuple[Config, None] | tuple[None, str]:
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
    clean: list[Json] = []
    seen: set[str] = set()
    for x in ids:
        if not isinstance(x, str):
            return None, "sevenTv.setIds entries must be strings"
        s = x.strip()
        if not s or len(s) > 64:
            return None, "sevenTv.setIds entries must be non-blank strings <=64 chars"
        if s not in seen:
            seen.add(s)
            clean.append(s)
    if not (1 <= len(ids) <= 20):
        return None, "sevenTv.setIds must have 1-20 entries"
    cfg["sevenTv"] = {"enabled": stv["enabled"], "setIds": clean}
    er = cfg["emoteRev"]
    if isinstance(er, bool) or not isinstance(er, int) or not (0 <= er <= 1_000_000_000):
        return None, "emoteRev must be an integer 0-1000000000"
    cs = cfg["callStun"]
    if not isinstance(cs, list) or len(cs) > 4 or not all(isinstance(u, str) and _STUN_URL_RE.match(u) for u in cs):
        return None, "callStun must be up to 4 stun: addresses (e.g. stun:stun.cloudflare.com:3478)"
    cfg["callStun"] = list(dict.fromkeys(cs))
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
    kk = cfg["klipyKey"]
    if not isinstance(kk, str) or (kk and not _KLIPY_KEY_RE.fullmatch(kk)):
        return None, "klipyKey must be empty or a key: up to 128 letters, digits, - and _"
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
    if not isinstance(cfg["ntfyTopic"], str) or not _TOPIC_RE.match(cfg["ntfyTopic"].strip()):
        return None, "ntfyTopic must be 1-64 letters, digits, - or _"
    cfg["ntfyTopic"] = cfg["ntfyTopic"].strip()
    kid = cfg["turnKeyId"]
    if not isinstance(kid, str) or (kid.strip() and not _KEY_ID_RE.match(kid.strip())):
        return None, "turnKeyId must be empty or a key id (letters, digits, - and _)"
    cfg["turnKeyId"] = kid.strip()
    tu = cfg["turnUrls"]
    if isinstance(tu, str):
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
    return cast(Config, cfg), None


def overlay(current: Config, changes: object) -> dict[str, Json]:
    out: dict[str, Json] = {**copy.deepcopy(current)}
    if isinstance(changes, dict):
        for k, v in changes.items():
            if k in DEFAULTS:
                out[k] = v
    return out


def public_subset(cfg: Config) -> PublicConfig:
    return {
        "instanceName": cfg["instanceName"],
        "partyCopies": cfg["partyCopies"],
        "jellyfinPublicUrl": cfg["jellyfinPublicUrl"],
    }


def load_config(path: str) -> Config:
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
        if cfg is not None:
            return cfg
        m = re.match(r"[A-Za-z]*", err or "")
        key = m.group(0) if m else ""
        if key not in raw:
            break
        log.warning("config: %s; %s is at its default until it is fixed or saved in /admin", err, key)
        del raw[key]
    log.warning("config: %s; running with the defaults", err)
    return copy.deepcopy(DEFAULTS)


def save_config(path: str, cfg: Config) -> None:
    write_json(path, cfg, mkdir=True, private=True, indent=2, ensure_ascii=False)
