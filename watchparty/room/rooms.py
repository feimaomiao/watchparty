"""Party rooms (spec 2026-10-30): the PartyRooms service and its HTTP routes.

The service is who gets in, create, edit, delete, the homepage's list. A room's own state is
party.PartyRoom. The homepage's other routes are here too: the signed-in viewer's own profile (GET / POST
/profile) and account picture (POST / DELETE /profile/picture), and everyone's pictures (GET
/pictures/<id>.jpg).
"""

from __future__ import annotations

import logging
import os
import secrets
import time
from typing import TYPE_CHECKING, TypedDict

from aiohttp import web

from watchparty import identity, keys, settings, wire
from watchparty import profiles as profilesmod
from watchparty.messages import ErrorOut
from watchparty.room import timeline as tlmod
from watchparty.room.party import edit_meta, room_meta, room_name

if TYPE_CHECKING:
    from collections.abc import Sequence

    from watchparty.chat.gifs import OwnGif
    from watchparty.chat.hub import Hub, Present, Room
    from watchparty.messages import RoomMetaIn
    from watchparty.profiles import Profile
    from watchparty.room.party import Listed, PartyRoom, Theme
    from watchparty.room.timeline import Phase

log = logging.getLogger("watchparty")
_ROOM_ID_RE = tlmod.ROOM_ID_RE


_ROOM_ID_CHARS = "abcdefghijkmnpqrstuvwxyz23456789"  # room.js newRoomId's alphabet
ROOMS_MAX = 100  # named (kept) rooms: history.json is rewritten whole at every save
ROOM_DELETED_HOLD_S = 600  # a deleted room's id is refused this long (a late reconnect would re-make it)


ROOMS_BODY_MAX = 16384  # POST /rooms: a name, up to SHOWS_MAX shows and ROOM_ALLOWED_MAX names
PROFILE_BODY_MAX = 2048  # POST /profile: a name (64 characters at most) and a color


class RoomCard(TypedDict):
    """A room as the homepage lists it."""

    id: str
    name: str
    by: str
    access: str
    allowed: list[str]
    people: list[str]
    who: list[Present]
    item: str | None
    phase: Phase
    shows: list[Listed]
    theme: Theme | None
    active: int


async def _rooms_user(request: web.Request, fresh: bool = False) -> str:
    """Who's asking (X-Jellyfin-Token, the room page's own sign-in): their name, or an HTTP error.

    fresh: Jellyfin is asked now, not taken at its word of up to a minute ago.
    With Jellyfin sign-in checks off (tests), X-Watchparty-User is believed.
    """
    user, why = await request.app[keys.HUB].ident.user(
        request.headers.get("X-Jellyfin-Token", ""), request.headers.get("X-Watchparty-User"), "guest", fresh
    )
    if why == "jellyfin":
        raise web.HTTPServiceUnavailable(text="can't reach Jellyfin to check the sign-in")
    if user is None:
        raise web.HTTPUnauthorized(text="sign in")
    return user


async def _rooms_admin(request: web.Request) -> bool:
    """Whether the caller (X-Jellyfin-Token, already known to be someone's) is a Jellyfin administrator.

    The pages then link to /admin. Jellyfin is asked, as /admin does; no while it can't be, and no with
    sign-in checks off, where nobody has shown who they are.
    """
    if not request.app[keys.HUB].ident.on:
        return False
    return await identity.check_admin_token(request.app, request.headers.get("X-Jellyfin-Token", "")) is True


