"""A person's own GIFs, usable in every room.

Added and removed over HTTP (POST /profile/gifs, DELETE /profile/gifs/<gif>, always the caller's own set), their
files (GET /profile-gifs/<gif>.<ext>), and who hears of it. The rules are chat/gifs.py's and the adding
roomgifs.py's; the list is ProfileStore.gifs. It goes to that person alone (GET /profile, `joined`, `my-gifs`):
others see only the GIFs they post.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from aiohttp import web

from watchparty import keys
from watchparty.chat import gifs as rules
from watchparty.chat.gifs import GifRefused
from watchparty.room.roomgifs import gif_body, gif_file, keep_file, says_why
from watchparty.room.rooms import _rooms_user

if TYPE_CHECKING:
    from watchparty.chat.gifs import OwnGif
    from watchparty.chat.hub import Hub, Room

log = logging.getLogger("watchparty")


class MyGifs:
    """Hub.my_gifs.

    The files' order of business (written before the list names one, deleted after) is keep_file's and
    ProfileStore's.
    """

    def __init__(self, hub: Hub) -> None:
        self.hub = hub
        self.profiles = hub.profiles

    def check(self, user: str, name: str, size: int = 0) -> None:
        rules.check_set(rules.MINE, self.profiles.gifs(user), name, size)

    async def add(self, user: str, name: str, data: bytes) -> OwnGif:
        """Put a GIF's bytes in `user`'s set under `name`: its entry, or GifRefused."""
        gif = await keep_file(self.profiles.gif_files, name, data, lambda: self.check(user, name, len(data)))
        self.profiles.add_gif(user, gif)
        self.hub.flush_profiles()
        log.info("own gif added by=%s name=%s bytes=%d", user, name, len(data))
        await self._tell(user)
        return gif

    async def remove(self, user: str, fid: str) -> None:
        gif = self.profiles.remove_gif(user, fid)
        if gif is None:
            raise GifRefused(404, "That GIF is gone already.")
        self.hub.flush_profiles()
        log.info("own gif removed by=%s name=%s", user, gif["name"])
        await self._tell(user)
        for room in list(self.hub.rooms.values()):
            if fid in self._shown(room):
                await self.hub._broadcast(room, {"type": "gif-gone", "id": fid})

    async def _tell(self, user: str) -> None:
        """Every socket of theirs, in whatever room, gets their list; nobody else's does."""
        await self.hub.send_to(user, {"type": "my-gifs", "gifs": self.profiles.gifs(user)})

    @staticmethod
    def _shown(room: Room) -> dict[str, str]:
        """{id: whose} of the personal GIFs in a room's chat and on its board."""
        shown = [(e.get("gif"), e["user"]) for e in [*room.history, *room.stickers]]
        return {gif["id"]: user for gif, user in shown if gif and gif["kind"] == "mine"}

    def gone(self, room: Room) -> list[str]:
        """The ids of those that are in nobody's set any more.

        Their pages draw the name instead: a browser that has the picture would go on showing it (it is kept
        for good, PICTURE_HEADERS).
        """
        return [fid for fid, user in self._shown(room).items() if all(g["id"] != fid for g in self.profiles.gifs(user))]


@says_why
async def my_gif_post(request: web.Request) -> web.Response:
    """?name=<name>, and the file itself as the body -> its entry in the caller's list."""
    user = await _rooms_user(request)
    gifs, name = request.app[keys.HUB].my_gifs, request.query.get("name", "")
    gifs.check(user, name)  # (before taking in 8 MB for nothing)
    return web.json_response(await gifs.add(user, name, await gif_body(request)))


@says_why
async def my_gif_delete(request: web.Request) -> web.Response:
    user = await _rooms_user(request)
    await request.app[keys.HUB].my_gifs.remove(user, request.match_info["gid"])
    return web.Response(status=204)


async def my_gif_get(request: web.Request) -> web.Response:
    return await gif_file(request, request.app[keys.HUB].profiles.gif_files)
