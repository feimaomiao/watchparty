"""7TV emote sets, refreshed on a timer: the server resolves them, viewers get the merged map."""
import asyncio, logging, os
import aiohttp
from watchparty import config as cfgmod
from watchparty.chat import emotes as emotesmod

log = logging.getLogger("watchparty")

EMOTE_POLL_SEC = int(os.environ.get("WATCHPARTY_EMOTE_POLL_SEC", "1200"))   # 20 min
EMOTE_RETRY_SEC = 60   # retry interval after a failed/partial refresh cycle -- a transient


async def refresh_emotes(app):
    """One refresh cycle. Persists the new rev and tells every connected client, but only
    when the resolved map actually changed.

    If config.json on disk was rejected at startup (config_state.on_disk_ok False -- see
    make_app), skip the save: make_app's log promises the operator their bad file is left
    untouched to fix, and the poll loop's first refresh always looks like a change ({} ->
    populated), so without this guard that promise breaks within seconds of every restart.
    The in-memory rev still advances and the map is still broadcast/served either way --
    losing rev persistence in that degraded state is harmless, since clients compare rev
    with !==, not >, so a rev that resets on restart still triggers a refetch.
    """
    fetcher = app["emote_fetch"]
    if fetcher is None:
        return False
    cfg, cache = app["config"], app["emotes"]
    stv = cfg.get("sevenTv", {})
    changed = await cache.refresh(fetcher, stv.get("setIds", []), stv.get("enabled", True))
    if not changed:
        return False
    cfg["emoteRev"] = cache.rev
    state = app["config_state"]
    if state["on_disk_ok"]:
        try:
            cfgmod.save_config(app["config_path"], cfg)
        except OSError as e:
            log.warning("cannot persist emoteRev (%s); serving new map anyway", e)
    elif not state["warned_unpersisted"]:
        log.warning("not persisting emoteRev: config.json on disk is invalid and was left "
                    "untouched for the operator to fix; serving the new map from memory only")
        state["warned_unpersisted"] = True
    await app["hub"].broadcast_all({"type": "emotes", "rev": cache.rev})
    log.info("emotes updated rev=%d count=%d", cache.rev, len(cache.merged))
    return True


def _next_poll_delay(app):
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

    min() with EMOTE_POLL_SEC also covers a second case: WATCHPARTY_EMOTE_POLL_SEC is an
    operator-tunable env var (see README), so nothing stops it being set below
    EMOTE_RETRY_SEC -- without the min() a failed cycle would then wait LONGER than a
    healthy one, which is backwards. The exponent is clamped before shifting so a very long
    outage can't build an astronomically large intermediate.
    """
    cache = app["emotes"]
    if cache.last_error:
        streak = max(1, min(cache.fail_streak, 20))
        return min(EMOTE_RETRY_SEC * (2 ** (streak - 1)), EMOTE_POLL_SEC)
    return EMOTE_POLL_SEC


async def _emote_poll_loop(app):
    """Refresh once immediately (so the first viewer gets a warm map), then on an interval."""
    while True:
        try:
            await refresh_emotes(app)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.warning("emote poll failed: %s", e)
        await asyncio.sleep(_next_poll_delay(app))


async def _emote_ctx(app):
    """Owns the 7TV ClientSession + poll task for the app's lifetime."""
    session = None
    if app["emote_fetch"] is None and app["emote_poll"]:
        session = aiohttp.ClientSession()
        app["emote_fetch"] = emotesmod.http_fetcher(session)
    task = asyncio.create_task(_emote_poll_loop(app)) if app["emote_poll"] else None
    yield
    if task is not None:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    if session is not None:
        await session.close()
