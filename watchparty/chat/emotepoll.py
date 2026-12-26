from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from typing import TYPE_CHECKING

import aiohttp
from aiohttp import web

from watchparty import config as cfgmod
from watchparty import keys
from watchparty.chat import emotes as emotesmod

if TYPE_CHECKING:
    from watchparty.chat.emotes import EmoteCache
    from watchparty.chat.hub import Hub
    from watchparty.config import Config

log = logging.getLogger("watchparty")

EMOTE_POLL_SEC = 1200
EMOTE_RETRY_SEC = 60


def _persist_emote_rev(app: web.Application, cfg: Config) -> None:
    state = app[keys.CONFIG_STATE]
    if not state["on_disk_ok"]:
        if not state["warned_unpersisted"]:
            log.warning(
                "not persisting emoteRev: config.json on disk is invalid and was left "
                "untouched for the operator to fix; serving the new map from memory only"
            )
            state["warned_unpersisted"] = True
        return
    try:
        cfgmod.save_config(app[keys.CONFIG_PATH], cfg)
    except OSError as e:
        log.warning("cannot persist emoteRev (%s); serving new map anyway", e)


async def refresh_emotes(app: web.Application) -> bool:
    fetcher = app[keys.EMOTE_FETCH]
    if fetcher is None:
        return False
    cfg, cache, hub = app[keys.CONFIG], app[keys.EMOTES], app[keys.HUB]
    stv = cfg.get("sevenTv", {})
    enabled = stv.get("enabled", True)
    changed = await cache.refresh(fetcher, stv.get("setIds", []), enabled)
    if changed:
        cfg["emoteRev"] = cache.rev
        _persist_emote_rev(app, cfg)
    rooms_changed = await cache.refresh_rooms(fetcher, room_sets(hub), enabled)
    if changed:
        for g, room in list(hub.rooms.items()):
            if g not in cache.rooms:
                await hub._broadcast(room, {"type": "emotes", "rev": cache.rev})
        log.info("emotes updated rev=%d count=%d", cache.rev, len(cache.merged))
    for g in rooms_changed:
        if not (changed and g not in cache.rooms):
            await tell_room(hub, cache, g)
    return changed


def room_sets(hub: Hub) -> dict[str, list[str]]:
    return {g: list(r.party.meta["emoteSets"]) for g, r in list(hub.rooms.items()) if r.party.meta.get("emoteSets")}


async def tell_room(hub: Hub, cache: EmoteCache, group: str) -> None:
    room = hub.rooms.get(group)
    if room is not None:
        merged, _, rev = cache.view(group)
        await hub._broadcast(room, {"type": "emotes", "rev": rev})
        log.info("room emotes updated group=%s rev=%d count=%d", group, rev, len(merged))


async def refresh_room_emotes(app: web.Application, group: str) -> None:
    fetcher = app[keys.EMOTE_FETCH]
    if fetcher is None:
        return
    cache, hub = app[keys.EMOTES], app[keys.HUB]
    enabled = app[keys.CONFIG].get("sevenTv", {}).get("enabled", True)
    for g in await cache.refresh_rooms(fetcher, room_sets(hub), enabled, only=group):
        await tell_room(hub, cache, g)


def _next_poll_delay(app: web.Application) -> float:
    every = poll_seconds(app[keys.CONFIG])
    cache = app[keys.EMOTES]
    if cache.last_error:
        streak = max(1, min(cache.fail_streak, 20))
        return min(EMOTE_RETRY_SEC * (2 ** (streak - 1)), every)
    return every


def poll_seconds(cfg: Config) -> float:
    m = cfg.get("emotePollMin")
    return int(m) * 60 if isinstance(m, int) and not isinstance(m, bool) and m > 0 else EMOTE_POLL_SEC


async def _emote_poll_loop(app: web.Application) -> None:
    while True:
        try:
            await refresh_emotes(app)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.warning("emote poll failed: %s", e)
        await asyncio.sleep(_next_poll_delay(app))


async def _room_refresh_logged(app: web.Application, group: str) -> None:
    try:
        await refresh_room_emotes(app, group)
    except asyncio.CancelledError:
        raise
    except Exception as e:
        log.warning("room emote refresh failed group=%s: %s", group, e)


async def _emote_ctx(app: web.Application) -> AsyncIterator[None]:
    session = None
    if app[keys.EMOTE_FETCH] is None and app[keys.EMOTE_POLL]:
        session = aiohttp.ClientSession()
        app[keys.EMOTE_FETCH] = emotesmod.http_fetcher(session)
    task = asyncio.create_task(_emote_poll_loop(app)) if app[keys.EMOTE_POLL] else None
    pending: set[asyncio.Task[None]] = set()

    def sets_changed(group: str) -> None:
        t = asyncio.create_task(_room_refresh_logged(app, group))
        pending.add(t)
        t.add_done_callback(pending.discard)

    app[keys.HUB].emote_sets_changed = sets_changed
    yield
    for t in list(pending):
        t.cancel()
    if task is not None:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    if session is not None:
        await session.close()
