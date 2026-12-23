"""A room's own GIFs: added and removed over HTTP (POST /rooms/<id>/gifs, DELETE /rooms/<id>/gifs/<gif>),
their files (GET /gifs/<gif>.<ext>), and what the room hears of it. The rules are chat/gifs.py's; the
list is PartyRoom.gifs, which travels on the signed-in chat socket only (`joined`, `gifs`)."""

import asyncio
import functools
import logging
from aiohttp import web
from watchparty import wire
from watchparty.chat import gifs as rules
from watchparty.chat.gifs import GifRefused
from watchparty.filestore import FileStore
from watchparty.room import timeline as tlmod
from watchparty.room.rooms import PICTURE_HEADERS, _rooms_user

log = logging.getLogger("watchparty")


async def keep_file(files, name, data, check):
    """Write a GIF's bytes to `files`: its entry for the list, which the caller puts there with nothing
    awaited in between. check() raises GifRefused when the set can't take it: asked again once the file is
    written, because meanwhile the set may have filled up, or gone, or the name been taken."""
    check()
    ext, w, h = rules.check_file(data)
    try:
        # (off the event loop: a slow disk must not hold up everyone's playback)
        fid = await asyncio.to_thread(files.add, data, ext)
    except OSError as e:
        log.warning("cannot keep a GIF (%s)", e)
        raise GifRefused(500, "The GIF could not be saved.") from None
    try:
        check()
    except GifRefused:
        files.drop(fid, ext)
        raise
    return {"name": name, "id": fid, "ext": ext, "w": w, "h": h, "size": len(data)}


class RoomGifs:
    """Hub.gifs. A file is written before a list names it, and deleted only once no saved list does: a
    crash in between leaves a file nobody names, which the next start sweeps."""

    def __init__(self, hub, folder=None):
        self.hub = hub
        self.files = FileStore(folder, rules.GIF_TYPES)

    def room_for(self, rid, user):
        """The room, when it is there and `user` may join it; else GifRefused."""
        room = self.hub.rooms.get(tlmod.ROOM_PREFIX + rid)
        if room is None:
            raise GifRefused(404, "This room is gone.")
        if not room.party.lets_in(user):
            raise GifRefused(403, "This room is invite-only.")
        return room

    async def add(self, rid, user, name, data):
        """Put a GIF's bytes in a room under `name`, for whoever `user` is: its entry, or GifRefused."""
        room = self.room_for(rid, user)

        def check():
            if self.room_for(rid, user) is not room:
                raise GifRefused(404, "This room is gone.")
            rules.check_set(rules.ROOM, room.party.gifs, name, len(data))

        gif = dict(await keep_file(self.files, name, data, check), by=user)
        room.party.gifs.append(gif)
        self.hub.save_history()
        log.info("gif added id=%s by=%s name=%s bytes=%d", rid, user, name, len(data))
        await self._tell(room, "add", name, user)
        return dict(gif)

    async def remove(self, rid, user, fid):
        """Take a GIF out of a room: whoever added it may, and the room's creator."""
        room = self.room_for(rid, user)
        gif = next((g for g in room.party.gifs if g["id"] == fid), None)
        if gif is None:
            raise GifRefused(404, "That GIF is gone already.")
        if user not in (gif["by"], room.party.meta.get("by")):
            raise GifRefused(403, "Only who added it, or the room's creator, can remove it.")
        room.party.gifs.remove(gif)
        self.forget([gif])
        log.info("gif removed id=%s by=%s name=%s", rid, user, gif["name"])
        await self._tell(room, "remove", gif["name"], user)

    def forget(self, gifs):
        """The rooms' lists as they are now are saved, then the files of `gifs`, which none names any more,
        go. Not saved: history.json still names them, so they stay (the sweep has them later)."""
        if gifs and self.hub.flush_history():
            for g in gifs:
                self.files.drop(g["id"], g["ext"])

    def sweep(self):
        """At start, once history.json has been read: delete the files no room lists."""
        self.files.sweep({g["id"] for r in self.hub.rooms.values() for g in r.party.gifs})

    async def _tell(self, room, op, name, user):
        nick = self.hub.profiles.get(user)["nick"] or user
        await self.hub._broadcast(
            room, {"type": "gifs", "gifs": room.party.gifs, "op": op, "name": name, "user": user, "nick": nick}
        )


def says_why(handler):
    """A GifRefused out of a route is its answer: the page shows the sentence."""

    @functools.wraps(handler)
    async def route(request):
        try:
            return await handler(request)
        except GifRefused as e:
            return web.Response(status=e.status, text=e.text)

    return route


async def gif_body(request):
    """The file itself, as the request's body."""
    data, why = await wire.read_body(request, rules.GIF_MAX)
    if why == "size":
        raise rules.too_big()
    if data is None:
        raise GifRefused(400, "The file didn't arrive whole. Try again.")
    return data


async def gif_file(request, files):
    """One of `files`. No sign-in is asked (an <img> can't send one): its random id is the key."""
    ext = request.match_info["ext"]
    data = await asyncio.to_thread(files.get, request.match_info["gid"], ext)
    if data is None:
        raise web.HTTPNotFound()
    return web.Response(body=data, content_type=rules.GIF_TYPES[ext], headers=PICTURE_HEADERS)


@says_why
async def gif_post(request):
    """?name=<name>, and the file itself as the body -> its entry in the room's list."""
    user = await _rooms_user(request)
    gifs, rid, name = request.app["hub"].gifs, request.match_info["rid"], request.query.get("name", "")
    rules.check_set(rules.ROOM, gifs.room_for(rid, user).party.gifs, name)  # (before taking in 8 MB for nothing)
    return web.json_response(await gifs.add(rid, user, name, await gif_body(request)))


@says_why
async def gif_delete(request):
    user = await _rooms_user(request)
    await request.app["hub"].gifs.remove(request.match_info["rid"], user, request.match_info["gid"])
    return web.Response(status=204)


async def gif_get(request):
    return await gif_file(request, request.app["hub"].gifs.files)
