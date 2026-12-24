"""Party copies: the server's one conversion slot, ntfy notices, and the copy cache."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import io
import json
import logging
import os
import re
import secrets
import shutil
import sys
import time
import urllib.parse
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from typing import TYPE_CHECKING, NotRequired, TypedDict

import aiohttp
from aiohttp import web

from watchparty import identity, keys
from watchparty.identity import _TOKEN_RE
from watchparty.media import fmp4
from watchparty.wire import _ITEM_ID_RE, BadBody, _clean_field, read_json_object

if TYPE_CHECKING:
    from watchparty.config import Config
    from watchparty.jsonfile import Json

log = logging.getLogger("watchparty")


# ---- /copies/slot: one party-copy conversion at a time (web/local-copy.js) ----
# A conversion makes Jellyfin write the whole converted movie into its transcode cache (ffmpeg runs
# ~80x ahead) and serve the viewer's download from there, so each one in progress holds about the
# movie's size on the server's disk (a 4K movie: 50-80 GB). The overlay books this one slot before
# it starts one and renews it while downloading; a closed tab stops renewing, the booking lapses
# after COPY_SLOT_TTL_S, and the server then stops that encoding itself -- with the holder's own
# Jellyfin token, kept in memory only while the booking lives -- which deletes Jellyfin's file.
# Originals (/Items/{id}/Download) never touch the cache and need no slot.
COPY_SLOT_TTL_S = 90  # the overlay renews every 30 s
# A booking that goes quiet while the server is still fetching its conversion (a network drop, a
# background tab whose renewals wait a minute) keeps it this much longer before it lapses: stopping
# that fetch throws the conversion away, and the tab, back a minute later, would start over (a new
# fetch is never byte for byte the same file). The tab's next renewal or a new booking picks it up.
COPY_SLOT_QUIET_S = 600
COPY_SLOT_SWEEP_S = 15
COPY_SLOT_BODY_MAX = 12288  # (a conversion URL rides along: ~1-2 KB)
_LEASE_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
_TICKET_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
_DL_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,160}$")


class Download(TypedDict):
    """What names one conversion to Jellyfin: the download's own device and play session."""

    device: str
    session: str


class Lease(TypedDict):
    """A booking of the slot. since, expires, quiet: monotonic seconds; fill: the key of the fetch it started."""

    id: str
    user: str
    token: str | None
    item: str
    name: str
    size: int | None
    dl: NotRequired[Download | None]
    since: float
    expires: float
    quiet: NotRequired[float]
    auto: NotRequired[bool]
    fill: NotRequired[str]


class CopyMeta(TypedDict):
    """<key>.json, beside a cached copy's <key>.mp4."""

    item: str
    name: str
    size: int
    ver: str


class SlotView(TypedDict):
    busy: bool
    user: NotRequired[str]
    name: NotRequired[str]
    item: NotRequired[str]
    secs: NotRequired[int]


class Ticket(TypedDict):
    key: str
    user: str
    exp: float


type Notice = tuple[str, str, int, list[str]]  # (title, message, priority, tags)
type Notify = Callable[[str, str, int, list[str]], Awaitable[object]]
type StopEncoding = Callable[[str, str, str], Awaitable[object]]  # (token, device, session)
type CanSee = Callable[[str, str], Awaitable[bool | None]]  # (token, item): jellyfin_can_see
type FillEnd = Callable[[CopyFill, bool], object]  # (the fetch, is it all here)


class CopySlot:
    """The one conversion slot. No I/O; times are passed in (monotonic seconds)."""

    def __init__(self, ttl: float = COPY_SLOT_TTL_S) -> None:
        self.ttl = ttl
        self.lease: Lease | None = None
        # bookings whose conversion this server already holds whole (CopyCache): the slot is free
        # for the next one, but the holder's tab still renews and frees its booking as usual
        self.retired: dict[str, Lease] = {}

    def view(self, now: float) -> SlotView:
        """What anyone may see: who converts what, for how long."""
        lease = self.lease
        if lease is None:
            return {"busy": False}
        return {
            "busy": True,
            "user": lease["user"],
            "name": lease["name"],
            "item": lease["item"],
            "secs": max(0, int(now - lease["since"])),
        }

    def take(
        self, user: str, token: str | None, item: str, name: str, size: int | None, dl: Download | None, now: float
    ) -> tuple[Lease, Lease | None] | None:
        """-> (its booking, the one it replaced), or None when someone else has the slot (view: who).

        The same account booking the same item again (a reload, a retry) replaces its old booking, which the
        caller then cleans up.
        """
        old = self.lease
        if old is not None and not (old["user"] == user and old["item"] == item):
            return None
        self.lease = {
            "id": secrets.token_urlsafe(18),
            "user": user,
            "token": token,
            "item": item,
            "name": name,
            "size": size,
            "dl": dl,
            "since": now,
            "expires": now + self.ttl,
        }
        return self.lease, old

    def _mine(self, lease_id: object) -> bool:
        lease = self.lease
        return (
            lease is not None
            and isinstance(lease_id, str)
            and bool(_LEASE_RE.match(lease_id))
            and hmac.compare_digest(lease["id"], lease_id)
        )

    def _find(self, lease_id: object) -> Lease | None:
        if self._mine(lease_id):
            return self.lease
        return self.retired.get(lease_id) if isinstance(lease_id, str) else None

    def renew(self, lease_id: object, now: float) -> bool:
        lease = self._find(lease_id)
        if lease is None:
            return False
        lease["expires"] = now + self.ttl
        lease.pop("quiet", None)
        return True

    def quiet(self, now: float, secs: float) -> Lease | None:
        """The current booking ran out but its conversion is still coming in: once, it lives `secs` more.

        -> the booking, or None (none ran out, or it had its grace already).
        """
        lease = self.lease
        if lease is None or lease["expires"] > now or lease.get("quiet") is not None:
            return None
        lease["quiet"], lease["expires"] = now, now + secs
        return lease

    def free(self, lease_id: object) -> Lease | None:
        """-> the freed booking, or None when lease_id is no booking (current or retired)."""
        if self._mine(lease_id):
            lease, self.lease = self.lease, None
            return lease
        return self.retired.pop(lease_id, None) if isinstance(lease_id, str) else None

    def retire(self, lease_id: str) -> bool:
        """The current booking's conversion is all here: the slot is free, the booking lives on."""
        if self.lease is None or not self._mine(lease_id):
            return False
        self.retired[lease_id], self.lease = self.lease, None
        return True

    def expire_retired(self, now: float) -> list[Lease]:
        """-> the retired bookings whose holders stopped renewing."""
        gone = [k for k, v in self.retired.items() if v["expires"] <= now]
        return [self.retired.pop(k) for k in gone]

    def expire(self, now: float) -> Lease | None:
        """-> the booking that lapsed (its holder stopped renewing), or None."""
        lease = self.lease
        if lease is not None and lease["expires"] <= now:
            self.lease = None
            return lease
        return None


