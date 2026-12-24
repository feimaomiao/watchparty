"""A `{}` used as a map already holds "constructor", "toString" and the rest.

A viewer, emote or show by such a name found somebody else's entry, and froze every other viewer's call
once. Maps in web/ start as Object.create(null) (dict() where the module has it), or are a Map. The ones below were there
first, and are keyed by ids or by names the code itself picks: their number may only go down. In web/src/ eslint
refuses them (wp/no-plain-map in eslint.config.js), which knows from the types what is a map.
"""

from __future__ import annotations

import re

from helpers import own_scripts

PLAIN = re.compile(r"([\w$]+)\s*[=:]\s*\{\}")
LEFT = {
    "call.js": 6,
    "chat-overlay.js": 13,
    "local-copy-roll.js": 8,
    "local-copy.js": 20,
    "overlay-call.js": 8,
    "overlay-stickers.js": 1,
    "room-home.js": 4,
    "room-info.js": 2,
    "room-player.js": 1,
    "room-shows.js": 3,
    "room-sync.js": 1,
    "room.js": 13,
    "stall-telemetry.js": 1,
}


def plain_maps(code: str) -> list[int]:
    """The lines that start a name off as `{}` where the file looks something up in it by a variable."""
    lines = code.split("\n")
    looked_up = set(re.findall(r"([\w$]+)\[(?![\"'\d\]])", code))
    return [n for n, line in enumerate(lines, 1) if looked_up & set(PLAIN.findall(line.split("//")[0]))]


def test_no_new_map_starts_as_a_plain_object() -> None:
    found = {p.name: plain_maps(p.read_text(encoding="utf-8")) for p in own_scripts() if p.suffix == ".js"}
    more = {f: at for f, at in found.items() if len(at) > LEFT.get(f, 0)}
    assert not more, (
        "a map that starts as `{}` finds things nobody put there (`{}['constructor']`): start it as "
        f"Object.create(null), dict() where the module has it, or a Map. One of these lines is new: {more}"
    )
    fewer = {f: len(found.get(f, [])) for f in LEFT if len(found.get(f, [])) < LEFT[f]}
    assert not fewer, f"fewer plain maps than before: lower LEFT in this file to {fewer}"


def test_what_counts() -> None:
    assert plain_maps("var a = {};\na[name] = 1;") == [1]
    assert plain_maps("var a = Object.create(null);\na[name] = 1;\nvar b = {};\nb.x = 1; b['y'] = 2;") == []
