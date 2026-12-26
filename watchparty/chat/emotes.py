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
FETCH_TIMEOUT = 10

log = logging.getLogger("watchparty.emotes")
ROOM_SET_IDS_MAX = 40


class Emote(TypedDict):
    url: str
    srcset: str
    zw: bool


type EmoteMap = dict[str, Emote]
type Fetcher = Callable[[str], Awaitable[list[Json]]]


class RoomEmotes(TypedDict):
    merged: EmoteMap
    hash: str
    rev: int


class EmoteSnapshot(TypedDict):
    rev: int
    emotes: EmoteMap


def _int_flag(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def build_emote_map(emotes: object) -> EmoteMap:
    """7TV emote-set payload -> EmoteMap.

    Zero-width is either the ActiveEmote bit (flags & 1) or the emote data's (data.flags & 256); real sets carry both.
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
    out: EmoteMap = {}
    for m in maps or []:
        if not isinstance(m, dict):
            continue
        for name in m:
            if name not in out:
                out[name] = m[name]
    return out


def map_hash(emote_map: EmoteMap | None) -> str:
    blob = json.dumps(emote_map or {}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:16]


class EmoteCache:
    def __init__(self, rev: int = 0) -> None:
        self.merged: EmoteMap = {}
        self.hash = map_hash({})
        self.rev = int(rev)
        self.per_set: dict[str, EmoteMap] = {}
        self.last_ok: float | None = None
        self.last_error: str | None = None
        self.fail_streak = 0
        self._lock: asyncio.Lock | None = None
        self.rooms: dict[str, RoomEmotes] = {}
        self.room_per_set: dict[str, EmoteMap] = {}
        self._bodies: dict[tuple[str, int], bytes] = {}

    def body(self, group: str | None = None) -> bytes:
        merged, h, rev = self.view(group)
        key = (h, rev)
        got = self._bodies.get(key)
        if got is None:
            if len(self._bodies) >= max(8, 2 * (len(self.rooms) + 1)):
                self._bodies.clear()
            got = self._bodies[key] = json.dumps({"rev": rev, "emotes": merged}).encode("utf-8")
        return got

    def view(self, group: str | None = None) -> tuple[EmoteMap, str, int]:
        r = self.rooms.get(group) if group else None
        return (r["merged"], r["hash"], r["rev"]) if r else (self.merged, self.hash, self.rev)

    def snapshot(self, group: str | None = None) -> EmoteSnapshot:
        merged, _, rev = self.view(group)
        return {"rev": rev, "emotes": merged}

    async def refresh(self, fetcher: Fetcher, set_ids: list[str], enabled: bool = True) -> bool:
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
                        maps.append(self.per_set.get(sid, {}))
                    else:
                        built = build_emote_map(res)
                        self.per_set[sid] = built
                        maps.append(built)
                self.per_set = {k: v for k, v in self.per_set.items() if k in ids}
                if errors:
                    self.last_error = "; ".join(errors)[:300]
                    self.fail_streak += 1
                    log.warning("emote refresh partial failure (streak %d): %s", self.fail_streak, self.last_error)
                else:
                    self.last_error = None
                    self.fail_streak = 0
                    self.last_ok = time.time()
            else:
                self.last_error = None
                self.fail_streak = 0

            merged = merge_emote_sets(maps)
            h = map_hash(merged)
            if h == self.hash:
                return False
            self.merged, self.hash = merged, h
            self.rev = min(self.rev + 1, 1_000_000_000)
            return True

    async def refresh_rooms(
        self, fetcher: Fetcher, room_sets: dict[str, list[str]], enabled: bool = True, only: str | None = None
    ) -> list[str]:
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
                    log.warning("room emote set %s: %s", sid, res)
                else:
                    self.room_per_set[sid] = build_emote_map(res)
            self.room_per_set = {k: v for k, v in self.room_per_set.items() if k in wanted}
            rooms: dict[str, RoomEmotes] = {}
            for g, ids in room_sets.items():
                have = [i for i in ids if i in self.per_set or i in self.room_per_set]
                if not have:
                    continue
                merged = merge_emote_sets([self.per_set.get(i) or self.room_per_set.get(i) or {} for i in have])
                h = map_hash(merged)
                rooms[g] = {"merged": merged, "hash": h, "rev": int(h[:7], 16) + 1}
            self.rooms = rooms
            return sorted(g for g in set(before) | set(rooms) if before.get(g) != (rooms.get(g) or {}).get("hash"))


def http_fetcher(session: aiohttp.ClientSession) -> Fetcher:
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
