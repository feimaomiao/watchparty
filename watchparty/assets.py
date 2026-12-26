from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Awaitable, Callable, Iterable
from typing import TypedDict

from aiohttp import web

from watchparty import settings
from watchparty.room.rooms import PAGE_HEADERS

# no-cache: revalidated at each load, so a deploy reaches a viewer at their next one. private: else Cloudflare puts
# its zone's Browser Cache TTL in place of no-cache on scripts, styles and fonts.
_ASSET_HEADERS = {"Cache-Control": "private, no-cache"}

WEB_ASSETS = (
    "chat-overlay.js",
    "chat-overlay.css",
    "stall-telemetry.js",
    "call.js",
    "local-copy.js",
    "rnnoise-worklet.js",
    "rnnoise.wasm",
    "rnnoise_simd.wasm",
    "room.html",
    "room.js",
    "room.css",
    "help.html",
    "help.css",
    "admin.css",
    "admin.js",
    "admin-signin.js",
    "ui-base.js",
    "ui-base.css",
    "packages-NOTICE.txt",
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
    "material-icons.woff2",
    "material-icons-NOTICE.txt",
)


class Built(TypedDict):
    """web/dist/.built, which build-web.ts writes last."""

    inputs: dict[str, str]  # what web/dist/ is made from: a path from the repo's root -> its SHA-256
    compiled: list[str]  # the names in web/dist/ that come from web/src/


def built(root: str = settings.ROOT) -> Built | None:
    try:
        with open(os.path.join(root, "web", "dist", ".built"), encoding="utf-8") as f:
            stamp = json.load(f)
        return {"inputs": dict(stamp["inputs"]), "compiled": list(stamp["compiled"])}
    except (OSError, ValueError, KeyError, TypeError):
        return None


def web_trouble(root: str = settings.ROOT) -> str:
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
        return None


def web_build(names: Iterable[str] = WEB_ASSETS, web_dir: str | None = None) -> str:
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
    headers = dict(_ASSET_HEADERS, **PAGE_HEADERS) if name.endswith(".html") else _ASSET_HEADERS

    async def handler(request: web.Request) -> web.FileResponse:
        return web.FileResponse(path, headers=headers)

    return handler
