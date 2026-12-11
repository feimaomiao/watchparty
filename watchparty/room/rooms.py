"""Party rooms (spec 2026-10-30): the PartyRooms service (who gets in, create, Edit room, delete, the
homepage's list) and its HTTP routes. A room's own state is party.PartyRoom. The homepage's other
routes are here too: the signed-in viewer's own profile (GET / POST /profile)."""

import logging
import os
import re
import secrets
import time
from aiohttp import web
from watchparty.room import timeline as tlmod

from watchparty import identity
from watchparty import settings
from watchparty import wire
from watchparty.room.party import edit_meta, room_meta, room_name

log = logging.getLogger("watchparty")
_ROOM_ID_RE = re.compile(r"^[a-z0-9]{6,32}$")


_ROOM_ID_CHARS = "abcdefghijkmnpqrstuvwxyz23456789"  # room.js newRoomId's alphabet
ROOMS_MAX = 100  # named (kept) rooms: history.json is rewritten whole at every save
ROOM_DELETED_HOLD_S = 600  # a deleted room's id is refused this long (a late reconnect would re-make it)


ROOMS_BODY_MAX = 16384  # POST /rooms: a name, up to SHOWS_MAX shows and ROOM_ALLOWED_MAX names
PROFILE_BODY_MAX = 2048  # POST /profile: a name (64 characters at most) and a color


async def _rooms_user(request):
    """Who's asking (X-Jellyfin-Token, the room page's own sign-in): their name, or an HTTP error.
    With Jellyfin sign-in checks off (tests), X-Watchparty-User is believed."""
    user, why = await request.app["hub"].ident.user(
        request.headers.get("X-Jellyfin-Token", ""), request.headers.get("X-Watchparty-User"), "guest"
    )
    if why == "jellyfin":
        raise web.HTTPServiceUnavailable(text="can't reach Jellyfin to check the sign-in")
    if why:
        raise web.HTTPUnauthorized(text="sign in")
    return user


async def _rooms_admin(request):
    """Is the caller (X-Jellyfin-Token, already known to be someone's) a Jellyfin administrator? The
    pages then link to /admin. Jellyfin is asked, as for /live.json; no while it can't be, and no with
    sign-in checks off, where nobody has shown who they are."""
    if not request.app["hub"].ident.on:
        return False
    return await identity.check_admin_token(request.app, request.headers.get("X-Jellyfin-Token", "")) is True


