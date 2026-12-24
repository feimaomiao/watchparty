"""web/src/shared/protocol.gen.ts, the messages on /ws for the pages: it is what messages.py says, and tsc uses it."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

import gen_protocol
from watchparty.messages import ServerMessage, message_types

ROOT = Path(__file__).resolve().parents[2]
SHARED = Path("web/src/shared")
# How a page reads messages, a switch that names every one, those it leaves to others too; and how it sends them
PAGE = """import { neverHeard, readServerMessage } from './shared/message.ts';
import type { PageMessage } from './shared/protocol.gen.ts';
export const ready = (rev: number): PageMessage => ({ type: 'tl-ready', rev });
export const pause = (): PageMessage => ({ type: 'tl-cmd', op: 'pause' });
export function hear(text: string): string {
  const m = readServerMessage(text);
  if (!m) return '';
  switch (m.type) {
    case 'present':
      return m.who.map(p => p.name).join();
    case 'timeline':
      return m.phase === 'waiting' ? 'waits' : m.by;
%s      return '';
    default:
      neverHeard(m);
      return '';
  }
}
"""


def test_the_file_is_what_the_generator_makes() -> None:
    have = gen_protocol.OUT.read_text(encoding="utf-8")
    assert have == gen_protocol.protocol(), "run: node tests/toolchain.js run tests/gen_protocol.py"


def tsc(here: Path, edit: tuple[str, str, str] | None) -> str:
    """What tsc says of PAGE, once `edit` (a server file, what to replace, with what) is made and the types are too."""
    shutil.copytree(ROOT / "watchparty", here / "watchparty", ignore=shutil.ignore_patterns("__pycache__"))
    (here / "tests").mkdir()
    shutil.copy(ROOT / "tests/gen_protocol.py", here / "tests")
    shutil.copytree(ROOT / SHARED, here / SHARED)
    shutil.copy(ROOT / "tsconfig.json", here)
    others = sorted(set(message_types(ServerMessage)) - {"present", "timeline"})
    page = PAGE % "".join("    case '%s':\n" % t for t in others)
    (here / "web/src/page.ts").write_text(page, encoding="utf-8")
    if edit:
        file, old, new = edit
        text = (here / file).read_text(encoding="utf-8")
        assert old in text
        (here / file).write_text(text.replace(old, new), encoding="utf-8")
    env = dict(os.environ, PYTHONPATH=str(here))
    subprocess.run([sys.executable, "tests/gen_protocol.py"], cwd=here, env=env, check=True)
    got = subprocess.run(
        ["node", str(ROOT / "tests/toolchain.js"), "tsc", "-p", "."], cwd=here, capture_output=True, text=True
    )
    return got.stdout


def test_a_page_that_names_every_message_passes(tmp_path: Path) -> None:
    assert tsc(tmp_path, None) == ""


@pytest.mark.parametrize(
    ("edit", "says"),
    [
        (("watchparty/messages.py", "    who: list[Present]", "    here: list[Present]"), "'who' does not exist"),
        (("watchparty/room/timeline.py", '"paused", "waiting"]', '"paused", "held"]'), "no overlap"),
        (
            (
                "watchparty/messages.py",
                "type ServerMessage = (\n",
                'class NewOut(TypedDict):\n    type: Literal["new"]\n\n\ntype ServerMessage = (\n    NewOut |\n',
            ),
            "'NewOut' is not assignable to parameter of type 'never'",
        ),
        (
            ("watchparty/messages.py", "    op: Sent[str]\n    pos:", "    op: Sent[str]\n    by: Sent[str]\n    pos:"),
            "'by' is missing",
        ),
    ],
    ids=["a renamed field", "a renamed phase", "a new message", "a field every page has to send"],
)
def test_a_change_on_the_server_that_a_page_missed_fails_tsc(
    tmp_path: Path, edit: tuple[str, str, str], says: str
) -> None:
    said = tsc(tmp_path, edit)
    assert said.startswith("web/src/page.ts(") and says in said


def test_what_it_cannot_translate_it_refuses() -> None:
    with pytest.raises(TypeError, match="no TypeScript"):
        gen_protocol.Writer().ts(tuple[int, str])
