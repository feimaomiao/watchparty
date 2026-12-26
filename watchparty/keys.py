from __future__ import annotations

from typing import TYPE_CHECKING, TypedDict

from aiohttp import web

if TYPE_CHECKING:
    import asyncio
    from collections import OrderedDict

    from watchparty.admin import AdminLogins, AdminSession, Auth, LoginThrottle
    from watchparty.call.relayprobe import RelayProbe
    from watchparty.chat.emotes import EmoteCache, Fetcher
    from watchparty.chat.hub import Hub
    from watchparty.config import Config
    from watchparty.identity import AdminCheck, AdminVerdicts, AskInfo, JellyfinFinder
    from watchparty.media.copies import CanSee, CopyCache, CopySlot, Notify, StopEncoding
    from watchparty.media.subsync import SyncState
    from watchparty.profiles import ProfileStore
    from watchparty.telemetry import TelemetryState


class ConfigState(TypedDict):
    on_disk_ok: bool
    warned_unpersisted: bool


CONFIG: web.AppKey[Config] = web.AppKey("config")
CONFIG_PATH: web.AppKey[str] = web.AppKey("config_path")
CONFIG_STATE: web.AppKey[ConfigState] = web.AppKey("config_state")

HUB: web.AppKey[Hub] = web.AppKey("hub")
PROFILES: web.AppKey[ProfileStore] = web.AppKey("profiles")
EMOTES: web.AppKey[EmoteCache] = web.AppKey("emotes")
EMOTE_FETCH: web.AppKey[Fetcher | None] = web.AppKey("emote_fetch")
EMOTE_POLL: web.AppKey[bool] = web.AppKey("emote_poll")

AUTH: web.AppKey[Auth] = web.AppKey("auth")
ADMIN_CACHE: web.AppKey[AdminVerdicts] = web.AppKey("admin_cache")
ADMIN_CHECK: web.AppKey[AdminCheck] = web.AppKey("admin_check")
ADMIN_THROTTLE: web.AppKey[LoginThrottle] = web.AppKey("admin_throttle")
ADMIN_LOGINS: web.AppKey[AdminLogins] = web.AppKey("admin_logins")
ADMIN_SAVE_LOCK: web.AppKey[asyncio.Lock] = web.AppKey("admin_save_lock")
ADMIN_SESSIONS: web.AppKey[dict[str, AdminSession]] = web.AppKey("admin_sessions")
ADMIN_SIGNED_OUT: web.AppKey[dict[str, float]] = web.AppKey("admin_signed_out")
JELLYFIN_FINDER: web.AppKey[JellyfinFinder | None] = web.AppKey("jellyfin_finder")
JELLYFIN_INFO: web.AppKey[AskInfo | None] = web.AppKey("jellyfin_info")

COPY_ACCESS: web.AppKey[CanSee] = web.AppKey("copy_access")
COPY_CACHE: web.AppKey[CopyCache | None] = web.AppKey("copy_cache")
COPY_CLEANUP: web.AppKey[StopEncoding] = web.AppKey("copy_cleanup")
COPY_ENDED: web.AppKey[dict[tuple[str, str], float]] = web.AppKey("copy_ended")
COPY_NOTIFY: web.AppKey[Notify | None] = web.AppKey("copy_notify")
COPY_SLOT: web.AppKey[CopySlot] = web.AppKey("copy_slot")
COPY_TASKS: web.AppKey[set[asyncio.Future[object]]] = web.AppKey("copy_tasks")
SUBSYNC: web.AppKey[SyncState] = web.AppKey("subsync")
SUBS_GZ: web.AppKey[OrderedDict[tuple[str, str], bytes]] = web.AppKey("subs_gz")

PROBE: web.AppKey[RelayProbe] = web.AppKey("probe")
PROBE_SOCKS: web.AppKey[set[web.WebSocketResponse]] = web.AppKey("probe_socks")
TELEMETRY_PATH: web.AppKey[str | None] = web.AppKey("telemetry_path")
TELEMETRY_STATE: web.AppKey[TelemetryState] = web.AppKey("telemetry_state")