class PartyRooms:
    """Every party room's lifecycle, in one place: the hello's admission, create (the homepage), Edit
    room (room-meta), delete, and the homepage's list. Hub.parties; Room.party holds each one's state."""

    def __init__(self, hub):
        self.hub = hub
        self.deleted = {}  # group -> monotonic time its "deleted" stands until (review R5)

    def refuse(self, group, user):
        """Why the hello for `group` is turned away (an error frame), or None: a malformed party room
        id (review R4), a room deleted moments ago (a late reconnect would re-make it: R5), or an
        invite-only room `user` isn't on."""
        if tlmod.is_room(group):
            if not _ROOM_ID_RE.match(group[len(tlmod.ROOM_PREFIX) :]):
                return {"type": "error", "reason": "bad-hello"}
            gone = self.deleted.get(group)
            if gone is not None and gone > time.monotonic():
                return {"type": "error", "reason": "room-deleted"}
        room = self.hub.rooms.get(group)
        if room is not None and room.party is not None and not room.party.lets_in(user):
            return self._not_invited(room.party)
        return None

    @staticmethod
    def _not_invited(party):
        return {
            "type": "error",
            "reason": "not-invited",
            "by": party.meta.get("by", ""),
            "name": party.meta.get("name", ""),
        }

    def full(self):
        """The server keeps ROOMS_MAX named rooms already."""
        return sum(1 for r in self.hub.rooms.values() if r.party is not None and r.party.kept) >= ROOMS_MAX

    def _sets_changed(self, group):
        if self.hub.emote_sets_changed is not None:
            self.hub.emote_sets_changed(group)

    def create(self, user, name, shows, access=None, allowed=None, drop_pause=None, duck=None, emote_sets=None):
        """A named party room (so kept until deleted): its id. ValueError when the server has ROOMS_MAX."""
        hub = self.hub
        if self.full():
            raise ValueError("this server has %d rooms already: delete one first" % ROOMS_MAX)
        name = room_name(name) or (user + "'s room")[:60]
        for _ in range(20):
            rid = "".join(secrets.choice(_ROOM_ID_CHARS) for _ in range(10))
            if tlmod.ROOM_PREFIX + rid not in hub.rooms:
                break
        room = hub.room(tlmod.ROOM_PREFIX + rid)
        room.party.meta = room_meta(
            {
                "name": name,
                "by": user,
                "created": int(time.time()),
                "access": access,
                "allowed": allowed,
                "dropPause": drop_pause,
                "duck": duck,
                "emoteSets": emote_sets,
            }
        )
        room.party.shows_edit("set", who=user, shows=shows if isinstance(shows, list) else [])
        room.active_at = time.time()
        hub._arm_expire(room.group, room)  # (named: nothing to arm; clears any old timer)
        hub.save_history()
        if room.party.meta.get("emoteSets"):
            self._sets_changed(room.group)
        log.info("room created id=%s by=%s shows=%d", rid, user, len(room.party.shows))
        return rid, name

    async def edit(self, room, user, m):
        """room-meta (Edit room's Save, all at once): rename, settings; from its creator, who may join (anyone no
        longer allowed is let go); with `shows`, the whole list. False when nothing changed."""
        party, hub = room.party, self.hub
        meta = edit_meta(party.meta, user, m, time.time())
        new_meta = meta != party.meta
        new_shows = "shows" in m and party.shows_edit("set", who=user, shows=m.get("shows"))
        if not (new_meta or new_shows):
            return False
        if new_meta:
            old_name, old_sets = party.meta.get("name", ""), party.meta.get("emoteSets")
            party.meta = meta
            hub.save_history()
            if meta.get("name", "") != old_name:
                log.info(
                    "room renamed id=%s by=%s %r -> %r",
                    room.group[len(tlmod.ROOM_PREFIX) :],
                    user,
                    old_name,
                    meta.get("name", ""),
                )
            await hub._broadcast(room, {"type": "room-meta", "meta": dict(meta), "user": user})
            if meta.get("emoteSets") != old_sets:
                log.info(
                    "room emote sets id=%s by=%s %s",
                    room.group[len(tlmod.ROOM_PREFIX) :],
                    user,
                    ",".join(meta.get("emoteSets") or []) or "(the server's)",
                )
                self._sets_changed(room.group)
        if new_shows:
            await hub.send_shows(room)
        if new_meta:
            for ws, rec in list(room.clients.items()):
                if not party.lets_in(rec["user"]):
                    hub.let_go(ws, self._not_invited(party))
            # a hold that lost its reason: the setting went off, or who it waits for can't come back
            tl, released = party.timeline, False
            for who in tl.dropped_users():
                if not party.drop_pause or not party.lets_in(who):
                    released = tl.back(wire.now_ms(), hub._players(room), who) or released
            if released:
                await hub._send_timeline(room)
        return True

    def delete(self, rid, user):
        """Delete a party room: everyone in it is told and let go; its chat, shows and place go.
        LookupError: no such room; PermissionError: only its creator may."""
        hub = self.hub
        group = tlmod.ROOM_PREFIX + rid
        room = hub.rooms.get(group) if _ROOM_ID_RE.match(rid) else None
        if room is None or room.party is None:
            raise LookupError(rid)
        by = room.party.meta.get("by")
        if by and user != by:
            raise PermissionError("only the room's creator can delete it")
        hub.rooms.pop(group, None)
        if room.expire is not None:
            room.expire.cancel()
        now = time.monotonic()
        self.deleted = {g: t for g, t in self.deleted.items() if t > now}
        self.deleted[group] = now + ROOM_DELETED_HOLD_S  # a tab reconnecting late can't bring it back
        for ws in list(room.clients):
            hub.let_go(ws, {"type": "room-deleted", "user": user})
        hub.save_history()
        log.info("room deleted id=%s by=%s", rid, user)

    def card(self, rid, room):
        p, tl = room.party, room.party.timeline
        return {
            "id": rid,
            "name": p.meta.get("name", ""),
            "by": p.meta.get("by", ""),
            "kept": p.kept,
            "access": p.meta.get("access", "anyone"),
            "allowed": list(p.meta.get("allowed", [])),
            "people": self.hub._present(room),
            "item": tl.item,
            "phase": tl.phase,
            "pos": tl.position(wire.now_ms()),
            "shows": [dict(x) for x in p.shows],
            "chat": len(room.history),
            "active": int(room.active_at),
        }

    def list_for(self, user):
        """The homepage's room list: every party room `user` may join, people-in-it first, then the most
        recently used (user 10-31: all rooms, to anyone signed in)."""
        cards = [
            self.card(g[len(tlmod.ROOM_PREFIX) :], r)
            for g, r in self.hub.rooms.items()
            if r.party is not None and r.party.lets_in(user)
        ]
        cards.sort(key=lambda c: (-len(c["people"]), -c["active"]))
        return cards


