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


async def keep_file[T](
    files: FileStore, name: str, data: bytes, check: Callable[[], None], list_it: Callable[[OwnGif], T]
) -> T:
    check()
    ext, w, h = rules.check_file(data)
    try:
        fid = await asyncio.to_thread(files.add, data, ext)
    except OSError as e:
        log.warning("cannot keep a GIF (%s)", e)
        raise GifRefused(500, "The GIF could not be saved.") from None
    try:
        check()
    except GifRefused:
        files.drop(fid, ext)
        raise
    return list_it({"name": name, "id": fid, "ext": ext, "w": w, "h": h, "size": len(data)})


def may_remove(added_by: str, user: str, room_by: str | None) -> bool:
    return user in (added_by, room_by)


class RoomGifs:
    def __init__(self, hub: Hub, folder: str | None = None) -> None:
        self.hub = hub
        self.files = FileStore(folder, rules.GIF_TYPES)

    def room_for(self, rid: str, user: str) -> Room:
        room = self.hub.rooms.get(tlmod.ROOM_PREFIX + rid)
        if room is None:
            raise GifRefused(404, "This room is gone.")
        if not room.party.lets_in(user):
            raise GifRefused(403, "This room is invite-only.")
        return room

    async def add(self, rid: str, user: str, name: str, data: bytes) -> Gif:
        room = self.room_for(rid, user)

        def check() -> None:
            if self.room_for(rid, user) is not room:
                raise GifRefused(404, "This room is gone.")
            rules.check_set(rules.ROOM, room.party.gifs, name, len(data))

        def list_it(kept: OwnGif) -> Gif:
            gif = Gif(**kept, by=user)
            room.party.gifs.append(gif)
            return gif

        gif = await keep_file(self.files, name, data, check, list_it)
        self.hub.save_history()
        log.info("gif added id=%s by=%s name=%s bytes=%d", rid, user, name, len(data))
        await self._tell(room, "add", name, user)
        return gif.copy()

    async def remove(self, rid: str, user: str, fid: str) -> None:
        room = self.room_for(rid, user)
        gif = next((g for g in room.party.gifs if g["id"] == fid), None)
        if gif is None:
            raise GifRefused(404, "That GIF is gone already.")
        if not may_remove(gif["by"], user, room.party.meta.get("by")):
            raise GifRefused(403, "Only who added it, or the room's creator, can remove it.")
        room.party.gifs.remove(gif)
        self.forget([gif])
        log.info("gif removed id=%s by=%s name=%s", rid, user, gif["name"])
        await self._tell(room, "remove", gif["name"], user)

    def forget(self, gifs: list[Gif]) -> None:
        if gifs and self.hub.flush_history():
            for g in gifs:
                self.files.drop(g["id"], g["ext"])

    def sweep(self) -> None:
        self.files.sweep({g["id"] for r in self.hub.rooms.values() for g in r.party.gifs})

    async def _tell(self, room: Room, op: Literal["add", "remove"], name: str, user: str) -> None:
        nick = self.hub.profiles.get(user)["nick"] or user
        await self.hub._broadcast(
            room, {"type": "gifs", "gifs": room.party.gifs, "op": op, "name": name, "user": user, "nick": nick}
        )


type Handler = Callable[[web.Request], Awaitable[web.Response]]


def says_why(handler: Handler) -> Handler:
    @functools.wraps(handler)
    async def route(request: web.Request) -> web.Response:
        try:
            return await handler(request)
        except GifRefused as e:
            return web.Response(status=e.status, text=e.text)

    return route


async def gif_body(request: web.Request) -> bytes:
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
    rules.check_set(rules.ROOM, gifs.room_for(rid, user).party.gifs, name)
    return web.json_response(await gifs.add(rid, user, name, await gif_body(request)))


@says_why
async def gif_delete(request: web.Request) -> web.Response:
    user = await _rooms_user(request)
    await request.app[keys.HUB].gifs.remove(request.match_info["rid"], user, request.match_info["gid"])
    return web.Response(status=204)


async def gif_get(request: web.Request) -> web.Response:
    return await gif_file(request, request.app[keys.HUB].gifs.files)
