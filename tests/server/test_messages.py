"""The shapes of the messages on /ws (watchparty/messages.py).

helpers.recv holds every message the other tests get to its shape.
"""

import json
from pathlib import Path

import pytest

from watchparty.messages import PAGE_TYPES, ServerMessage, message_types, read_hello, read_message

PROTOCOL = Path(__file__).parents[2] / "docs" / "architecture.md"


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "not json",
        "null",
        "[]",
        '"msg"',
        "{}",
        '{"type": "nope"}',
        '{"type": "hello"}',
        '{"type": ["msg"]}',
        '{"type": {"msg": 1}}',
        '{"type": null}',
        "[" * 100_000,
    ],
)
def test_what_is_not_a_page_message_is_dropped(raw: str) -> None:
    assert read_message(raw) is None


def test_only_a_hello_is_a_hello() -> None:
    assert read_hello('{"type": "hello", "groupId": 7}') == {"type": "hello", "groupId": 7}
    assert read_hello('{"type": "msg"}') is None
    assert read_hello("[]") is None


def test_every_known_type_is_read() -> None:
    for t in PAGE_TYPES:
        assert read_message(json.dumps({"type": t})) == {"type": t}


def test_the_docs_name_every_message() -> None:
    text = PROTOCOL.read_text(encoding="utf-8")
    protocol = text[text.index("## WebSocket protocol") : text.index("### Server-owned timeline")]
    named = PAGE_TYPES | set(message_types(ServerMessage))
    assert not {t for t in named if "`%s`" % t not in protocol and '"type": "%s"' % t not in protocol}