async def rooms_json(request):
    """The homepage's list: {rooms: those the caller may join, admin: they're a Jellyfin administrator}."""
    user = await _rooms_user(request)
    admin = await _rooms_admin(request)
    return web.json_response(
        {"rooms": request.app["hub"].parties.list_for(user), "admin": admin}, headers={"Cache-Control": "no-store"}
    )


async def rooms_create(request):
    """Create a named party room (the homepage): {name, shows: [{series, next} | {movie}], access, allowed,
    dropPause, duck, emoteSets} -> {id, name}."""
    user = await _rooms_user(request)
    body, why = await wire.read_json_body(request, ROOMS_BODY_MAX)
    if why == "size":
        raise web.HTTPRequestEntityTooLarge(max_size=ROOMS_BODY_MAX, actual_size=request.content_length or 0)
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="a JSON object")
    try:
        rid, name = request.app["hub"].parties.create(
            user,
            body.get("name"),
            body.get("shows"),
            body.get("access"),
            body.get("allowed"),
            body.get("dropPause"),
            body.get("duck"),
            body.get("emoteSets"),
        )
    except ValueError as e:
        raise web.HTTPConflict(text=str(e)) from None
    return web.json_response({"id": rid, "name": name})


async def rooms_delete(request):
    user = await _rooms_user(request)
    try:
        request.app["hub"].parties.delete(request.match_info["rid"], user)
    except LookupError:
        raise web.HTTPNotFound() from None
    except PermissionError as e:
        raise web.HTTPForbidden(text=str(e)) from None
    return web.Response(status=204)


def _profile_json(user, prof):
    return web.json_response(
        {"user": user, "nick": prof["nick"], "color": prof["color"]}, headers={"Cache-Control": "no-store"}
    )


async def profile_get(request):
    """The caller's own profile, for a page with no chat socket (the homepage): {user, nick, color}.
    user: the account the server takes them for; nick, color: "" when not set."""
    user = await _rooms_user(request)
    return _profile_json(user, request.app["hub"].profiles.get(user))


async def profile_post(request):
    """Change it: {nick} and/or {color}, each as the chat socket's `nick` / `color` frame carries it and
    under the same rules (Hub.set_nick, Hub.set_color); their open chat sockets and rooms hear it as
    after that frame. -> the profile as it stands now (a dark color comes back lifted)."""
    user = await _rooms_user(request)
    body, why = await wire.read_json_body(request, PROFILE_BODY_MAX)
    if why == "size":
        raise web.HTTPRequestEntityTooLarge(max_size=PROFILE_BODY_MAX, actual_size=request.content_length or 0)
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="a JSON object")
    changes = {k: body[k] for k in ("nick", "color") if k in body}
    return _profile_json(user, await request.app["hub"].edit_profile(user, changes))


# The page keeps a viewer's Jellyfin sign-in (localStorage): no other site may frame it (clickjacking
# its buttons); X-Frame-Options for a browser that reads only the old header. The test harnesses that
# use frames are on this origin. Referrer-Policy: what browsers do anyway, said outright (a room link
# never goes further than this origin).
PAGE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "frame-ancestors 'self'",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
}


async def room_page(request):
    """The party room (web/room.html) at /room and /room/<id>, and the homepage at / (the same page:
    it reads the id from the URL, and with none shows the rooms)."""
    rid = request.match_info.get("rid")
    if rid is not None and not _ROOM_ID_RE.match(rid):
        raise web.HTTPNotFound()
    return web.FileResponse(
        os.path.join(settings.WEB_DIR, "room.html"), headers=dict(PAGE_HEADERS, **{"Cache-Control": "no-cache"})
    )
