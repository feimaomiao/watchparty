"""Party rooms (spec 2026-10-30): names, who may join, the homepage's room list, create/delete."""
import logging, os, re, secrets, time
from aiohttp import web
import timeline as tlmod

import settings
import wire
from wire import _clean_field, _display_name

log = logging.getLogger("watchparty")
_ROOM_ID_RE = re.compile(r"^[a-z0-9]{6,32}$")


def room_name(v):
    return _clean_field(v, 60).strip() if isinstance(v, str) else ""


ROOM_ALLOWED_MAX = 50


def room_allowed(v):
    """Who may join an invite-only room: Jellyfin user names, cleaned, no repeats."""
    out = []
    for n in v if isinstance(v, list) else []:
        n = _clean_field(n, 64).strip() if isinstance(n, str) else ""
        if n and n not in out:
            out.append(n)
    return out[:ROOM_ALLOWED_MAX]


def room_meta(d):
    """A party room's {name, by, created, access, allowed}, each only when set. A name keeps the room
    until it's deleted; `by` (its creator) and who may join don't depend on it (review R1: clearing the
    name once dropped the creator and the guest list, so any guest could take an invite-only room).
    access "list": only `by` and the names in `allowed` may join (user 10-31); else anyone signed in."""
    if not isinstance(d, dict):
        return {}
    m, name, by, c = {}, room_name(d.get("name")), _clean_field(d.get("by"), 64), d.get("created")
    if name:
        m["name"] = name
    if by:
        m["by"] = by
        m["created"] = int(c) if isinstance(c, (int, float)) and not isinstance(c, bool) else 0
    if d.get("access") == "list":
        m["access"], m["allowed"] = "list", room_allowed(d.get("allowed"))
    return m


def room_lets_in(room, user):
    """Whether `user` may join this room: anyone, unless it's a named invite-only room (its creator
    and the names on its list)."""
    m = getattr(room, "meta", None) or {}
    return m.get("access") != "list" or user == m.get("by") or user in m.get("allowed", [])


_ROOM_ID_CHARS = "abcdefghijkmnpqrstuvwxyz23456789"      # room.js newRoomId's alphabet
ROOMS_MAX = 100                  # named (kept) rooms: history.json is rewritten whole at every save
ROOM_DELETED_HOLD_S = 600        # a deleted room's id is refused this long (a late reconnect would re-make it)


async def _rooms_user(request):
    """Who's asking the room list (X-Jellyfin-Token, the room page's own sign-in): their name, or an
    HTTP error. With Jellyfin sign-in checks off (tests), X-Watchparty-User is believed."""
    hub = request.app["hub"]
    if hub.identify is None:
        return _clean_field(request.headers.get("X-Watchparty-User"), 64) or "guest"
    name = await hub._whoami(request.headers.get("X-Jellyfin-Token", ""))
    if name is None:
        raise web.HTTPServiceUnavailable(text="can't reach Jellyfin to check the sign-in")
    if not name:
        raise web.HTTPUnauthorized(text="sign in")
    return name


def _room_card(rid, room):
    tl = room.timeline
    seen, people = set(), []
    for rec in room.clients.values():
        if rec["user"] not in seen:
            seen.add(rec["user"])
            people.append(_display_name(rec))
    return {"id": rid, "name": room.meta.get("name", ""), "by": room.meta.get("by", ""), "kept": bool(room.meta.get("name")),
            "access": room.meta.get("access", "anyone"), "allowed": list(room.meta.get("allowed", [])),
            "people": people, "item": tl.item, "phase": tl.phase, "pos": tl.position(wire.now_ms()),
            "shows": [dict(x) for x in tl.shows], "chat": len(room.history), "active": int(room.active_at)}


async def rooms_json(request):
    """The homepage's room list: every party room on the server, people-in-it first, then the
    most recently used (user 10-31: all rooms, to anyone signed in)."""
    user = await _rooms_user(request)
    hub = request.app["hub"]
    cards = [_room_card(g[len(tlmod.ROOM_PREFIX):], r) for g, r in hub.rooms.items()
             if tlmod.is_room(g) and r.timeline is not None and room_lets_in(r, user)]
    cards.sort(key=lambda c: (-len(c["people"]), -c["active"]))
    return web.json_response({"rooms": cards}, headers={"Cache-Control": "no-store"})


async def rooms_create(request):
    """Create a named party room (the homepage): {name, shows: [{series, next}]} -> {id}. Named, so it
    stays until someone deletes it."""
    user = await _rooms_user(request)
    try:
        body = await request.json()
    except Exception:
        raise web.HTTPBadRequest(text="JSON body")
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="JSON object")
    hub = request.app["hub"]
    if sum(1 for r in hub.rooms.values() if r.meta.get("name")) >= ROOMS_MAX:
        raise web.HTTPConflict(text="this server has %d rooms already: delete one first" % ROOMS_MAX)
    name = room_name(body.get("name")) or (user + "'s room")[:60]
    for _ in range(20):
        rid = "".join(secrets.choice(_ROOM_ID_CHARS) for _ in range(10))
        if tlmod.ROOM_PREFIX + rid not in hub.rooms:
            break
    room = hub.room(tlmod.ROOM_PREFIX + rid)
    room.meta = room_meta({"name": name, "by": user, "created": int(time.time()),
                           "access": body.get("access"), "allowed": body.get("allowed")})
    room.timeline.shows_edit("set", who=user, shows=body.get("shows") if isinstance(body.get("shows"), list) else [])
    room.active_at = time.time()
    hub._arm_expire(room.group, room)                # (named: nothing to arm; clears any old timer)
    hub.save_history()
    log.info("room created id=%s by=%s shows=%d", rid, user, len(room.timeline.shows))
    return web.json_response({"id": rid, "name": name})


async def rooms_delete(request):
    """Delete a party room (Edit room): everyone in it is told and let go; its chat, shows and place go."""
    user = await _rooms_user(request)
    rid = request.match_info["rid"]
    hub = request.app["hub"]
    group = tlmod.ROOM_PREFIX + rid
    room = hub.rooms.get(group) if _ROOM_ID_RE.match(rid) else None
    if room is None:
        raise web.HTTPNotFound()
    if room.meta.get("by") and user != room.meta["by"]:
        raise web.HTTPForbidden(text="only the room's creator can delete it")
    hub.rooms.pop(group, None)
    if room.expire is not None:
        room.expire.cancel()
    now = time.monotonic()
    hub.deleted = {g: t for g, t in hub.deleted.items() if t > now}
    hub.deleted[group] = now + ROOM_DELETED_HOLD_S       # a tab reconnecting late can't bring it back
    for ws in list(room.clients):
        hub.let_go(ws, {"type": "room-deleted", "user": user})
    hub.save_history()
    log.info("room deleted id=%s by=%s", rid, user)
    return web.Response(status=204)


async def room_page(request):
    """The party room (web/room.html) at /room and /room/<id>, and the homepage at / (the same page:
    it reads the id from the URL, and with none shows the rooms)."""
    rid = request.match_info.get("rid")
    if rid is not None and not _ROOM_ID_RE.match(rid):
        raise web.HTTPNotFound()
    return web.FileResponse(os.path.join(settings.WEB_DIR, "room.html"), headers={"Cache-Control": "no-cache"})
