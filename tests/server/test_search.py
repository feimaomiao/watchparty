from __future__ import annotations

import subprocess
from pathlib import Path

from helpers import vendored_scripts

ROOT = Path(__file__).resolve().parents[2]
LONGEST = 5000


def git(*args: str, cwd: Path = ROOT) -> set[str]:
    got = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, encoding="utf-8", check=True)
    return set(got.stdout.split("\0")) - {""}


def searched(root: Path) -> set[str]:
    return git("grep", "-I", "--cached", "-lz", "", cwd=root)


def floods(root: Path) -> list[str]:
    """Files of which one match in a search prints more than a screen of text."""
    return sorted(
        f
        for f in searched(root)
        if max(map(len, (root / f).read_text(encoding="utf-8", errors="replace").splitlines())) > LONGEST
    )


def test_no_search_prints_minified_code() -> None:
    assert not floods(ROOT), "a match prints a line of over %d characters: make it -diff in .gitattributes: %s" % (
        LONGEST,
        floods(ROOT),
    )
    vendored = {"web/" + f for f in vendored_scripts()}
    assert vendored and not vendored & searched(ROOT), "vendored, so -diff in .gitattributes: %s" % sorted(
        vendored & searched(ROOT)
    )


def test_ripgrep_leaves_out_what_git_grep_does() -> None:
    tracked = git("ls-files", "-z")
    said = subprocess.run(
        ["git", "-C", str(ROOT), "check-attr", "-z", "--stdin", "diff"],
        input="\0".join(tracked),
        capture_output=True,
        encoding="utf-8",
        check=True,
    ).stdout.split("\0")
    hidden = {f for f, value in zip(said[0::3], said[2::3], strict=False) if value == "unset"}
    ignored = git("ls-files", "-czi", "--exclude-from=.ignore")
    assert hidden == ignored, "in only one of .gitattributes (-diff) and .ignore: %s" % sorted(hidden ^ ignored)


def test_what_counts_as_a_flood(tmp_path: Path) -> None:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "min.js").write_text("x" * (LONGEST + 1), encoding="utf-8")
    (tmp_path / "ours.js").write_text("x\n" * LONGEST, encoding="utf-8")
    subprocess.run(["git", "-C", str(tmp_path), "add", "min.js", "ours.js"], check=True)
    assert floods(tmp_path) == ["min.js"]
    (tmp_path / ".gitattributes").write_text("min.js -diff\n", encoding="utf-8")
    assert floods(tmp_path) == []
