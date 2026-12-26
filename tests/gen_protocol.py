from __future__ import annotations

import json
import types
import typing
from collections.abc import Mapping, Sequence
from pathlib import Path

from watchparty import admin, messages, profiles, wire
from watchparty.call import calls, relayprobe
from watchparty.chat import emotes, gifs, hub, stickers
from watchparty.media import copies
from watchparty.room import party, rooms, timeline

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "web/src/shared/protocol.gen.ts"
LIMITS_OUT = ROOT / "web/src/shared/limits.gen.ts"
HEAD = """\
// Made by tests/gen_protocol.py from watchparty/messages.py. Not edited: change the server's file, then run
//   node tests/toolchain.ts run tests/gen_protocol.py
"""
WIDTH: int = json.loads((ROOT / ".prettierrc.json").read_text(encoding="utf-8"))["printWidth"]
SIMPLE = {str: "string", int: "number", float: "number", bool: "boolean", type(None): "null", object: "unknown"}


def is_shape(t: object) -> typing.TypeGuard[type]:
    return isinstance(t, type) and typing.is_typeddict(t)


LIMITS_HEAD = """\
// Made by tests/gen_protocol.py from the server's modules. Not edited: change the server's file, then run
//   node tests/toolchain.ts run tests/gen_protocol.py
"""
type Limit = str | int | float | Sequence[Limit] | Mapping[str, Limit]


def limit_table() -> dict[str, Limit]:
    numbers = party.SUB_NUMBERS
    return {
        "ACCENT": party.ACCENT,
        "ADMIN_SESSION_S": admin.ADMIN_SESSION_S,
        "CMD_VIA": hub.CMD_VIA,
        "COPY_SLOT_TTL_S": copies.COPY_SLOT_TTL_S,
        "DUCK_DB": party.DUCK_DB,
        "DUCK_DB_MAX": party.DUCK_DB_MAX,
        "DUCK_DB_MIN": party.DUCK_DB_MIN,
        "EMOTE_SETS_MAX": party.EMOTE_SETS_MAX,
        "EMOTICON_GLYPHS": sorted(stickers.EMOTICON_GLYPHS),
        "GIF_FILTER": party.GIF_FILTER,
        "GIF_FILTERS": party.GIF_FILTERS,
        "GIF_MAX": gifs.GIF_MAX,
        "GIF_SIDE_MAX": gifs.GIF_SIDE_MAX,
        "NICK_MAX": profiles.NICK_MAX,
        "PHOTO_PART_MAX_CHARS": calls.PHOTO_PART_MAX_CHARS,
        "PLAYER_STATES": hub.PLAYER_STATES,
        "PROBE_BAD_TICKET_CODE": relayprobe.PROBE_BAD_TICKET_CODE,
        "REPLY_EXCERPT_MAX": wire.REPLY_EXCERPT_MAX,
        "ROOM_ID_CHARS": rooms.ROOM_ID_CHARS,
        "ROOM_ID_LEN": rooms.ROOM_ID_LEN,
        "ROOM_ID_PATTERN": timeline.ROOM_ID_PATTERN,
        "SEVENTV_ID_PATTERN": emotes.SEVENTV_ID_PATTERN,
        "SHOWS_MAX": party.SHOWS_MAX,
        "STICKER_BUDGET": stickers.STICKER_BUDGET,
        "STICKER_RATE_N": stickers.STICKER_RATE_N,
        "STICKER_RATE_WIN_MS": int(stickers.STICKER_RATE_WIN_S * 1000),
        "STICKER_S_MAX": stickers.STICKER_S_MAX,
        "STICKER_S_MIN": stickers.STICKER_S_MIN,
        "STICKER_S_STEP": stickers.STICKER_S_STEP,
        "SUB_DEFAULTS": {
            "font": party.SUB_FONTS[0],
            "size": numbers["size"][0],
            "color": party.SUB_COLORS["color"],
            "bg": party.SUB_COLORS["bg"],
            "opacity": numbers["opacity"][0],
            "pos": numbers["pos"][0],
        },
        "SUB_FONT_NAMES": party.SUB_FONTS,
        "SUB_RANGES": {name: (least, most) for name, (_, least, most) in numbers.items()},
    }


def literal(value: Limit, room: int, indent: str) -> str:
    """The value as prettier writes it: a list on one line when that fits in `room`, an object never."""
    if isinstance(value, str):
        return "'%s'" % value.replace("\\", "\\\\").replace("'", "\\'")
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, (int, float)):
        return str(value)
    inner = indent + "  "
    if isinstance(value, Mapping):
        lines = ["%s%s: %s" % (inner, k, literal(v, WIDTH - len(inner) - len(k) - 3, inner)) for k, v in value.items()]
        return "{\n%s\n%s}" % (",\n".join(lines), indent)
    items = [literal(v, WIDTH - len(inner) - 1, inner) for v in value]
    line = "[%s]" % ", ".join(items)
    if len(line) <= room:
        return line
    return "[\n%s\n%s]" % (",\n".join(inner + item for item in items), indent)