class PartyRooms:
    """Every party room's lifecycle, in one place (Hub.parties).

    The hello's admission, create (the homepage), edit (room-meta), delete, and the homepage's list.
    Room.party holds each one's state.
    """

    def __init__(self, hub: Hub) -> None:
        self.hub = hub
        self.deleted: dict[str, float] = {}  # group -> monotonic time its "deleted" stands until (review R5)

    def refuse(self, group: str, user: str) -> ErrorOut | None:
        """Why the hello for a party room is turned away (an error frame), or None.

        A room deleted moments ago (a late reconnect would re-make it: R5), or an invite-only room
        `user` isn't on. hub checks the id's form first.
        """
        gone = self.deleted.get(group)
        if gone is not None and gone > time.monotonic():
            return {"type": "error", "reason": "room-deleted"}
        room = self.hub.rooms.get(group)
        if room is not None and not room.party.lets_in(user):
            return self._not_invited(room.party)
        return None

    @staticmethod
    def _not_invited(party: PartyRoom) -> ErrorOut:
        return {
            "type": "error",
            "reason": "not-invited",
            "by": party.meta.get("by", ""),
            "name": party.meta.get("name", ""),
        }

    def full(self) -> bool:
        """The server keeps ROOMS_MAX named rooms already."""
        return sum(1 for r in self.hub.rooms.values() if r.party.kept) >= ROOMS_MAX

    def _sets_changed(self, group: str) -> None:
        if self.hub.emote_sets_changed is not None:
            self.hub.emote_sets_changed(group)

    def create(
        self,
        user: str,
        name: object,
        shows: object,
        access: object = None,
        allowed: object = None,
        drop_pause: object = None,
        duck: object = None,
        emote_sets: object = None,
        theme: object = None,
    ) -> tuple[str, str]:
        """A named party room (so kept until deleted): its id. ValueError when the server has ROOMS_MAX."""
        hub = self.hub
        if self.full():
            raise ValueError("This server has %d rooms already. Delete one first." % ROOMS_MAX)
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
                "theme": theme,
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

    async def edit(self, room: Room, user: str, m: RoomMetaIn) -> bool:
        """room-meta: a change in Settings, This room or Shows.

        Rename, settings; from its creator, who may join (anyone no longer allowed is let go); with
        `shows`, the whole list. False when nothing changed.
        """
        party, hub = room.party, self.hub
        meta = edit_meta(party.meta, user, m)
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
            await hub._broadcast(room, {"type": "room-meta", "meta": meta.copy(), "user": user})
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

    def delete(self, rid: str, user: str) -> None:
        """Delete a party room: everyone in it is told and let go; its chat, shows and place go.

        LookupError: no such room; PermissionError: only its creator may.
        """
        hub = self.hub
        group = tlmod.ROOM_PREFIX + rid
        room = hub.rooms.get(group) if _ROOM_ID_RE.match(rid) else None
        if room is None:
            raise LookupError(rid)
        if user != room.party.meta.get("by"):
            raise PermissionError("Only the room's creator can delete it.")
        hub.rooms.pop(group, None)
        if room.expire is not None:
            room.expire.cancel()
        now = time.monotonic()
        self.deleted = {g: t for g, t in self.deleted.items() if t > now}
        self.deleted[group] = now + ROOM_DELETED_HOLD_S  # a tab reconnecting late can't bring it back
        for ws in list(room.clients):
            hub.let_go(ws, {"type": "room-deleted", "user": user})
        hub.save_history()
        hub.gifs.forget(room.party.gifs)
        log.info("room deleted id=%s by=%s", rid, user)

    def card(self, rid: str, room: Room) -> RoomCard:
        p, tl = room.party, room.party.timeline
        return {
            "id": rid,
            "name": p.meta.get("name", ""),
            "by": p.meta.get("by", ""),
            "access": p.meta.get("access", "anyone"),
            "allowed": list(p.meta.get("allowed", [])),
            "people": self.hub._present(room),
            "who": self.hub.who(room),
            "item": tl.item,
            "phase": tl.phase,
            "shows": [x.copy() for x in p.shows],
            "theme": p.meta.get("theme"),
            "active": int(room.active_at),
        }

    @staticmethod
    def _untouched(room: Room) -> bool:
        """Nobody is in it, and there is nothing to come back to: no name, shows, movie, chat or GIFs."""
        p = room.party
        return not (room.clients or p.kept or p.shows or p.timeline.item or room.history or p.gifs)

    def list_for(self, user: str) -> list[RoomCard]:
        """The homepage's room list: every party room `user` may join.

        People-in-it first, then the most recently used (10-31: all rooms, to anyone signed in). One a wrong
        link opened, and nobody did anything in, isn't listed once they have left.
        """
        cards = [
            self.card(g[len(tlmod.ROOM_PREFIX) :], r)
            for g, r in self.hub.rooms.items()
            if r.party.lets_in(user) and not self._untouched(r)
        ]
        cards.sort(key=lambda c: (-len(c["people"]), -c["active"]))
        return cards


async def rooms_json(request: web.Request) -> web.Response:
    """The homepage's list: {rooms: those the caller may join, admin: they're a Jellyfin administrator}."""
    user = await _rooms_user(request)
    admin = await _rooms_admin(request)
    return web.json_response(
        {"rooms": request.app[keys.HUB].parties.list_for(user), "admin": admin}, headers={"Cache-Control": "no-store"}
    )


async def rooms_create(request: web.Request) -> web.Response:
    """Create a named party room (the homepage) -> {id, name}.

    The body: {name, shows: [{series, next} | {movie}], access, allowed, dropPause, duck, emoteSets, theme}.
    """
    user = await _rooms_user(request)
    body, why = await wire.read_json_body(request, ROOMS_BODY_MAX)
    if why == "size":
        raise web.HTTPRequestEntityTooLarge(max_size=ROOMS_BODY_MAX, actual_size=request.content_length or 0)
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="a JSON object")
    try:
        rid, name = request.app[keys.HUB].parties.create(
            user,
            body.get("name"),
            body.get("shows"),
            body.get("access"),
            body.get("allowed"),
            body.get("dropPause"),
            body.get("duck"),
            body.get("emoteSets"),
            body.get("theme"),
        )
    except ValueError as e:
        raise web.HTTPConflict(text=str(e)) from None
    return web.json_response({"id": rid, "name": name})


