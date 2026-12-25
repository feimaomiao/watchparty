"""Writes web/src/shared/protocol.gen.ts, the messages on /ws as TypeScript, from watchparty/messages.py.

    node tests/toolchain.ts run tests/gen_protocol.py

tests/server/test_protocol.py fails while the file is not what this makes. What it can't translate it refuses.
"""

from __future__ import annotations

import types
import typing
from pathlib import Path

from watchparty import messages

OUT = Path(__file__).resolve().parents[1] / "web/src/shared/protocol.gen.ts"
HEAD = """\
// Made by tests/gen_protocol.py from watchparty/messages.py. Not edited: change the server's file, then run
//   node tests/toolchain.ts run tests/gen_protocol.py
"""
WIDTH = 120  # .prettierrc.json: prettier has to find nothing to do here
SIMPLE = {str: "string", int: "number", float: "number", bool: "boolean", type(None): "null", object: "unknown"}


def is_shape(t: object) -> typing.TypeGuard[type]:
    return isinstance(t, type) and typing.is_typeddict(t)


class Writer:
    """Each named type once, in the order they are met."""

    def __init__(self) -> None:
        self.seen: dict[str, object] = {}
        self.out: list[str] = []

    def ts(self, t: object) -> list[str]:
        """One Python type as TypeScript: the members of a union, most often one."""
        if isinstance(t, type) and t in SIMPLE:
            return [SIMPLE[t]]
        if is_shape(t) or isinstance(t, typing.TypeAliasType):
            self.declare(t)
            return [t.__name__]
        origin, args = typing.get_origin(t), typing.get_args(t)
        if origin in (messages.Unchecked, messages.Sent):  # a T from an honest page, which ours is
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
        self.out.append("")  # (keeps its place: what it names comes after it)
        if isinstance(t, type):
            self.out[at] = self.interface(t)
        elif t.__name__ == "Json":  # what JSON.parse gives back
            self.out[at] = "export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };\n"
        else:
            self.out[at] = union("export type %s =" % t.__name__, self.ts(t.__value__), "  ")

    def interface(self, t: type) -> str:
        lines = [comment(t.__doc__), "export interface %s {\n" % t.__name__]
        total = getattr(t, "__total__", True)
        if any(is_shape(b) and getattr(b, "__total__", True) is not total for b in types.get_original_bases(t)):
            raise TypeError("%s and what it extends differ in total=" % t.__name__)
        # Not __required_keys__: it is wrong for a class whose module has its annotations as strings. The names are
        # looked up in messages.py too, for those a module imports only for the type checker.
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
    """`start` and the union, on one line if it fits, else a member a line: as prettier has it."""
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
    """The whole file."""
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
    OUT.write_text(protocol(), encoding="utf-8", newline="\n")
    print(OUT)
