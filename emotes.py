"""7TV emote-set resolution: fetch, merge, change-detect.

The ONLY module that knows about the 7TV API. The overlay client is a dumb consumer of
the merged map this produces — keep it that way; the logic used to live in both places.
"""
import asyncio, hashlib, json, logging, time

import aiohttp

SEVENTV_SET_URL = "https://7tv.io/v3/emote-sets/{}"
CDN_BASE = "https://cdn.7tv.app/emote/{}/"
FETCH_TIMEOUT = 10          # seconds, per set

log = logging.getLogger("watchparty.emotes")


def _int_flag(value):
    """Flag fields are ints in the 7TV payload; bools would sneak through `& ` as 0/1."""
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def build_emote_map(emotes):
    """7TV emote-set payload -> {name: {"url", "srcset", "zw"}}.

    Zero-width comes from EITHER the ActiveEmote bit (flags & 1) or the Emote-data bit
    (data.flags & 256) — real sets carry both (RainTime, PETPET, SteerR). Dropping
    either check silently breaks overlay-emote stacking.
    """
    out = {}
    if not isinstance(emotes, list):
        return out
    for e in emotes:
        if not isinstance(e, dict):
            continue
        name, eid = e.get("name"), e.get("id")
        if not isinstance(name, str) or not isinstance(eid, str) or not name or not eid:
            continue
        data = e.get("data") if isinstance(e.get("data"), dict) else {}
        zw = bool((_int_flag(e.get("flags")) & 1) or (_int_flag(data.get("flags")) & 256))
        base = CDN_BASE.format(eid)
        out[name] = {"url": base + "1x.webp",
                     "srcset": base + "1x.webp 1x, " + base + "2x.webp 2x",
                     "zw": zw}
    return out


def merge_emote_sets(maps):
    """Merge in priority order (index 0 highest): the first set to define a name wins."""
    out = {}
    for m in maps or []:
        if not isinstance(m, dict):
            continue
        for name in m:
            if name not in out:
                out[name] = m[name]
    return out


def map_hash(emote_map):
    """Stable digest of a merged map. Drives change detection and the /emotes.json ETag,
    so it must be deterministic across restarts — a restart is not a change."""
    blob = json.dumps(emote_map or {}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:16]