async def rooms_delete(request: web.Request) -> web.Response:
    user = await _rooms_user(request)
    try:
        request.app[keys.HUB].parties.delete(request.match_info["rid"], user)
    except LookupError:
        raise web.HTTPNotFound() from None
    except PermissionError as e:
        raise web.HTTPForbidden(text=str(e)) from None
    return web.Response(status=204)


def _profile_json(user: str, prof: Profile, **more: Sequence[OwnGif]) -> web.Response:
    return web.json_response(
        {"user": user, "nick": prof["nick"], "color": prof["color"], "pic": prof["pic"], **more},
        headers={"Cache-Control": "no-store"},
    )


async def profile_get(request: web.Request) -> web.Response:
    """The caller's own profile, for a page with no chat socket (the homepage): {user, nick, color, pic, gifs}.

    user: the account the server takes them for; nick, color, pic (picture_get's id): "" when not set; gifs:
    their own (mygifs.py), which no other answer has.
    """
    user = await _rooms_user(request)
    profiles = request.app[keys.HUB].profiles
    return _profile_json(user, profiles.get(user), gifs=profiles.gifs(user))


async def profile_post(request: web.Request) -> web.Response:
    """Change the caller's own profile: {nick} and/or {color} -> the profile as it stands now.

    Each is as the chat socket's `nick` / `color` frame carries it and under the same rules (Hub.set_nick,
    Hub.set_color); their open chat sockets and rooms hear it as after that frame. A dark color comes back
    lifted.
    """
    user = await _rooms_user(request)
    body, why = await wire.read_json_body(request, PROFILE_BODY_MAX)
    if why == "size":
        raise web.HTTPRequestEntityTooLarge(max_size=PROFILE_BODY_MAX, actual_size=request.content_length or 0)
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="a JSON object")
    changes = {k: body[k] for k in ("nick", "color") if k in body}
    return _profile_json(user, await request.app[keys.HUB].edit_profile(user, changes))


async def profile_picture_post(request: web.Request) -> web.Response:
    """The caller's account picture: the body is the JPEG itself, as the page made it (web/src/home/picture-file.ts).

    Their rooms hear it. -> the profile as it stands now.
    """
    user = await _rooms_user(request)
    data, why = await wire.read_body(request, profilesmod.PICTURE_MAX)
    if why == "size":
        raise web.HTTPRequestEntityTooLarge(
            max_size=profilesmod.PICTURE_MAX, actual_size=request.content_length or profilesmod.PICTURE_MAX + 1
        )
    if data is None or not profilesmod.picture_ok(data):
        raise web.HTTPBadRequest(
            text="a JPEG picture, at most %d px a side" % profilesmod.PICTURE_SIDE_MAX,
        )
    try:
        prof = await request.app[keys.HUB].edit_picture(user, data)
    except OSError as e:
        log.warning("cannot keep an account picture (%s)", e)
        raise web.HTTPInternalServerError(text="the picture could not be saved") from None
    return _profile_json(user, prof)


async def profile_picture_delete(request: web.Request) -> web.Response:
    """No picture again: their initial, as before. -> the profile as it stands now."""
    user = await _rooms_user(request)
    return _profile_json(user, await request.app[keys.HUB].edit_picture(user, None))


# Someone's upload, on the origin that keeps the viewers' sign-ins: it is a picture and nothing else,
# whatever is in it. Kept for good (a new picture is a new address), by the viewer's browser only.
PICTURE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, max-age=31536000, immutable",
}


async def picture_get(request: web.Request) -> web.Response:
    """An account picture. No sign-in is asked (an <img> can't send one): its random id is the key."""
    data = request.app[keys.HUB].profiles.pictures.get(request.match_info["pid"])
    if data is None:
        raise web.HTTPNotFound()
    return web.Response(body=data, content_type="image/jpeg", headers=PICTURE_HEADERS)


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


async def room_page(request: web.Request) -> web.FileResponse:
    """The party room (room.html) at /room and /room/<id>, and the homepage at /.

    The same page: it reads the id from the URL, and with none shows the rooms.
    """
    rid = request.match_info.get("rid")
    if rid is not None and not _ROOM_ID_RE.match(rid):
        raise web.HTTPNotFound()
    return web.FileResponse(
        os.path.join(settings.WEB_DIR, "room.html"),
        headers=dict(PAGE_HEADERS, **{"Cache-Control": "private, no-cache"}),
    )