async def jellyfin_stop_encoding(token: str, device: str, session: str) -> int | None:
    """Ask Jellyfin to stop (and delete) the encoding of one download: its own device + play session."""
    timeout = aiohttp.ClientTimeout(total=10)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.delete(
                identity.JELLYFIN_URL + "/Videos/ActiveEncodings",
                params={"deviceId": device, "playSessionId": session},
                headers={"Authorization": identity.jellyfin_auth(token)},
            ) as r:
                return r.status
    except Exception:
        return None


# ---- party-copy notices (optional): one ntfy push per conversion milestone ----
# Started, ready, stopped, failed, or its tab stopped checking in -- so whoever runs the server sees
# party copies without reading logs. Off unless /admin has an ntfy server (config ntfyUrl: its base
# URL; JSON publish, the topic in the body), read at each notice. Originals never book the slot, so
# they send nothing. Fire and forget: a slow or dead ntfy never touches a slot response.
COPY_AGAIN_S = 900  # a booking this soon after the same copy's last one ended is a restart
COPY_OUTCOMES = ("done", "stopped", "failed")  # how a free ends: anything else is "stopped" (copies_slot_post)


async def ntfy_publish(cfg: Config, title: str, message: str, priority: int, tags: list[str]) -> int | None:
    """One notice to the settings' ntfy server: its HTTP status, or None (none set, or it failed)."""
    url, token = cfg.get("ntfyUrl") or "", cfg.get("ntfyToken") or ""
    if not url:
        return None
    timeout = aiohttp.ClientTimeout(total=10)
    headers = {"Authorization": "Bearer " + token} if token else {}
    topic = cfg.get("ntfyTopic") or "watchparty"
    body = {"topic": topic, "title": title, "message": message, "priority": priority, "tags": tags}
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.post(url, json=body, headers=headers) as r:
                if r.status >= 300:
                    log.warning("ntfy publish refused: HTTP %d", r.status)
                return r.status
    except Exception as e:
        log.warning("ntfy publish failed: %s", e)
        return None


def _fmt_size(n: float | None) -> str:
    if not n:
        return ""
    return "%.1f GB" % (n / 1e9) if n >= 1e9 else "%d MB" % round(n / 1e6)


