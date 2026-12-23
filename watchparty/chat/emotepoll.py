"""7TV emote sets, refreshed on a timer: the server resolves them, viewers get the merged map."""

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

EMOTE_POLL_SEC = 1200  # 20 min: the default of config emotePollMin, which /admin sets
EMOTE_RETRY_SEC = 60  # retry interval after a failed/partial refresh cycle -- a transient


async def refresh_emotes(app: web.Application) -> bool:
    """One refresh cycle: the default sets (/admin), then every party room's own (its settings).

    Persists the new default rev and tells the rooms on the default map, but only when it actually changed;
    a room with its own sets is told when its map changed. Returns whether the default did.

    If config.json on disk was rejected at startup (config_state.on_disk_ok False -- see make_app), skip the
    save: make_app's log promises the operator their bad file is left untouched to fix, and the poll loop's
    first refresh always looks like a change ({} -> populated), so without this guard that promise breaks
    within seconds of every restart. The in-memory rev still advances and the map is still broadcast/served
    either way -- losing rev persistence in that degraded state is harmless, since clients compare rev with
    !==, not >, so a rev that resets on restart still triggers a refetch.
    """
    fetcher = app[keys.EMOTE_FETCH]
    if fetcher is None:
        return False
    cfg, cache, hub = app[keys.CONFIG], app[keys.EMOTES], app[keys.HUB]
    stv = cfg.get("sevenTv", {})
    enabled = stv.get("enabled", True)
    changed = await cache.refresh(fetcher, stv.get("setIds", []), enabled)
    if changed:
        cfg["emoteRev"] = cache.rev
        state = app[keys.CONFIG_STATE]
        if state["on_disk_ok"]:
            try:
                cfgmod.save_config(app[keys.CONFIG_PATH], cfg)
            except OSError as e:
                log.warning("cannot persist emoteRev (%s); serving new map anyway", e)
        elif not state["warned_unpersisted"]:
            log.warning(
                "not persisting emoteRev: config.json on disk is invalid and was left "
                "untouched for the operator to fix; serving the new map from memory only"
            )
            state["warned_unpersisted"] = True
    rooms_changed = await cache.refresh_rooms(fetcher, room_sets(hub), enabled)
    if changed:
        # every room on the default map (a room with its own sets is told below, if it changed)
        for g, room in list(hub.rooms.items()):
            if g not in cache.rooms:
                await hub._broadcast(room, {"type": "emotes", "rev": cache.rev})
        log.info("emotes updated rev=%d count=%d", cache.rev, len(cache.merged))
    for g in rooms_changed:
        if not (changed and g not in cache.rooms):  # (back on the default: told just above)
            await tell_room(hub, cache, g)
    return changed


def room_sets(hub: Hub) -> dict[str, list[str]]:
    """{group: its own 7TV set ids}, for every party room that has some (its settings)."""
    return {g: list(r.party.meta["emoteSets"]) for g, r in list(hub.rooms.items()) if r.party.meta.get("emoteSets")}


async def tell_room(hub: Hub, cache: EmoteCache, group: str) -> None:
    """A room's map changed: its viewers fetch /emotes.json?room= again."""
    room = hub.rooms.get(group)
    if room is not None:
        merged, _, rev = cache.view(group)
        await hub._broadcast(room, {"type": "emotes", "rev": rev})
        log.info("room emotes updated group=%s rev=%d count=%d", group, rev, len(merged))


async def refresh_room_emotes(app: web.Application, group: str) -> None:
    """Resolve a room's own sets now rather than at the next poll, and tell the room.

    They just changed (in Settings, or a new room with some).
    """
    fetcher = app[keys.EMOTE_FETCH]
    if fetcher is None:
        return
    cache, hub = app[keys.EMOTES], app[keys.HUB]
    enabled = app[keys.CONFIG].get("sevenTv", {}).get("enabled", True)
    for g in await cache.refresh_rooms(fetcher, room_sets(hub), enabled, only=group):
        await tell_room(hub, cache, g)


def _next_poll_delay(app: web.Application) -> float:
    """Seconds to wait before the next refresh attempt.

    Short (EMOTE_RETRY_SEC) after a cycle that failed outright or partially --
    EmoteCache.last_error stays set until a fully-clean cycle clears it. Long
    (EMOTE_POLL_SEC) after a clean success OR while 7TV is administratively disabled.
    Keyed on last_error rather than last_ok: the disabled branch of EmoteCache.refresh
    clears last_error but never sets last_ok, so keying on last_ok would poll every
    EMOTE_RETRY_SEC forever whenever an operator turns 7TV off.

    The retry DOUBLES per consecutive failed cycle, capped at EMOTE_POLL_SEC. A transient
    outage still gets its fast retry, but a PERMANENTLY broken set -- a typo pasted into
    /admin, or a set deleted upstream -- decays back to the normal cadence instead of
    hammering 7tv.io every minute forever. That case is easy to miss because last_error is
    set when ANY of up to 20 ids fails: the healthy sets keep resolving and emotes look
    fine, while the poll runs ~1440 times a day instead of 72.

    min() with the poll interval also covers a second case: config emotePollMin is the
    operator's (/admin), so nothing stops it being set below EMOTE_RETRY_SEC -- without the
    min() a failed cycle would then wait LONGER than a healthy one, which is backwards. The
    exponent is clamped before shifting so a very long outage can't build an astronomically
    large intermediate.
    """
    every = poll_seconds(app[keys.CONFIG])
    cache = app[keys.EMOTES]
    if cache.last_error:
        streak = max(1, min(cache.fail_streak, 20))
        return min(EMOTE_RETRY_SEC * (2 ** (streak - 1)), every)
    return every


def poll_seconds(cfg: Config) -> float:
    """The settings' poll interval (config emotePollMin), in seconds."""
    m = cfg.get("emotePollMin")
    return int(m) * 60 if isinstance(m, int) and not isinstance(m, bool) and m > 0 else EMOTE_POLL_SEC


async def _emote_poll_loop(app: web.Application) -> None:
    """Refresh once immediately (so the first viewer gets a warm map), then on an interval."""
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
    """Owns the 7TV ClientSession + poll task for the app's lifetime."""
    session = None
    if app[keys.EMOTE_FETCH] is None and app[keys.EMOTE_POLL]:
        session = aiohttp.ClientSession()
        app[keys.EMOTE_FETCH] = emotesmod.http_fetcher(session)
    task = asyncio.create_task(_emote_poll_loop(app)) if app[keys.EMOTE_POLL] else None
    pending: set[asyncio.Task[None]] = set()

    def sets_changed(group: str) -> None:  # Hub.emote_sets_changed: PartyRooms calls it (edit, create)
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
