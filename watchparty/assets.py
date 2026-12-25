"""The web files the pages load from us: which they are, the build hash over them, and how each is served."""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Awaitable, Callable, Iterable
from typing import TypedDict

from aiohttp import web

from watchparty import settings
from watchparty.room.rooms import PAGE_HEADERS

# no-cache: the browser keeps a copy but revalidates each load (304 when unchanged), so a deploy
# reaches a viewer at their next load. private: Cloudflare otherwise puts its zone's Browser Cache TTL
# (4 hours unless changed) in place of the no-cache on scripts, styles and fonts, and browsers then ran the
# old scripts that long after a deploy, a reload included (2026-12-21); what is private it passes on as is.
_ASSET_HEADERS = {"Cache-Control": "private, no-cache"}

# Everything the pages load from us, served from web/dist/ at the same basename.
WEB_ASSETS = (
    "chat-overlay.js",
    "overlay-call.js",
    "overlay-stickers.js",
    "overlay-gifsearch.js",
    "chat-overlay.css",
    "stall-telemetry.js",
    "call.js",
    "call-photos.js",
    "call-relayprobe.js",
    "local-copy.js",
    "local-copy-dialog.js",
    "local-copy-roll.js",
    # voice isolation (RNNoise; vendored, see web/rnnoise-NOTICE.txt)
    "rnnoise-worklet.js",
    "rnnoise.wasm",
    "rnnoise_simd.wasm",
    # the party room page (spec 2026-10-30); also served at /room/<id> (room_page)
    "room.html",
    "room.js",
    "room-sync.js",
    "room-bar.js",
    "room-shows.js",
    "room-home.js",
    "room-gifs.js",
    "room-colors.js",
    "room-player.js",
    "room-info.js",
    "room.css",
    # the viewers' guide, linked from the homepage, the room and the sign-in screen
    "help.html",
    "help.css",
    # /admin's and its sign-in page's (their HTML is in watchparty/pages/)
    "admin.css",
    "admin.js",
    "admin-signin.js",
    # React and the npm packages the React views have in common, and their stylesheet (web/src/ui-base.ts)
    "ui-base.js",
    "ui-base.css",
    "packages-NOTICE.txt",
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
    # the icon font: the room page's (room.css) and the overlay's (chat-overlay.css)
    "material-icons.woff2",
    "material-icons-NOTICE.txt",
)


class Built(TypedDict):
    """web/dist/.built, which build-web.js writes last."""

    inputs: dict[str, str]  # what web/dist/ is made from: a path from the repo's root -> its SHA-256
    compiled: list[str]  # the names in web/dist/ that come from web/src/


def built(root: str = settings.ROOT) -> Built | None:
    """What web/dist/ was made from; None: it isn't built, or not by a build that says so."""
    try:
        with open(os.path.join(root, "web", "dist", ".built"), encoding="utf-8") as f:
            stamp = json.load(f)
        return {"inputs": dict(stamp["inputs"]), "compiled": list(stamp["compiled"])}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def web_trouble(root: str = settings.ROOT) -> str:
    """What is wrong with web/dist/, in one line that names the command to run ("": nothing).

    For whoever runs the server from a checkout. The Docker image has web/dist/ alone, built with it. An old
    web/dist/ can still be served; with none (built() is None) there is nothing to serve.
    """
    stamp = built(root)
    if stamp is None:
        return "web/dist/ is not built, so there are no pages to serve. Run: npm install && npm run build"
    web_dir = os.path.join(root, "web")
    if not os.path.isdir(os.path.join(web_dir, "src")):
        return ""
    was = stamp["inputs"]
    names = set(was)
    for folder, dirs, files in os.walk(web_dir):
        dirs[:] = [d for d in dirs if d[0] != "." and (folder, d) != (web_dir, "dist")]
        here = os.path.relpath(folder, root).replace(os.sep, "/")
        names |= {f"{here}/{f}" for f in files if f[0] != "."}
    for name in sorted(names):
        if was.get(name) != _sha256(os.path.join(root, name)):
            return f"web/dist/ is older than {name}: viewers get the old pages. Run: npm install && npm run build"
    return ""


def _sha256(path: str) -> str | None:
    try:
        with open(path, "rb") as f:
            return hashlib.file_digest(f, "sha256").hexdigest()
    except OSError:
        return None  # gone


def web_build(names: Iterable[str] = WEB_ASSETS, web_dir: str | None = None) -> str:
    """A short hash of every served web file.

    A room tab open across a deploy keeps running the old scripts; the overlay compares this (config.json,
    joined) with the one it started on and offers a reload.
    """
    h = hashlib.sha256()
    for name in sorted(names):
        h.update(name.encode() + b"\0")
        try:
            with open(os.path.join(web_dir or settings.WEB_DIR, name), "rb") as f:
                h.update(f.read())
        except OSError:
            h.update(b"-")
    return h.hexdigest()[:12]


def web_asset(name: str) -> Callable[[web.Request], Awaitable[web.StreamResponse]]:
    path = os.path.join(settings.WEB_DIR, name)
    # a page (room.html, the same one room_page serves) gets the page headers too: no framing by other sites
    headers = dict(_ASSET_HEADERS, **PAGE_HEADERS) if name.endswith(".html") else _ASSET_HEADERS

    async def handler(request: web.Request) -> web.FileResponse:
        return web.FileResponse(path, headers=headers)

    return handler