def _fmt_took(secs: float) -> str:
    secs = int(secs)
    return "%d min" % (secs // 60) if secs >= 60 else "%d s" % secs


def copy_notice(
    event: str,
    lease: Lease,
    secs: float,
    again: bool = False,
    outcome: str | None = None,
    detail: str = "",
    size: float | None = None,
) -> Notice | None:
    """-> (title, message, priority, tags) for one slot event, or None when it stays silent.

    A `freed` copy is done, failed or (any other outcome) stopped.
    """
    who, name, took = lease["user"], lease["name"], _fmt_took(secs)
    about_size = _fmt_size(size or lease.get("size"))
    if event == "taken":
        if again:
            return who + " is converting a party copy again", name, 2, ["repeat"]
        about = " (about %s)" % about_size if about_size else ""
        if lease.get("auto"):
            return who + " is downloading the next episode", name + about, 2, ["arrow_down"]
        return who + " started a party copy", name + about, 2, ["arrow_down"]
    if event == "lapsed":
        return (
            who + "'s party copy stopped checking in",
            "%s: no word from the tab for %d s, after %s (closed, reloaded or asleep)." % (name, COPY_SLOT_TTL_S, took),
            3,
            ["warning"],
        )
    if event != "freed":
        return None  # replaced: the booking that replaces it says so
    if outcome == "done":
        return (
            who + "'s party copy is ready",
            "%s (%s in %s)" % (name, about_size or "?", took),
            3,
            ["white_check_mark"],
        )
    if outcome == "failed":
        return (
            who + "'s party copy failed",
            "%s%s, after %s" % (name, ": " + detail if detail else "", took),
            3,
            ["x"],
        )
    return who + " stopped a party copy", "%s, after %s" % (name, took), 2, ["stop_button"]


def _copy_notify(
    app: web.Application,
    event: str,
    lease: Lease,
    now: float,
    again: bool = False,
    outcome: str | None = None,
    detail: str = "",
    size: float | None = None,
) -> None:
    send, cfg = app[keys.COPY_NOTIFY], app[keys.CONFIG]
    if send is None and not cfg.get("ntfyUrl"):  # (None: to the ntfy server /admin names, when it names one)
        return
    note = copy_notice(event, lease, now - lease["since"], again, outcome, detail, size)
    if not note:
        return
    task = asyncio.ensure_future(send(*note) if send is not None else ntfy_publish(cfg, *note))
    tasks = app[keys.COPY_TASKS]
    tasks.add(task)
    task.add_done_callback(tasks.discard)


def _copy_size(v: object) -> int | None:
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < 1e13 else None


def _slot_cleanup(
    app: web.Application, lease: Lease, why: str, outcome: str | None = None, detail: str = "", size: int | None = None
) -> None:
    now = time.monotonic()
    cache = app[keys.COPY_CACHE]
    if cache is not None and lease.get("fill"):  # its conversion, if the server is still fetching it
        cache.lease_ended(lease)
    log.info(
        "copy slot %s user=%s item=%s name=%s after=%ds%s%s",
        why,
        lease["user"],
        lease["item"],
        lease["name"],
        int(now - lease["since"]),
        " outcome=" + outcome if outcome else "",
        " why=%r" % detail if detail else "",
    )
    _copy_notify(app, why, lease, now, outcome=outcome, detail=detail, size=size)
    ended = app[keys.COPY_ENDED]
    for k in [k for k, t in ended.items() if now - t > COPY_AGAIN_S]:
        del ended[k]
    ended[(lease["user"], lease["item"])] = now
    dl, token = lease.get("dl"), lease["token"]
    if not (dl and token):
        return
    task = asyncio.ensure_future(app[keys.COPY_CLEANUP](token, dl["device"], dl["session"]))
    tasks = app[keys.COPY_TASKS]
    tasks.add(task)
    task.add_done_callback(tasks.discard)


def _filling(app: web.Application, lease: Lease) -> bool:
    """Whether the server is still fetching this booking's conversion from Jellyfin."""
    cache, fill = app[keys.COPY_CACHE], lease.get("fill")
    ent = cache.entries.get(fill) if cache is not None and fill else None
    return ent is not None and ent.fill is not None and ent.fill.lease_id == lease["id"] and not ent.fill.done


def _slot_lapse(app: web.Application, now: float) -> None:
    slot = app[keys.COPY_SLOT]
    if slot.lease is not None and slot.lease["expires"] <= now and _filling(app, slot.lease):
        lease = slot.quiet(now, COPY_SLOT_QUIET_S)
        if lease is not None:
            log.info(
                "copy slot quiet user=%s item=%s name=%s after=%ds: no word from the tab for %ds, its fetch goes on",
                lease["user"],
                lease["item"],
                lease["name"],
                int(now - lease["since"]),
                COPY_SLOT_TTL_S,
            )
    lapsed = slot.expire(now)
    if lapsed is not None:
        _slot_cleanup(app, lapsed, "lapsed")
    for lease in app[keys.COPY_SLOT].expire_retired(now):
        _slot_cleanup(app, lease, "lapsed")


_NO_STORE = {"Cache-Control": "no-store"}


def _slot_json(data: Mapping[str, object], status: int = 200) -> web.Response:
    return web.json_response(data, status=status, headers=_NO_STORE)


async def copies_rooms_post(request: web.Request) -> web.Response:
    """What the party rooms this viewer may join are on: {token} -> {ok, items: [item id]}.

    A browser keeps a watched copy of one of these (web/local-copy.js sweepWatched; 2026-11-26: a viewer's
    copy of the episode a room was still on was deleted from another room's page, then streamed).
    """
    data = await read_json_object(request, COPY_SLOT_BODY_MAX)
    if isinstance(data, BadBody):
        return _slot_json({"ok": False, "error": data.error}, data.status)
    token = data.get("token")
    token = token if isinstance(token, str) and _TOKEN_RE.match(token) else None
    hub = request.app[keys.HUB]
    user, why = await hub.ident.user(token, data.get("user"), "someone")
    if user is None:
        return _slot_json({"ok": False, "error": why}, identity.refusal_status(why))
    items = sorted(
        {r.party.timeline.item for r in hub.rooms.values() if r.party.timeline.item and r.party.lets_in(user)}
    )
    return _slot_json({"ok": True, "items": items})


def _download(v: object) -> Download | None:
    """What a tab says of its own download, when both ids look like ids."""
    if not isinstance(v, dict):
        return None
    device, session = v.get("device"), v.get("session")
    if not (isinstance(device, str) and isinstance(session, str)):
        return None
    if not (_DL_ID_RE.match(device) and _DL_ID_RE.match(session)):
        return None
    return {"device": device, "session": session}


async def copies_slot_post(request: web.Request) -> web.Response:
    """Book, renew or free the conversion slot.

    The body is JSON read whatever the Content-Type says (local-copy.js sends text/plain); booking needs the
    viewer's Jellyfin token, renew/free the booking id it was given.
    """
    app = request.app
    if not app[keys.CONFIG].get("partyCopies", True):
        return _slot_json({"ok": False, "error": "off"}, 403)
    data = await read_json_object(request, COPY_SLOT_BODY_MAX)
    if isinstance(data, BadBody):
        return _slot_json({"ok": False, "error": data.error}, data.status)
    now = time.monotonic()
    _slot_lapse(app, now)
    slot, op = app[keys.COPY_SLOT], data.get("op")
    if op == "renew":
        ok = slot.renew(data.get("lease"), now)
        return _slot_json({"ok": ok}, 200 if ok else 404)
    if op == "free":
        lease = slot.free(data.get("lease"))
        if lease is not None:
            outcome = data.get("outcome")
            _slot_cleanup(
                app,
                lease,
                "freed",
                # every page says how it ended; one that says something else stopped (no success claimed)
                outcome=outcome if isinstance(outcome, str) and outcome in COPY_OUTCOMES else "stopped",
                detail=_clean_field(data.get("why"), 160),
                size=_copy_size(data.get("bytes")),
            )
        return _slot_json({"ok": lease is not None})
    if op != "take":
        return _slot_json({"ok": False, "error": "op"}, 400)
    item = str(data.get("item") or "").lower()
    if not _ITEM_ID_RE.match(item):
        return _slot_json({"ok": False, "error": "item"}, 400)
    dl = _download(data.get("dl"))
    size = _copy_size(data.get("size"))
    token = data.get("token")
    token = token if isinstance(token, str) and _TOKEN_RE.match(token) else None
    hub = app[keys.HUB]
    user, why = await hub.ident.user(token, data.get("user"), "someone")  # who books is who the token is
    if user is None:
        return _slot_json({"ok": False, "error": why}, identity.refusal_status(why))
    name = _clean_field(data.get("name"), 120) or item
    cache = app[keys.COPY_CACHE]
    src = copy_src(data.get("src"), item) if cache is not None else None
    ent = cache.entries.get(src[1]) if cache is not None and src is not None else None
    if cache is not None and ent is not None:
        # this server has the very same conversion, or is fetching it: no slot, no Jellyfin encoding
        # -- once the viewer's own token shows the item is theirs to see
        if hub.ident.on:
            seen = await app[keys.COPY_ACCESS](token, item) if token else False
            if seen is None:
                return _slot_json({"ok": False, "error": "jellyfin"}, 503)
            if not seen:
                return _slot_json({"ok": False, "error": "auth"}, 403)
        fill = ent.fill
        if fill is None or fill.owner != user:
            log.info(
                "copy %s user=%s item=%s name=%s",
                "from the cache" if fill is None else "joins a fetch",
                user,
                item,
                name,
            )
            return _slot_json(
                {
                    "ok": True,
                    "file": cache.ticket(ent.key, user, now),
                    "ver": ent.ver,
                    "source": "cache" if fill is None else "shared",
                    "size": ent.size if fill is None else None,
                }
            )
        # the same account again while its fetch runs (a reload): its new booking takes the fetch over
        booked = slot.take(user, token, item, name, size, dl, now)
        if booked is not None:
            got, replaced = booked
            if replaced is not None:
                replaced.pop("fill", None)
                _slot_cleanup(app, replaced, "replaced")
            got["fill"], fill.lease_id = ent.key, got["id"]
            got["auto"] = data.get("auto") is True
            log.info("copy slot taken over user=%s item=%s name=%s", user, item, name)
            return _slot_json(
                {
                    "ok": True,
                    "lease": got["id"],
                    "ttl": slot.ttl,
                    "file": cache.ticket(ent.key, user, now),
                    "ver": ent.ver,
                    "source": "shared",
                }
            )
    booked = slot.take(user, token, item, name, size, dl, now)
    if booked is None:
        return _slot_json({"ok": False, "busy": slot.view(now)}, 409)
    got, replaced = booked
    if replaced is not None:
        _slot_cleanup(app, replaced, "replaced")
    got["auto"] = data.get("auto") is True  # the overlay's next-episode download, not a click
    log.info(
        "copy slot taken user=%s item=%s name=%s size=%s%s",
        user,
        item,
        got["name"],
        size,
        " auto" if got["auto"] else "",
    )
    ended = app[keys.COPY_ENDED].get((user, item))
    _copy_notify(
        app, "taken", got, now, again=replaced is not None or (ended is not None and now - ended <= COPY_AGAIN_S)
    )
    out = {"ok": True, "lease": got["id"], "ttl": slot.ttl}
    if cache is not None and src is not None:
        need = size or _copy_size(data.get("sourceSize")) or 0
        refused = cache.refused_now(src[1])
        if not refused and token and await cache.can_start(need):
            # (the runtime the tab has for this item: a tab that lies only refuses its own fill or skips
            # the check on it, and an overlay cached from before sends none: the mfra rule still holds)
            ticks = _copy_size(data.get("runTicks"))
            fill = cache.start(
                src[0],
                src[1],
                item,
                name,
                user,
                token,
                got["id"],
                dl,
                need,
                lambda f, done: _copy_fill_done(app, f, done),
                run_s=ticks / 1e7 if ticks else None,
            )
            got["fill"] = fill.key
            out.update(file=cache.ticket(fill.key, user, now), ver=cache.entries[fill.key].ver, source="jellyfin")
        elif refused:
            log.info(
                "copy cache: not fetching %s again yet (its last fetch came back short) -- the tab fetches it from Jellyfin itself",
                name,
            )
        elif not token:
            log.info("copy cache: no Jellyfin token for %s -- the tab fetches it from Jellyfin itself", name)
        else:
            log.info(
                "copy cache: no room for %s (%s) -- the tab fetches it from Jellyfin itself",
                name,
                _fmt_size(need) or "size unknown",
            )
    return _slot_json(out)


async def _copy_slot_ctx(app: web.Application) -> AsyncIterator[None]:
    """Lapses a booking whose holder stopped renewing (a closed tab) even when nobody asks."""

    async def sweep() -> None:
        while True:
            await asyncio.sleep(COPY_SLOT_SWEEP_S)
            _slot_lapse(app, time.monotonic())

    task = asyncio.create_task(sweep())
    yield
    task.cancel()
    for t in [task] + list(app[keys.COPY_TASKS]):
        t.cancel()
        try:
            await t
        except (asyncio.CancelledError, Exception):
            pass


# ---- the copy cache: one conversion, every viewer (web/local-copy.js) ----
# Each viewer's conversion of a title used to be its own Jellyfin encoding, one at a time (the slot):
# five viewers preparing one movie waited about an hour in turn. With the cache, the server fetches
# a conversion from Jellyfin ONCE, at full speed, into the data volume, and every viewer whose
# browser asks for the very same conversion (the URL Jellyfin gave them, minus its per-viewer ids:
# same item, file, track, codecs, bitrate cap) downloads the file from here -- while it's still being
# fetched, too. Once it's all here, Jellyfin's encoding is stopped (its own copy deleted) and the slot
# is free for the next conversion. Kept up to config copyCacheGb (least recently used first,
# never one being read), and copyCacheDays unread at most; 0 GB turns it off (then each
# tab fetches from Jellyfin as before). Bytes only: who may have them is asked per viewer, with their
# own Jellyfin token. Originals (/Items/{id}/Download) are never cached: they come down as they are.
COPY_CACHE_RESERVE = 20e9  # bytes the disk keeps free after Jellyfin's file AND ours
COPY_TICKET_TTL_S = 6 * 3600
COPY_TICKETS_MAX = 512
COPY_TICKETS_PER_USER = 32  # past it, the user's own oldest goes: one account can't push everyone's out
COPY_READ_CHUNK = 1 << 20
COPY_WRITE_BATCH = 4 << 20
COPY_FILL_READ_S = 300  # Jellyfin silent this long mid-conversion: the fetch has failed
COPY_REFUSED_HOLD_S = 6 * 3600  # a whole conversion short of the runtime isn't fetched again for this long: a
# wrong runtime would fail every time, and a room left open would keep asking
COPY_CUT_HOLD_S = 600  # one cut off may be a passing failure: a shorter wait (a movie in pieces
# has no other way to get it, and streams meanwhile)
# a conversion read this recently is a movie someone is watching in pieces (web/local-copy-roll.js):
# its tab fetches the next part as the movie plays, so evicting it would cut the movie off
COPY_PIN_S = 3 * 3600
# (Jellyfin writes the item id in the URL as a dashed GUID: /videos/85bf5a79-3047-af6a-.../stream.mp4)
_COPY_SRC_RE = re.compile(
    r"^/videos/([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})/stream(\.[a-z0-9]{1,8})?$", re.I
)
_COPY_VER_RE = re.compile(r"^[0-9a-z]{1,32}$")
_COPY_SRC_IDS = {"deviceid", "playsessionid"}  # the viewer's own: not part of what it is
_COPY_SRC_AUTH = {"api_key", "apikey"}  # the token: sent as a header instead


def copy_src(src: object, item: str | None = None) -> tuple[str, str] | None:
    """What to fetch for a party copy's conversion URL, and its cache key.

    A party copy's conversion URL (Jellyfin's TranscodingUrl for one item) -> (the path + query to fetch, its
    cache key), or None for anything else -- only /videos/{item}/stream[.ext].
    """
    if not isinstance(src, str) or len(src) > 8192:
        return None
    u = urllib.parse.urlsplit(src)
    m = _COPY_SRC_RE.match(u.path)
    if u.scheme or u.netloc or not m or (item is not None and m.group(1).replace("-", "").lower() != item):
        return None
    q = urllib.parse.parse_qsl(u.query, keep_blank_values=True)
    fetch = [(k, v) for k, v in q if k.lower() not in _COPY_SRC_AUTH]
    what = sorted((k.lower(), v) for k, v in fetch if k.lower() not in _COPY_SRC_IDS)
    path = "/videos/%s/stream%s" % (m.group(1).replace("-", "").lower(), (m.group(2) or "").lower())
    key = hashlib.sha256((path + "?" + urllib.parse.urlencode(what)).encode()).hexdigest()[:32]
    return u.path + "?" + urllib.parse.urlencode(fetch), key


class CopyFill:
    """The server's one fetch of a conversion from Jellyfin.

    Readers follow `size` (bytes on disk) and wait on `changed` until `done` or `error`.
    """

    def __init__(
        self, key: str, src: str, owner: str, token: str, lease_id: str, dl: Download | None, run_s: float | None = None
    ) -> None:
        self.key, self.src, self.owner, self.token, self.lease_id, self.dl = key, src, owner, token, lease_id, dl
        self.run_s = run_s  # the item's runtime as the booking gave it (None: unknown)
        self.size, self.done = 0, False
        self.error: str | None = None
        self.task: asyncio.Future[None] | None = None
        self.changed = asyncio.Event()

    def poke(self) -> None:
        ev, self.changed = self.changed, asyncio.Event()
        ev.set()


class CopyEntry:
    """One conversion on disk.

    `ver` names this very file: a fetch of the same conversion again (after an eviction) is not byte for byte
    the same, so a download resumes only on its own ver.
    """

    def __init__(
        self,
        key: str,
        path: str,
        item: str = "",
        name: str = "",
        size: int = 0,
        used: float = 0.0,
        fill: CopyFill | None = None,
        need: int = 0,
        ver: str = "",
    ) -> None:
        self.key, self.path, self.item, self.name = key, path, item, name
        self.size, self.used, self.fill, self.need, self.readers = size, used, fill, need, 0
        self.ver = ver or secrets.token_hex(6)
        self.index: fmp4.FragIndex | None = None  # fed as it's fetched; for one on disk, read on first ask
        self.rolled = 0.0  # when it was last read in pieces (/copies/index, a ranged read): pinned a while


def _write_all(f: io.FileIO, b: bytes) -> None:
    mv = memoryview(b)
    while mv:
        mv = mv[f.write(mv) :]


def fill_short(ix: fmp4.FragIndex, run_s: float | None) -> str | None:
    """Why a conversion that came to a clean end isn't all of it, or None.

    Every conversion ends in an mfra (checked on 12 cached copies), which ffmpeg stopped mid-way never writes;
    one stopped cleanly does, so its fragments are also held to the item's runtime, when that's known, with
    the tolerance web/local-copy.js's copy check has. Only for a fragmented mp4 this index could read. Asked
    of a fill only: copies already on disk were stored before it and stay (scan_file sees the same boxes).
    """
    if ix.init_end is None or ix.bad is not None:
        return None
    if not ix.whole():
        return "cut off: no mfra after %d s" % ix.end_s()
    if run_s and run_s - ix.end_s() > max(5, run_s * 0.01):
        return "%d s of a %d s item" % (ix.end_s(), run_s)
    return None


class CopyCache:
    """Converted copies on disk: <key>.mp4 (whole) + <key>.json, <key>.mp4.part while fetching."""

    def __init__(self, path: str, cap_bytes: float, max_age_s: float | None = None, reserve: int | None = None) -> None:
        self.dir, self.cap, self.reserve = path, cap_bytes, reserve
        self.max_age = 30 * 86400 if max_age_s is None else max_age_s
        self.entries: dict[str, CopyEntry] = {}
        self.tickets: dict[str, Ticket] = {}
        self.closing = False
        self.refused: dict[str, float] = {}  # key -> monotonic time its refusal stands until

    def load(self) -> CopyCache:
        os.makedirs(self.dir, exist_ok=True)
        for name in os.listdir(self.dir):
            full = os.path.join(self.dir, name)
            if name.endswith(".part"):  # cut off by a restart: can't be finished
                _unlink(full)
                continue
            if not name.endswith(".mp4"):
                continue
            key = name[:-4]
            meta = _read_meta(os.path.join(self.dir, key + ".json"))
            st = os.stat(full)
            ver = meta.get("ver", "")
            if not _COPY_VER_RE.match(ver):
                ver = "i%x" % st.st_ino  # (cached before vers: the file itself, while it lasts)
            self.entries[key] = CopyEntry(
                key, full, meta.get("item", ""), meta.get("name", ""), st.st_size, st.st_mtime, ver=ver
            )
        for name in os.listdir(self.dir):  # meta without its file
            if name.endswith(".json") and name[:-5] not in self.entries:
                _unlink(os.path.join(self.dir, name))
        self.evict(0)
        return self

    def total(self) -> int:
        return sum(max(e.need, e.fill.size) if e.fill else e.size for e in self.entries.values())

    def _drop(self, e: CopyEntry) -> list[asyncio.Future[None]]:
        """Take a copy out of the cache and delete its files.

        Out of the cache at once (total() counts it no more); its files go in a thread when an event loop runs
        (unlinking a 50-80 GB file can take seconds) -> those deletions' futures, else [].
        """
        self.entries.pop(e.key, None)
        log.info("copy cache: dropped %s (%s)", e.name or e.key, _fmt_size(e.size))
        paths = (e.path, os.path.join(self.dir, e.key + ".json"))
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # (no loop: load() before serving, a plain test)
            for path in paths:
                _unlink(path)
            return []
        return [loop.run_in_executor(None, _unlink, path) for path in paths]

    def evict(self, need: int) -> list[asyncio.Future[None]]:
        """Make room for `need` more bytes, least recently read first.

        Never one being read or fetched, nor one read in pieces in the last COPY_PIN_S (a movie being watched:
        its next part is asked for later). -> the futures of the file deletions still under way (_drop): await
        them before asking the disk how much is free; a caller that only needs the books right (total()) can
        leave them.
        """
        gone: list[asyncio.Future[None]] = []
        now = time.time()
        idle = sorted(
            (e for e in self.entries.values() if e.fill is None and e.readers == 0 and now - e.rolled > COPY_PIN_S),
            key=lambda e: e.used,
        )
        for e in idle:
            if self.max_age and now - e.used > self.max_age:
                gone += self._drop(e)
        for e in idle:
            if self.total() + need <= self.cap:
                break
            if e.key in self.entries:
                gone += self._drop(e)
        return gone

    async def can_start(self, need: int) -> bool:
        if self.closing or self.cap <= 0:  # (copyCacheGb 0: off)
            return False
        gone = self.evict(need)
        if gone:
            await asyncio.gather(*gone)  # (the disk's free space counts the files just dropped)
        if self.total() + need > self.cap:
            return False
        try:
            free = shutil.disk_usage(self.dir).free
        except OSError:
            return False
        reserve = COPY_CACHE_RESERVE if self.reserve is None else self.reserve
        return free >= 2 * need + reserve  # (Jellyfin writes its own file beside ours)

    async def check_room(self, ent: CopyEntry, fill: CopyFill, more: int) -> None:
        """Raise if a fetch that has outgrown its given size no longer fits.

        Raise if a fetch that has outgrown the size its tab gave for it (or gave none) no longer fits: that
        size is the viewer's word, and the disk is shared with the server's own state.
        """
        if fill.size + more <= ent.need:
            return  # (can_start made room for this much)
        gone = self.evict(more)
        if gone:
            await asyncio.gather(*gone)
        reserve = COPY_CACHE_RESERVE if self.reserve is None else self.reserve
        if self.total() + more > self.cap or shutil.disk_usage(self.dir).free < more + reserve:
            self.refused[ent.key] = time.monotonic() + COPY_REFUSED_HOLD_S
            raise IOError("no room for it: larger than the size given")

    def refused_now(self, key: str) -> bool:
        """Was this conversion refused as short lately? The tab then fetches it itself (and checks it)."""
        now = time.monotonic()
        self.refused = {k: t for k, t in self.refused.items() if t > now}
        return key in self.refused

    def ticket(self, key: str, user: str, now: float) -> str:
        for k in [k for k, t in self.tickets.items() if t["exp"] <= now]:
            del self.tickets[k]
        mine = [k for k, t in self.tickets.items() if t["user"] == user]
        if len(mine) >= COPY_TICKETS_PER_USER:
            del self.tickets[mine[0]]
        while len(self.tickets) >= COPY_TICKETS_MAX:
            self.tickets.pop(next(iter(self.tickets)))
        t = secrets.token_urlsafe(18)
        self.tickets[t] = {"key": key, "user": user, "exp": now + COPY_TICKET_TTL_S}
        return t

    def start(
        self,
        src: str,
        key: str,
        item: str,
        name: str,
        owner: str,
        token: str,
        lease_id: str,
        dl: Download | None,
        need: int,
        on_end: FillEnd,
        run_s: float | None = None,
    ) -> CopyFill:
        fill = CopyFill(key, src, owner, token, lease_id, dl, run_s)
        ent = self.entries[key] = CopyEntry(
            key, os.path.join(self.dir, key + ".mp4"), item, name, used=time.time(), fill=fill, need=need
        )
        ix = ent.index = fmp4.FragIndex()
        fill.task = asyncio.ensure_future(self._run(ent, ix, fill, on_end))
        log.info("copy cache: fetching %s from Jellyfin for %s (%s)", name, owner, _fmt_size(need) or "size unknown")
        return fill

    async def _run(self, ent: CopyEntry, ix: fmp4.FragIndex, fill: CopyFill, on_end: FillEnd) -> None:
        loop, tmp, f = asyncio.get_running_loop(), ent.path + ".part", None
        write_fut = None  # a write under way in a thread: f is closed only after it (a cancel doesn't stop it)
        t0 = time.monotonic()
        try:
            f = await loop.run_in_executor(None, lambda: open(tmp, "wb", buffering=0))
            fill.poke()  # (a reader that came before the .part existed waits for it: _open_copy)
            timeout = aiohttp.ClientTimeout(total=None, sock_connect=15, sock_read=COPY_FILL_READ_S)
            async with aiohttp.ClientSession(timeout=timeout) as s:
                hdr = {"Authorization": identity.jellyfin_auth(fill.token)}
                async with s.get(identity.JELLYFIN_URL + fill.src, headers=hdr) as r:
                    if r.status != 200:
                        raise IOError("Jellyfin answered HTTP %d" % r.status)
                    buf = bytearray()
                    async for chunk in r.content.iter_chunked(1 << 18):
                        buf += chunk
                        if len(buf) >= COPY_WRITE_BATCH:
                            data, buf = bytes(buf), bytearray()
                            await self.check_room(ent, fill, len(data))
                            write_fut = loop.run_in_executor(None, _write_all, f, data)
                            await asyncio.shield(write_fut)  # (a cancel must not cancel it: see below)
                            write_fut = None
                            ix.feed(data)
                            fill.size += len(data)
                            fill.poke()
                    if buf:
                        data = bytes(buf)
                        await self.check_room(ent, fill, len(data))
                        write_fut = loop.run_in_executor(None, _write_all, f, data)
                        await asyncio.shield(write_fut)  # (a cancel must not cancel it: see below)
                        write_fut = None
                        ix.feed(data)
                        fill.size += len(data)
            if not fill.size:
                raise IOError("Jellyfin sent nothing")
            short = fill_short(ix, fill.run_s)
            if short:
                self.refused[ent.key] = time.monotonic() + (COPY_REFUSED_HOLD_S if ix.whole() else COPY_CUT_HOLD_S)
                raise IOError(short)
            await loop.run_in_executor(None, f.close)
            f = None
            meta: CopyMeta = {"item": ent.item, "name": ent.name, "size": fill.size, "ver": ent.ver}
            await loop.run_in_executor(
                None, _finish_copy, tmp, ent.path, os.path.join(self.dir, ent.key + ".json"), meta
            )
            ent.size, ent.fill, ent.used = fill.size, None, time.time()
            fill.done = True
            log.info("copy cache: have %s (%s in %s)", ent.name, _fmt_size(fill.size), _fmt_took(time.monotonic() - t0))
        except BaseException as e:
            fill.error = "stopped" if isinstance(e, asyncio.CancelledError) else (str(e) or type(e).__name__)
            if self.entries.get(ent.key) is ent:
                del self.entries[ent.key]
            # The file is closed only once its last write is through (closing it under a thread still
            # writing to it races), then the .part goes, all in threads: a multi-GB unlink blocks.
            # Shielded: a second cancel (shutdown) stops this wait, never the close or the unlink.
            # Every wait here is plain once the first cancel has been delivered.
            await _shielded(write_fut)
            if f is not None:
                await _shielded(loop.run_in_executor(None, _close_quietly, f))
            await _shielded(loop.run_in_executor(None, _unlink, tmp))
            if not isinstance(e, asyncio.CancelledError):
                log.warning("copy cache: fetching %s failed after %s: %s", ent.name, _fmt_size(fill.size), fill.error)
            if isinstance(e, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                fill.poke()
                raise
        finally:
            fill.poke()
        on_end(fill, fill.done)

    def lease_ended(self, lease: Lease) -> None:
        """A booking ended (freed, lapsed, replaced): the fetch it started stops unless it's done."""
        ent = self.entries.get(lease.get("fill"))
        if ent is not None and ent.fill is not None and ent.fill.lease_id == lease["id"] and ent.fill.task:
            ent.fill.task.cancel()

    async def close(self) -> None:
        self.closing = True
        tasks = [e.fill.task for e in list(self.entries.values()) if e.fill and e.fill.task]
        for t in tasks:
            t.cancel()
        for t in tasks:
            try:
                await t
            except BaseException:
                pass


def _unlink(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


def _close_quietly(f: io.FileIO) -> None:
    try:
        f.close()
    except OSError:
        pass


async def _shielded(fut: asyncio.Future[None] | None) -> None:
    """Wait for a thread's work, whatever it raised (a failed write is already the fetch's failure)."""
    if fut is None:
        return
    try:
        await asyncio.shield(fut)
    except Exception:
        pass


def _open_read(path: str) -> io.BufferedReader:
    """open(path, "rb") for a file that may be renamed or deleted while it is read.

    Windows refuses both for a file opened the plain way, and a .part becomes the whole copy under its
    readers.
    """
    if sys.platform != "win32":
        return open(path, "rb")
    import _winapi
    import msvcrt

    share_all = 0x1 | 0x2 | 0x4  # FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
    handle = _winapi.CreateFile(path, _winapi.GENERIC_READ, share_all, 0, _winapi.OPEN_EXISTING, 0, 0)
    return open(msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY), "rb")


async def _open_copy(ent: CopyEntry, fill: CopyFill | None, loop: asyncio.AbstractEventLoop) -> io.BufferedReader:
    """The copy's file for a reader: its .part while the server still fetches it, else the whole one.

    A reader can come before the fetch has made the .part (that open runs in a thread), or while the .part
    becomes the whole file: it waits for the fetch's next step instead of a 404 (seen on Linux, 2026-12-11:
    CI's first run). A fetch that failed, or 30 s without the file, raises OSError.
    """
    if fill is None:
        return await loop.run_in_executor(None, _open_read, ent.path)
    deadline = loop.time() + 30
    while True:
        ev = fill.changed  # (taken before the try: a step between the try and the wait is not missed)
        name = ent.path if fill.done else ent.path + ".part"
        try:
            return await loop.run_in_executor(None, _open_read, name)
        except FileNotFoundError:
            if fill.error or loop.time() >= deadline:
                raise
        try:
            await asyncio.wait_for(ev.wait(), max(0.05, deadline - loop.time()))
        except asyncio.TimeoutError:
            pass


def _read_meta(path: str) -> dict[str, str]:
    """The words of a CopyMeta; {} when there is none to read."""
    try:
        with open(path, encoding="utf-8") as f:
            meta: Json = json.load(f)
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in meta.items() if isinstance(v, str)} if isinstance(meta, dict) else {}


def _finish_copy(tmp: str, path: str, meta_path: str, meta: CopyMeta) -> None:
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f)
    os.replace(tmp, path)