def limits() -> str:
    out = [LIMITS_HEAD]
    for name, value in limit_table().items():
        fixed = "" if isinstance(value, (str, int, float)) else " as const"
        start = "export const %s = " % name
        out.append("%s%s%s;\n" % (start, literal(value, WIDTH - len(start) - len(fixed) - 1, ""), fixed))
    return "".join(out)


class Writer:
    def __init__(self) -> None:
        self.seen: dict[str, object] = {}
        self.out: list[str] = []

    def ts(self, t: object) -> list[str]:
        if isinstance(t, type) and t in SIMPLE:
            return [SIMPLE[t]]
        if is_shape(t) or isinstance(t, typing.TypeAliasType):
            self.declare(t)
            return [t.__name__]
        origin, args = typing.get_origin(t), typing.get_args(t)
        if origin in (messages.Unchecked, messages.Sent):
            return self.ts(args[0])
        if origin is typing.Literal:
            return ["'%s'" % a if isinstance(a, str) else str(a).lower() for a in args]
        if origin in (typing.Union, types.UnionType):
            return [m for a in args for m in self.ts(a)]
        if origin is list:
            inner = self.ts(args[0])
            return ["(%s)[]" % " | ".join(inner) if len(inner) > 1 else inner[0] + "[]"]
        if origin is dict and args[0] is str:
            if args[1] is object:  # (Record<string, unknown> would turn down an interface)
                return ["object"]
            return ["Record<string, %s>" % " | ".join(self.ts(args[1]))]
        raise TypeError("no TypeScript for %r" % (t,))

    def declare(self, t: type | typing.TypeAliasType) -> None:
        if t.__name__ in self.seen:
            if self.seen[t.__name__] is not t:
                raise TypeError("two types are called %s" % t.__name__)
            return
        self.seen[t.__name__] = t
        at = len(self.out)
        self.out.append("")
        if isinstance(t, type):
            self.out[at] = self.interface(t)
        elif t.__name__ == "Json":
            self.out[at] = "export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };\n"
        else:
            self.out[at] = union("export type %s =" % t.__name__, self.ts(t.__value__), "  ")

    def interface(self, t: type) -> str:
        lines = [comment(t.__doc__), "export interface %s {\n" % t.__name__]
        total = getattr(t, "__total__", True)
        if any(is_shape(b) and getattr(b, "__total__", True) is not total for b in types.get_original_bases(t)):
            raise TypeError("%s and what it extends differ in total=" % t.__name__)
        # Not __required_keys__: it is wrong for a class whose module has its annotations as strings.
        hints = typing.get_type_hints(t, localns=vars(messages), include_extras=True)
        for key, hint in hints.items():
            needed = total
            while typing.get_origin(hint) in (typing.Required, typing.NotRequired):
                needed = typing.get_origin(hint) is typing.Required
                hint = typing.get_args(hint)[0]
            needed = needed or typing.get_origin(hint) is messages.Sent
            lines.append(union("  %s%s:" % (key, "" if needed else "?"), self.ts(hint), "    "))
        return "".join(lines) + "}\n"


def union(start: str, members: list[str], indent: str) -> str:
    line = "%s %s;\n" % (start, " | ".join(members))
    if len(line) <= WIDTH + 1:
        return line
    return start + "".join("\n%s| %s" % (indent, m) for m in members) + ";\n"


def comment(doc: str | None) -> str:
    if not doc or doc.startswith("dict("):  # (a TypedDict made by a call has dict's own)
        return ""
    lines = [ln.strip() for ln in doc.strip().splitlines()]
    if len(lines) == 1:
        return "/** %s */\n" % lines[0]
    return "/**\n" + "".join((" * " + ln).rstrip() + "\n" for ln in lines) + " */\n"


def protocol() -> str:
    w = Writer()
    for t in (messages.HelloIn, messages.PageMessage, messages.ServerMessage):
        w.declare(t)
    names = sorted(messages.message_types(messages.ServerMessage))
    known = (
        "/** Every `type` the server sends, to tell a message of its from anything else (message.ts). */\n"
        "export const SERVER_TYPES: ReadonlySet<string> = new Set<ServerMessage['type']>([\n"
        + ",\n".join("  '%s'" % n for n in names)
        + "\n]);\n"
    )
    return "\n".join([HEAD, *w.out, known])


if __name__ == "__main__":
    for out, text in ((OUT, protocol()), (LIMITS_OUT, limits())):
        out.write_text(text, encoding="utf-8", newline="\n")
        print(out)
