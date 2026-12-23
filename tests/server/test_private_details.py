"""tests/private_details.py on the shapes that were published, and on the look-alikes that may stay."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
SCRIPT = os.path.join(ROOT, "tests", "private_details.py")
# put together here, so that this file passes the check itself
HOME, WIN, NET = "/Users/" + "somebody/projects", "C:\\Users\\" + "somebody\\x", "some-tailnet" + ".ts.net"


def run(tmp_path: Path, text: str, words: str | None = None) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ, GIT_CONFIG_COUNT="0")
    if words is not None:
        (tmp_path / "words").write_text(words, encoding="utf-8")
        env |= {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "watchparty.privateWords"}
        env["GIT_CONFIG_VALUE_0"] = str(tmp_path / "words")
    (tmp_path / "f.md").write_text(text, encoding="utf-8")
    return subprocess.run(
        [sys.executable, SCRIPT, str(tmp_path / "f.md")], capture_output=True, text=True, env=env, cwd=ROOT
    )


@pytest.mark.parametrize(
    "text",
    [
        f"cd {HOME}",
        WIN,
        f"https://{NET}/",
        "at 192.168" + ".1.20",
        "at 100.101" + ".102.103",
        "// (user 10" + "-31): ...",
    ],
)
def test_found(tmp_path: Path, text: str) -> None:
    assert run(tmp_path, "fine\n" + text).stdout.startswith(str(tmp_path / "f.md") + ":2: ")


@pytest.mark.parametrize(
    "text",
    [
        "jf('/Users/AuthenticateByName')",
        "/Users/Me",
        "https://jf.example.ts.net",
        "100.64.0.7",
        "/home/runner/x",
        "a user 5-10 m away",
    ],
)
def test_left_alone(tmp_path: Path, text: str) -> None:
    got = run(tmp_path, text)
    assert (got.returncode, got.stdout) == (0, "")


def test_the_machines_own_names_are_found_and_not_repeated(tmp_path: Path) -> None:
    got = run(tmp_path, "it runs on Zanzibar.\nzanzibars", words="# machines\nzanzibar\n")
    assert got.returncode == 1 and got.stdout.count("own list") == 1 and "anzibar" not in got.stdout