def _copy_fill_done(app: web.Application, fill: CopyFill, done: bool) -> None:
    """The server's fetch ended.

    All here: Jellyfin's encoding (and its file) can go, and the slot is free -- the viewer's tab reads on
    from this server at whatever pace it likes.
    """
    if not done:
        return
    slot = app[keys.COPY_SLOT]
    if slot.retire(fill.lease_id):
        # this stops the encoding now: its booking, when it ends, must not ask Jellyfin a second time
        lease = slot.retired[fill.lease_id]
        if lease.get("dl") == fill.dl:
            lease.pop("dl", None)
    if fill.dl and fill.token:
        task = asyncio.ensure_future(app[keys.COPY_CLEANUP](fill.token, fill.dl["device"], fill.dl["session"]))
        app[keys.COPY_TASKS].add(task)
        task.add_done_callback(app[keys.COPY_TASKS].discard)


async def jellyfin_can_see(token: str, item: str) -> bool | None:
    """Whether this token's account may see the item: True / False, None when Jellyfin can't be asked."""
    timeout = aiohttp.ClientTimeout(total=10)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(
                identity.JELLYFIN_URL + "/Items",
                params={"ids": item, "Limit": "1", "EnableImages": "false"},
                headers={"Authorization": identity.jellyfin_auth(token)},
            ) as r:
                if r.status in (401, 403):
                    return False
                if r.status != 200:
                    return None
                j = await r.json(content_type=None)
                return bool(j and j.get("Items"))
    except Exception:
        return None


