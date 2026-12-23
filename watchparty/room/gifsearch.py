"""GIF search on KLIPY: whether this server has it, and who is handed the host's app key (config
klipyKey). KLIPY's rules want every search and every picture asked for by the viewer's own browser, so
this server never calls it: a page gets the key (POST /rooms/<id>/gif-search) and asks KLIPY itself.
Whoever has the key can read it and keep it, so it goes only to someone Jellyfin vouches for now, in a
room they may join and are in."""

import logging
import secrets
from aiohttp import web
from watchparty.chat.gifs import GifRefused
from watchparty.room.roomgifs import says_why
from watchparty.room.rooms import _rooms_user

log = logging.getLogger("watchparty")
SETTINGS = ("klipyKey", "jellyfinAuth")  # config keys whose change calls for renew()


class GifSearch:
    """Hub.gif_search. Pages know the key by a random id (`joined`, `gif-search`), which says when to drop
    the one they hold and tells nothing of it. A restart makes a new id: they only ask again."""

    def __init__(self, hub):
        self.hub = hub
        self._new_id()

    def _new_id(self):
        self._id = secrets.token_hex(8)
        self._given = set()  # who has had this id's key, for the log

    @property
    def on(self):
        """With sign-in off anyone can say they are anyone: no search then (calls.turn_from_config does
        the same with a TURN relay)."""
        return bool(self.hub.config.get("klipyKey")) and self.hub.ident.on

    @property
    def id(self):
        """The current key's, or None: no search here."""
        return self._id if self.on else None

    async def renew(self):
        """The key or the sign-in changed: every page hears the new id, or None."""
        self._new_id()
        for room in list(self.hub.rooms.values()):
            await self.hub._broadcast(room, {"type": "gif-search", "id": self.id})

    def check_on(self):
        if not self.on:
            raise GifRefused(404, "GIF search isn't set up on this server.")

    def hand_out(self, rid, user):
        """{key, id} for `user`, whom Jellyfin has just vouched for; else GifRefused."""
        self.check_on()
        room = self.hub.gifs.room_for(rid, user)
        if not any(rec["user"] == user for rec in room.clients.values()):
            raise GifRefused(403, "You aren't in this room.")
        if user not in self._given:
            self._given.add(user)
            log.info("gif search key given user=%s key-id=%s", user, self._id)
        return {"key": self.hub.config["klipyKey"], "id": self._id}


@says_why
async def gif_search_post(request):
    """-> {key, id}. hand_out comes after the question to Jellyfin, which can take seconds: the key, the
    room and who is in it are as they are when the answer goes."""
    search = request.app["hub"].gif_search
    search.check_on()
    user = await _rooms_user(request, fresh=True)
    return web.json_response(search.hand_out(request.match_info["rid"], user), headers={"Cache-Control": "no-store"})
