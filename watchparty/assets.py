"""The web files the pages load from us: which they are, the build hash over them, and how each is served."""

import hashlib
import os
from aiohttp import web
from watchparty import settings
from watchparty.room.rooms import PAGE_HEADERS

# no-cache: the browser keeps a copy but revalidates each load (304 when unchanged), so a deploy
# reaches a viewer at their next load. ACAO: public files, fetch()able from the Jellyfin origin.
_OVERLAY_HEADERS = {"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}

# Everything the Jellyfin page loads from us, served from web/ at the same basename.
WEB_ASSETS = (
    "chat-overlay.js",
    "overlay-call.js",
    "overlay-stickers.js",
    "chat-overlay.css",
    "stall-telemetry.js",
    "dash-live.js",
    "abr-lite.js",
    "call.js",
    "call-sfu.js",
    "call-photos.js",
    "local-copy.js",
    "local-copy-dialog.js",
    "local-copy-roll.js",
    # voice isolation (RNNoise; vendored, see web/rnnoise-NOTICE.txt)
    "rnnoise-worklet.js",
    "rnnoise.wasm",
    "rnnoise_simd.wasm",
    # calls routed through LiveKit (vendored SDK, loaded on Join; see web/livekit-NOTICE.txt)
    "livekit-client.umd.js",
    "livekit-NOTICE.txt",
    # the party room page (spec 2026-10-30); also served at /room/<id> (room_page)
    "room.html",
    "room.js",
    "room-sync.js",
    "room-shows.js",
    "room-home.js",
    "room-player.js",
    "room-info.js",
    "room.css",
    # the viewers' guide, linked from the homepage, the room and the sign-in screen
    "help.html",
    # its player and subtitle renderers (vendored; see each *-NOTICE.txt)
    "hls.min.js",
    "hls-NOTICE.txt",
    "subtitles-octopus.js",
    "subtitles-octopus-worker.js",
    "subtitles-octopus-worker.wasm",
    "libass-default.woff2",
    "libass-wasm-NOTICE.txt",
    "libpgs.js",
    "libpgs.worker.js",
    "libpgs-NOTICE.txt",
    # the overlay's icon font, which jellyfin-web provides and the room page doesn't
    "material-icons.woff2",
    "material-icons-NOTICE.txt",
)


def web_build(names=WEB_ASSETS, web_dir=None):
    """A short hash of every served web file. jellyfin-web is a single-page app, so a tab open
    across a deploy keeps running the old overlay (and the modules it already loaded); the overlay
    compares this (config.json, joined) with the one it started on and offers a reload."""
    h = hashlib.sha256()
    for name in sorted(names):
        h.update(name.encode() + b"\0")
        try:
            with open(os.path.join(web_dir or settings.WEB_DIR, name), "rb") as f:
                h.update(f.read())
        except OSError:
            h.update(b"-")
    return h.hexdigest()[:12]


def web_asset(name):
    path = os.path.join(settings.WEB_DIR, name)
    # a page (room.html, the same one room_page serves) gets the page headers too: no framing by other sites
    headers = dict(_OVERLAY_HEADERS, **PAGE_HEADERS) if name.endswith(".html") else _OVERLAY_HEADERS

    async def handler(request):
        return web.FileResponse(path, headers=headers)

    return handler