async def copies_file(request: web.Request) -> web.StreamResponse:
    """GET ?t=<ticket from /copies/slot> -> the converted copy, as it's fetched if need be.

    A fetch that fails mid-way cuts the connection (never a clean end the tab could take for the whole).
    &from=<byte>&ver=<the ver the slot gave>: the rest of a download that stopped part-way, as 206 -- only
    from that very file; another fetch of it (ver changed) comes whole, as 200, and the tab starts over.
    Query, not a Range header, like the ticket. &to=<byte> (with &ver): only up to there, exclusive -- one
    part of a movie fetched in pieces (web/local-copy-roll.js), as 206, waiting for the fetch from Jellyfin to
    get there if need be.
    """
    cache = request.app[keys.COPY_CACHE]
    q = request.query.get("t", "")
    t = cache.tickets.get(q) if cache is not None and _TICKET_RE.match(q) else None
    if cache is None or t is None or t["exp"] <= time.monotonic():
        return web.Response(status=403, headers=_NO_STORE)
    ent = cache.entries.get(t["key"])
    if ent is None:
        return web.Response(status=404, headers=_NO_STORE)
    fill, loop = ent.fill, asyncio.get_running_loop()
    pos = 0
    if "from" in request.query:
        try:
            pos = int(request.query["from"])
        except ValueError:
            pos = -1
        if pos < 0:
            return web.Response(status=400, headers=_NO_STORE)
        if request.query.get("ver", "") != ent.ver:
            pos = 0
        elif fill is None and pos > ent.size:
            return web.Response(status=416, headers=dict(_NO_STORE, **{"Content-Range": "bytes */%d" % ent.size}))
    stop = None
    if "to" in request.query:
        try:
            stop = int(request.query["to"])
        except ValueError:
            stop = -1
        if stop <= pos or request.query.get("ver", "") != ent.ver:
            return web.Response(status=400 if stop <= pos else 409, headers=_NO_STORE)
        if fill is None:
            if pos >= ent.size:
                return web.Response(status=416, headers=dict(_NO_STORE, **{"Content-Range": "bytes */%d" % ent.size}))
            stop = min(stop, ent.size)
        ent.rolled = time.time()
    try:
        f = await _open_copy(ent, fill, loop)
        if pos:
            await loop.run_in_executor(None, f.seek, pos)
    except OSError:
        return web.Response(status=404, headers=_NO_STORE)
    ent.readers += 1
    ent.used = time.time()
    resp = web.StreamResponse(
        status=206 if pos or stop is not None else 200, headers=dict(_NO_STORE, **{"Content-Type": "video/mp4"})
    )
    if stop is not None:
        resp.content_length = stop - pos  # (cut off, not ended, if the fetch stops short)
        resp.headers["Content-Range"] = "bytes %d-%d/%s" % (pos, stop - 1, ent.size if fill is None else "*")
    elif fill is None:
        resp.content_length = ent.size - pos
        if pos and pos < ent.size:
            resp.headers["Content-Range"] = "bytes %d-%d/%d" % (pos, ent.size - 1, ent.size)
    start, broken = pos, None
    try:
        await resp.prepare(request)
        while True:
            if cache.closing:
                broken = "shutting down"
                break
            have = ent.size if fill is None else fill.size
            if stop is not None:
                if pos >= stop:
                    break
                have = min(have, stop)
                if fill is not None and fill.done and pos >= have and have < stop:
                    broken = "short"  # (the conversion ended before `to`)
                    break
            if pos < have:
                data = await loop.run_in_executor(None, f.read, min(COPY_READ_CHUNK, have - pos))
                if not data:
                    broken = "short read"
                    break
                pos += len(data)
                await resp.write(data)
                continue
            if fill is None or fill.done:
                break
            if fill.error:
                broken = fill.error
                break
            ev = fill.changed
            if pos < fill.size or fill.done or fill.error:
                continue
            try:
                await asyncio.wait_for(ev.wait(), 30)
            except asyncio.TimeoutError:
                pass
        if broken is None:
            await resp.write_eof()
    except (ConnectionResetError, ConnectionError):
        broken = broken or "gone"
    finally:
        ent.readers -= 1
        ent.used = time.time()
        await loop.run_in_executor(None, f.close)
        if fill is None and pos >= ent.size:
            try:
                os.utime(ent.path)  # (least recently READ goes first, across restarts)
            except OSError:
                pass
    # (logged even when the tab is already gone: the access log's size reads 0 for any response
    # that never ended cleanly, whatever was sent -- 2026-10-26 a 22 min download looked empty)
    if broken is not None:
        log.info(
            "copy file to %s cut off at %s%s: %s",
            t["user"],
            _fmt_size(pos) or "0",
            " (from %s)" % _fmt_size(start) if start else "",
            broken,
        )
        if request.transport is not None:
            request.transport.abort()
    return resp


