"""7TV emote-set resolution: fetch, merge, change-detect.

The ONLY module that knows about the 7TV API. The overlay client is a dumb consumer of
the merged map this produces — keep it that way; the logic used to live in both places.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, TypedDict

import aiohttp

if TYPE_CHECKING:
    from watchparty.jsonfile import Json

SEVENTV_SET_URL = "https://7tv.io/v3/emote-sets/{}"
CDN_BASE = "https://cdn.7tv.app/emote/{}/"
# 7TV ids are 24-hex ObjectIDs or 26-char ULIDs. The id goes into a URL and a srcset as it is, so
# anything else (a space, a comma, a slash) could add a candidate image on another host.
_EMOTE_ID_RE = re.compile(r"[0-9A-Za-z]{1,40}")
FETCH_TIMEOUT = 10  # seconds, per set

log = logging.getLogger("watchparty.emotes")
ROOM_SET_IDS_MAX = 40  # 7TV sets fetched for party rooms' own lists, all rooms together


class Emote(TypedDict):
    """zw: zero-width, drawn over the emote before it."""

    url: str
    srcset: str
    zw: bool


type EmoteMap = dict[str, Emote]  # by name
type Fetcher = Callable[[str], Awaitable[list[Json]]]  # a set's id -> its emotes, as 7TV lists them


class RoomEmotes(TypedDict):
    merged: EmoteMap
    hash: str
    rev: int


class EmoteSnapshot(TypedDict):
    rev: int
    emotes: EmoteMap


def _int_flag(value: object) -> int:
    """Flag fields are ints in the 7TV payload; bools would sneak through `& ` as 0/1."""
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def build_emote_map(emotes: object) -> EmoteMap:
    """7TV emote-set payload -> {name: {"url", "srcset", "zw"}}.

    Zero-width comes from EITHER the ActiveEmote bit (flags & 1) or the Emote-data bit
    (data.flags & 256) — real sets carry both (RainTime, PETPET, SteerR). Dropping
    either check silently breaks overlay-emote stacking.
    """
    out: EmoteMap = {}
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
        out[name] = {"url": base + "1x.webp", "srcset": base + "1x.webp 1x, " + base + "2x.webp 2x", "zw": zw}
    return out


def merge_emote_sets(maps: list[EmoteMap] | None) -> EmoteMap:
    """Merge in priority order (index 0 highest): the first set to define a name wins."""
    out: EmoteMap = {}
    for m in maps or []:
        if not isinstance(m, dict):
            continue
        for name in m:
            if name not in out:
                out[name] = m[name]
    return out


def map_hash(emote_map: EmoteMap | None) -> str:
    """Stable digest of a merged map.

    Drives change detection and the /emotes.json ETag, so it must be deterministic across restarts — a
    restart is not a change.
    """
    blob = json.dumps(emote_map or {}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:16]


class EmoteCache:
    """Holds the merged emote map served to clients.

    Keeps a per-set last-known-good so a transient 7TV failure can never blank emotes
    for every live viewer at once — a set that fails to fetch contributes whatever it
    contributed last time, not {}.
    """

    def __init__(self, rev: int = 0) -> None:
        self.merged: EmoteMap = {}
        self.hash = map_hash({})
        self.rev = int(rev)
        self.per_set: dict[str, EmoteMap] = {}  # set_id -> last successfully resolved map
        self.last_ok: float | None = None  # epoch seconds of last fully-successful refresh
        self.last_error: str | None = None
        self.fail_streak = 0  # consecutive cycles with any failure; drives poll backoff
        self._lock: asyncio.Lock | None = None  # created lazily (see refresh)
        # Party rooms with their own sets (Settings, This room): group -> {"merged", "hash", "rev"}. A room
        # with none, or not resolved yet, gets the default map above.
        self.rooms: dict[str, RoomEmotes] = {}
        self.room_per_set: dict[str, EmoteMap] = {}  # set_id -> last-known-good, for ids only rooms use
        # /emotes.json's body, encoded once per map: (hash, rev) -> UTF-8 JSON bytes. A changed map
        # has a new hash or rev, so an old body is never served; the bound drops ones no room uses.
        self._bodies: dict[tuple[str, int], bytes] = {}

    def body(self, group: str | None = None) -> bytes:
        """snapshot(group) as UTF-8 JSON bytes, encoded once per (hash, rev)."""
        merged, h, rev = self.view(group)
        key = (h, rev)
        got = self._bodies.get(key)
        if got is None:
            if len(self._bodies) >= max(8, 2 * (len(self.rooms) + 1)):
                self._bodies.clear()
            got = self._bodies[key] = json.dumps({"rev": rev, "emotes": merged}).encode("utf-8")
        return got

    def view(self, group: str | None = None) -> tuple[EmoteMap, str, int]:
        """(merged, hash, rev) that `group`'s viewers get: its own sets' map, else the default."""
        r = self.rooms.get(group) if group else None
        return (r["merged"], r["hash"], r["rev"]) if r else (self.merged, self.hash, self.rev)

    def snapshot(self, group: str | None = None) -> EmoteSnapshot:
        """The /emotes.json body."""
        merged, _, rev = self.view(group)
        return {"rev": rev, "emotes": merged}

    async def refresh(self, fetcher: Fetcher, set_ids: list[str], enabled: bool = True) -> bool:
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
            maps: list[EmoteMap] = []
            if enabled:
                results = await asyncio.gather(*[fetcher(i) for i in ids], return_exceptions=True)
                errors: list[str] = []
                for sid, res in zip(ids, results, strict=True):
                    if isinstance(res, BaseException):
                        errors.append("%s: %s" % (sid, res))
                        maps.append(self.per_set.get(sid, {}))  # last-known-good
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
                    log.warning("emote refresh partial failure (streak %d): %s", self.fail_streak, self.last_error)
                else:
                    self.last_error = None
                    self.fail_streak = 0
                    self.last_ok = time.time()
            else:
                # Clear the error too: leaving a stale one would make the admin status line
                # read "0 emotes loaded · last error: ..." when nothing is actually wrong.
                self.last_error = None
                self.fail_streak = 0

            merged = merge_emote_sets(maps)
            h = map_hash(merged)
            if h == self.hash:
                return False
            self.merged, self.hash = merged, h
            self.rev = min(self.rev + 1, 1_000_000_000)  # matches config.py's emoteRev range
            return True

    async def refresh_rooms(
        self, fetcher: Fetcher, room_sets: dict[str, list[str]], enabled: bool = True, only: str | None = None
    ) -> list[str]:
        """Resolve each party room's own sets (`room_sets`: group -> [set ids]).

        Returns the groups whose map changed (new, different, or back to the default). `only`: fetch
        just that group's ids now (its settings just changed them); the others keep what they have.

        Ids the default list has come from `per_set` (refresh just fetched them). At most
        ROOM_SET_IDS_MAX other ids are fetched in all, so rooms can't make the server poll 7tv.io
        without bound. A room's rev comes from its map's hash: deterministic across restarts and unequal
        to the last one whenever the map changes (viewers compare revs with !==).
        """
        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            before = {g: r["hash"] for g, r in self.rooms.items()}
            if not enabled:
                self.rooms, self.room_per_set = {}, {}
                return sorted(before)
            wanted: list[str] = []
            for g in sorted(room_sets):
                for sid in room_sets[g]:
                    if sid not in self.per_set and sid not in wanted:
                        wanted.append(sid)
            dropped = wanted[ROOM_SET_IDS_MAX:]
            if dropped:
                log.warning("room emote sets over the cap of %d: not fetching %s", ROOM_SET_IDS_MAX, ", ".join(dropped))
            wanted = wanted[:ROOM_SET_IDS_MAX]
            fetch = [i for i in wanted if only is None or i in room_sets.get(only, ())]
            results = await asyncio.gather(*[fetcher(i) for i in fetch], return_exceptions=True)
            for sid, res in zip(fetch, results, strict=True):
                if isinstance(res, BaseException):
                    log.warning("room emote set %s: %s", sid, res)  # keeps its last-known-good
                else:
                    self.room_per_set[sid] = build_emote_map(res)
            self.room_per_set = {k: v for k, v in self.room_per_set.items() if k in wanted}
            rooms: dict[str, RoomEmotes] = {}
            for g, ids in room_sets.items():
                have = [i for i in ids if i in self.per_set or i in self.room_per_set]
                if not have:
                    continue  # nothing resolved yet: the default map until it is
                merged = merge_emote_sets([self.per_set.get(i) or self.room_per_set.get(i) or {} for i in have])
                h = map_hash(merged)
                rooms[g] = {"merged": merged, "hash": h, "rev": int(h[:7], 16) + 1}
            self.rooms = rooms
            return sorted(g for g in set(before) | set(rooms) if before.get(g) != (rooms.get(g) or {}).get("hash"))


def http_fetcher(session: aiohttp.ClientSession) -> Fetcher:
    """Bind a real 7TV fetcher to an aiohttp ClientSession (see EmoteCache.refresh)."""

    async def fetch(set_id: str) -> list[Json]:
        url = SEVENTV_SET_URL.format(set_id)
        timeout = aiohttp.ClientTimeout(total=FETCH_TIMEOUT)
        async with session.get(url, timeout=timeout) as r:
            r.raise_for_status()
            data: Json = await r.json()
        emotes_list = data.get("emotes") if isinstance(data, dict) else None
        if not isinstance(emotes_list, list):
            raise ValueError("7TV set %s: no emotes list in response" % set_id)
        return emotes_list

    return fetch
