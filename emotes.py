"""7TV emote-set resolution: fetch, merge, change-detect.

The ONLY module that knows about the 7TV API. The overlay client is a dumb consumer of
the merged map this produces — keep it that way; the logic used to live in both places.
"""
import asyncio, hashlib, json, logging, re, time

import aiohttp

SEVENTV_SET_URL = "https://7tv.io/v3/emote-sets/{}"
CDN_BASE = "https://cdn.7tv.app/emote/{}/"
# 7TV ids are 24-hex ObjectIDs or 26-char ULIDs. The id goes into a URL and a srcset as it is, so
# anything else (a space, a comma, a slash) could add a candidate image on another host.
_EMOTE_ID_RE = re.compile(r"[0-9A-Za-z]{1,40}")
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
        if not isinstance(name, str) or not isinstance(eid, str) or not name or not _EMOTE_ID_RE.fullmatch(eid):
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


class EmoteCache:
    """Holds the merged emote map served to clients.

    Keeps a per-set last-known-good so a transient 7TV failure can never blank emotes
    for every live viewer at once — a set that fails to fetch contributes whatever it
    contributed last time, not {}.
    """

    def __init__(self, rev=0):
        self.merged = {}
        self.hash = map_hash({})
        self.rev = int(rev)
        self.per_set = {}          # set_id -> last successfully resolved map
        self.last_ok = None        # epoch seconds of last fully-successful refresh
        self.last_error = None
        self.fail_streak = 0       # consecutive cycles with any failure; drives poll backoff
        self._lock = None          # asyncio.Lock, created lazily (see refresh)

    def snapshot(self):
        """The /emotes.json body."""
        return {"rev": self.rev, "emotes": self.merged}

    async def refresh(self, fetcher, set_ids, enabled=True):
        """Resolve `set_ids` through `fetcher`; returns True if the merged map changed.

        `rev` is bumped ONLY on a real change — otherwise every poll would rewrite
        config.json and push a pointless invalidation to every connected client.

        Serialized by a lock: a background poll (Task 3) and an admin-triggered refresh
        (Task 4) can overlap in time, and interleaving their mutations of `per_set` /
        `merged` / `hash` / `rev` would let one call's write torn-read/clobber the other's.
        The lock is created lazily on first use rather than in __init__, since EmoteCache()
        may be constructed at app-build time before any event loop is running — lazy
        creation sidesteps needing to prove that's safe on every Python version this runs on.
        """
        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            ids = list(set_ids or [])
            if enabled:
                results = await asyncio.gather(*[fetcher(i) for i in ids], return_exceptions=True)
                maps, errors = [], []
                for sid, res in zip(ids, results):
                    if isinstance(res, BaseException):
                        errors.append("%s: %s" % (sid, res))
                        maps.append(self.per_set.get(sid, {}))     # last-known-good
                    else:
                        built = build_emote_map(res)
                        self.per_set[sid] = built
                        maps.append(built)
                self.per_set = {k: v for k, v in self.per_set.items() if k in ids}
                if errors:
                    self.last_error = "; ".join(errors)[:300]
                    # Counts CYCLES, not failed sets: one bad id among good ones still means
                    # this cycle wasn't clean, and a permanently bad id must not hold the
                    # poll loop at its retry interval forever (see _next_poll_delay).
                    self.fail_streak += 1
                    log.warning("emote refresh partial failure (streak %d): %s",
                                self.fail_streak, self.last_error)
                else:
                    self.last_error = None
                    self.fail_streak = 0
                    self.last_ok = time.time()
            else:
                # Clear the error too: leaving a stale one would make the admin status line
                # read "0 emotes loaded · last error: ..." when nothing is actually wrong.
                maps = []
                self.last_error = None
                self.fail_streak = 0

            merged = merge_emote_sets(maps)
            h = map_hash(merged)
            if h == self.hash:
                return False
            self.merged, self.hash = merged, h
            self.rev = min(self.rev + 1, 1_000_000_000)   # matches config.py's emoteRev range
            return True


def http_fetcher(session):
    """Bind a real 7TV fetcher to an aiohttp ClientSession (see EmoteCache.refresh)."""
    async def fetch(set_id):
        url = SEVENTV_SET_URL.format(set_id)
        timeout = aiohttp.ClientTimeout(total=FETCH_TIMEOUT)
        async with session.get(url, timeout=timeout) as r:
            r.raise_for_status()
            data = await r.json()
        emotes_list = (data or {}).get("emotes")
        if not isinstance(emotes_list, list):
            raise ValueError("7TV set %s: no emotes list in response" % set_id)
        return emotes_list
    return fetch