async def copies_index(request: web.Request) -> web.Response:
    """Where each moment of the converted copy is in its bytes.

    GET ?t=<ticket>[&from=n] -> (fmp4.py) {ver, init, frags [[offset, length, start s, length s]] from the
    n-th on, n, end, done, size}. While the server fetches it, only what it has so far (done false): asked
    again, it has more.
    """
    cache = request.app[keys.COPY_CACHE]
    q = request.query.get("t", "")
    t = cache.tickets.get(q) if cache is not None and _TICKET_RE.match(q) else None
    if cache is None or t is None or t["exp"] <= time.monotonic():
        return _slot_json({"ok": False, "error": "ticket"}, 403)
    ent = cache.entries.get(t["key"])
    if ent is None:
        return _slot_json({"ok": False, "error": "gone"}, 404)
    try:
        since = max(0, int(request.query.get("from", "0")))
    except ValueError:
        return _slot_json({"ok": False, "error": "from"}, 400)
    if ent.index is None:
        if ent.fill is not None:
            return _slot_json({"ok": False, "error": "gone"}, 404)
        path = ent.path
        try:
            ent.index = await asyncio.get_running_loop().run_in_executor(None, fmp4.scan_file, path)
        except OSError:
            return _slot_json({"ok": False, "error": "gone"}, 404)
    ent.used = ent.rolled = time.time()
    done = ent.fill is None
    size = ent.size if ent.fill is None else ent.fill.size
    return _slot_json({**ent.index.view(done, since), "ok": True, "ver": ent.ver, "size": size})


async def _copy_cache_ctx(app: web.Application) -> AsyncIterator[None]:
    yield
    cache = app[keys.COPY_CACHE]
    if cache is not None:
        await cache.close()


async def _copy_cache_shutdown(app: web.Application) -> None:
    # on_shutdown too: aiohttp waits for open requests before the cleanup contexts, and a reader
    # following a fetch only ends with it
    cache = app[keys.COPY_CACHE]
    if cache is not None:
        cache.closing = True
        for e in list(cache.entries.values()):
            if e.fill and e.fill.task:
                e.fill.task.cancel()
