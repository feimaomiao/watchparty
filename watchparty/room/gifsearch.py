"""GIF search on KLIPY: whether this server has it, and who is handed the host's app key (config klipyKey).

KLIPY's rules want every search and picture asked for by the viewer's own browser, so this server never calls it:
a page gets the key and asks KLIPY itself.
"""

from __future__ import annotations

import logging
import secrets
from typing import TYPE_CHECKING, TypedDict

from aiohttp import web

from watchparty import keys
from watchparty.chat.gifs import GifRefused
from watchparty.room.roomgifs import says_why
from watchparty.room.rooms import _rooms_user

if TYPE_CHECKING:
    from watchparty.chat.hub import Hub

log = logging.getLogger("watchparty")
SETTINGS = ("klipyKey", "jellyfinAuth")


class KeyReply(TypedDict):
    key: str
    id: str


class GifSearch:
    def __init__(self, hub: Hub) -> None:
        self.hub = hub
        self._new_id()

    def _new_id(self) -> None:
        self._id = secrets.token_hex(8)
        self._given: set[str] = set()

    @property
    def on(self) -> bool:
        return bool(self.hub.config.get("klipyKey")) and self.hub.ident.on

    @property
    def id(self) -> str | None:
        return self._id if self.on else None

    async def renew(self) -> None:
        self._new_id()
        for room in list(self.hub.rooms.values()):
            await self.hub._broadcast(room, {"type": "gif-search", "id": self.id})

    def check_on(self) -> None:
        if not self.on:
            raise GifRefused(404, "GIF search isn't set up on this server.")

    def hand_out(self, rid: str, user: str) -> KeyReply:
        self.check_on()
        room = self.hub.gifs.room_for(rid, user)
        if not any(rec["user"] == user for rec in room.clients.values()):
            raise GifRefused(403, "You aren't in this room.")
        if user not in self._given:
            self._given.add(user)
            log.info("gif search key given user=%s key-id=%s", user, self._id)
        return {"key": self.hub.config["klipyKey"], "id": self._id}


@says_why
async def gif_search_post(request: web.Request) -> web.Response:
    """-> {key, id}."""
    search = request.app[keys.HUB].gif_search
    search.check_on()
    user = await _rooms_user(request, fresh=True)
    return web.json_response(search.hand_out(request.match_info["rid"], user), headers={"Cache-Control": "no-store"})
