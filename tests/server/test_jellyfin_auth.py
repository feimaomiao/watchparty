"""Jellyfin 12 refuses the old ways to send an access token: the X-Emby-* headers and `api_key=` in an address.

Every version from 10.9 takes `Authorization: MediaBrowser Token="..."` and `ApiKey=`.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VENDORED = re.compile(r"^(hls\.min|subtitles-octopus|libpgs|rnnoise)")
OLD = re.compile(r"X-Emby-|X-MediaBrowser-|\bapi_key=")


def test_no_request_uses_an_auth_form_jellyfin_12_refuses() -> None:
    files = [
        *(ROOT / "watchparty").rglob("*.py"),
        *(f for f in (ROOT / "web").glob("*.js") if not VENDORED.match(f.name)),
    ]
    assert len(files) > 30
    found = [
        "%s:%d" % (f.relative_to(ROOT), n)
        for f in files
        for n, line in enumerate(f.read_text(encoding="utf-8").split("\n"), 1)
        if OLD.search(line)
    ]
    assert not found, found
