"""The host's own setup stays out of this public repository.

A review is no place to find out. The commit hooks run this over the staged files and over the commit
message, and CI over every file:

    python tests/private_details.py <file>...

It knows the general shapes: home folders, tailnet and home-network addresses, who asked for what and when.
Names (machines, accounts, people, rooms) can't be listed here without publishing them, so each machine
keeps its own list, one per line, and points to it:

    git config watchparty.privateWords ~/somewhere/private-words.txt
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Iterable, Sequence

SHAPES = [
    (
        r"(?i)(?:/|\b[a-z]:[\\/]+)(?:users|home)[\\/]+(?!(?:you|user|name|runner|app|node|me)\b)[a-z][\w.-]{2,}[\\/]",
        "a home folder",
    ),
    (r"\b192\.168\.\d{1,3}\.\d{1,3}\b", "a home network's address"),
    (
        r"\b100\.(?!64\.0\.)(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b",
        "a tailnet address (examples: 100.64.0.x)",
    ),
    (r"\b(?!example\.)[a-z0-9-]+\.ts\.net\b", "a tailnet name (examples: x.example.ts.net)"),
    (
        r"(?i)\buser,? (?:on )?(?:20\d\d-)?[01]\d-[0-3]\d\b",
        "what the owner said and when (give the reason, or the date alone)",
    ),
]


def own_words() -> list[str]:
    got = subprocess.run(
        ["git", "config", "--path", "--get", "watchparty.privateWords"], capture_output=True, text=True
    )
    path = got.stdout.strip()
    if not path:
        return []
    with open(path, encoding="utf-8") as f:
        return [w for w in (line.strip() for line in f) if w and not w.startswith("#")]


def found(text: str, words: Iterable[str] = ()) -> list[tuple[int, str]]:
    """[(line number, what it is)]. A listed name is not repeated: this output may be published too."""
    shapes = [(re.compile(p), what) for p, what in SHAPES]
    shapes += [
        (re.compile(r"(?i)(?<!\w)" + re.escape(w) + r"(?!\w)"), "a name on this machine's own list") for w in words
    ]
    return [(n, what) for n, line in enumerate(text.splitlines(), 1) for rx, what in shapes if rx.search(line)]


def main(paths: Sequence[str]) -> int:
    words, bad = own_words(), 0
    for path in paths:
        if not os.path.isfile(path):
            continue
        with open(path, encoding="utf-8", errors="ignore") as f:
            for n, what in found(f.read(), words):
                print(f"{path}:{n}: {what}")
                bad += 1
    if bad:
        print("This repository is public: make it generic, or keep it in CLAUDE.local.md / AGENTS.local.md.")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
