"""A room's own GIFs over HTTP: added, removed, their files, and what the room hears of it.

POST /rooms/<id>/gifs adds, DELETE /rooms/<id>/gifs/<gif> removes, GET /gifs/<gif>.<ext> serves a file. The
rules are chat/gifs.py's; the list is PartyRoom.gifs, which travels on the signed-in chat socket only (`joined`,
`gifs`).
"""

from __future__ import annotations

import asyncio
import functools
import logging
from typing import TYPE_CHECKING, Literal

from aiohttp import web

from watchparty import keys, wire
from watchparty.chat import gifs as rules
from watchparty.chat.gifs import Gif, GifRefused
from watchparty.filestore import FileStore
from watchparty.room import timeline as tlmod
from watchparty.room.rooms import PICTURE_HEADERS, _rooms_user

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from watchparty.chat.gifs import OwnGif
    from watchparty.chat.hub import Hub, Room

log = logging.getLogger("watchparty")


async def keep_file(files: FileStore, name: str, data: bytes, check: Callable[[], None]) -> OwnGif:
    """Write a GIF's bytes to `files`: its entry for the list, which the caller puts there at once.

    At once: with nothing awaited in between. check() raises GifRefused when the set can't take it: asked
    again once the file is written, because meanwhile the set may have filled up, or gone, or the name been
    taken.
    """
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
    """The rooms' own GIFs and their files (Hub.gifs).

    A file is written before a list names it, and deleted only once no saved list does: a crash in between
    leaves a file nobody names, which the next start sweeps.
    """

    def __init__(self, hub: Hub, folder: str | None = None) -> None:
        self.hub = hub
        self.files = FileStore(folder, rules.GIF_TYPES)

    def room_for(self, rid: str, user: str) -> Room:
        """The room, when it is there and `user` may join it; else GifRefused."""
        room = self.hub.rooms.get(tlmod.ROOM_PREFIX + rid)
        if room is None:
            raise GifRefused(404, "This room is gone.")
        if not room.party.lets_in(user):
            raise GifRefused(403, "This room is invite-only.")
        return room

    async def add(self, rid: str, user: str, name: str, data: bytes) -> Gif:
        """Put a GIF's bytes in a room under `name`, for whoever `user` is: its entry, or GifRefused."""
        room = self.room_for(rid, user)

        def check() -> None:
            if self.room_for(rid, user) is not room:
                raise GifRefused(404, "This room is gone.")
            rules.check_set(rules.ROOM, room.party.gifs, name, len(data))

        gif = Gif(**await keep_file(self.files, name, data, check), by=user)
        room.party.gifs.append(gif)
        self.hub.save_history()
        log.info("gif added id=%s by=%s name=%s bytes=%d", rid, user, name, len(data))
        await self._tell(room, "add", name, user)
        return gif.copy()

    async def remove(self, rid: str, user: str, fid: str) -> None:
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

    def forget(self, gifs: list[Gif]) -> None:
        """The rooms' lists as they are now are saved, then the files of `gifs`, which none names any more, go.

        Not saved: history.json still names them, so they stay (the sweep has them later).
        """
        if gifs and self.hub.flush_history():
            for g in gifs:
                self.files.drop(g["id"], g["ext"])

    def sweep(self) -> None:
        """At start, once history.json has been read: delete the files no room lists."""
        self.files.sweep({g["id"] for r in self.hub.rooms.values() for g in r.party.gifs})

    async def _tell(self, room: Room, op: Literal["add", "remove"], name: str, user: str) -> None:
        nick = self.hub.profiles.get(user)["nick"] or user
        await self.hub._broadcast(
            room, {"type": "gifs", "gifs": room.party.gifs, "op": op, "name": name, "user": user, "nick": nick}
        )


type Handler = Callable[[web.Request], Awaitable[web.Response]]


def says_why(handler: Handler) -> Handler:
    """A GifRefused out of a route is its answer: the page shows the sentence."""

    @functools.wraps(handler)
    async def route(request: web.Request) -> web.Response:
        try:
            return await handler(request)
        except GifRefused as e:
            return web.Response(status=e.status, text=e.text)

    return route


async def gif_body(request: web.Request) -> bytes:
    """The file itself, as the request's body."""
    data, why = await wire.read_body(request, rules.GIF_MAX)
    if why == "size":
        raise rules.too_big()
    if data is None:
        raise GifRefused(400, "The file didn't arrive whole. Try again.")
    return data


async def gif_file(request: web.Request, files: FileStore) -> web.Response:
    """One of `files`. No sign-in is asked (an <img> can't send one): its random id is the key."""
    ext = request.match_info["ext"]
    data = await asyncio.to_thread(files.get, request.match_info["gid"], ext)
    if data is None:
        raise web.HTTPNotFound()
    return web.Response(body=data, content_type=rules.GIF_TYPES[ext], headers=PICTURE_HEADERS)


@says_why
async def gif_post(request: web.Request) -> web.Response:
    """?name=<name>, and the file itself as the body -> its entry in the room's list."""
    user = await _rooms_user(request)
    gifs, rid, name = request.app[keys.HUB].gifs, request.match_info["rid"], request.query.get("name", "")
    rules.check_set(rules.ROOM, gifs.room_for(rid, user).party.gifs, name)  # (before taking in 8 MB for nothing)
    return web.json_response(await gifs.add(rid, user, name, await gif_body(request)))


@says_why
async def gif_delete(request: web.Request) -> web.Response:
    user = await _rooms_user(request)
    await request.app[keys.HUB].gifs.remove(request.match_info["rid"], user, request.match_info["gid"])
    return web.Response(status=204)


async def gif_get(request: web.Request) -> web.Response:
    return await gif_file(request, request.app[keys.HUB].gifs.files)
