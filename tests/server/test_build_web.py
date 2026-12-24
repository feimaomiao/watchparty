"""build-web.js, run on a small checkout of its own: what comes out, when it counts as old, and its file times."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from watchparty import assets

ROOT = Path(__file__).resolve().parents[2]
TOOLCHAIN = str(ROOT / "tests" / "toolchain.js")
PAGE = "import './part/look.css';\nimport { sum } from './part/sum.ts';\nconsole.log(sum(1, 2));\n"
LONG_AGO = 1_500_000_000


def build(site: Path, **env: str) -> subprocess.CompletedProcess[str]:
    """The build of that checkout, with this one's Vite (a worktree has no packages of its own either)."""
    js = "try { require(process.argv[1]).buildWeb(process.argv[2]) } catch (e) { process.exitCode = 1 }"
    return subprocess.run(
        ["node", "-e", js, TOOLCHAIN, str(site)], env={**os.environ, **env}, capture_output=True, text=True
    )


@pytest.fixture
def site(tmp_path: Path) -> Path:
    """An entry of two files and a stylesheet, and a script that hasn't moved; built."""
    (tmp_path / "web/src/part").mkdir(parents=True)
    for name in ("build-web.js", "tsconfig.json", "package-lock.json"):
        shutil.copy(ROOT / name, tmp_path / name)
    (tmp_path / "web/src/part/sum.ts").write_text(
        "export const sum = (a: number, b: number): number => a + b;\n", encoding="utf-8"
    )
    (tmp_path / "web/src/part/look.css").write_text("p { color: red }\n", encoding="utf-8")
    (tmp_path / "web/src/page.ts").write_text(PAGE, encoding="utf-8")
    (tmp_path / "web/old.js").write_text("var OLD = 1;\n", encoding="utf-8")
    got = build(tmp_path)
    assert got.returncode == 0, got.stderr
    return tmp_path


def sources(site: Path) -> list[Path]:
    return [p for p in site.rglob("*") if p.is_file() and "dist" not in p.parts]


def served(site: Path) -> dict[str, tuple[int, bytes]]:
    """Each file of web/dist/ that can be served: its time, which the server's ETag is made of, and its bytes."""
    return {p.name: (p.stat().st_mtime_ns, p.read_bytes()) for p in (site / "web/dist").iterdir() if p.name[0] != "."}


def test_an_entry_becomes_one_script_and_the_rest_is_copied(site: Path) -> None:
    dist = site / "web/dist"
    (site / "web/page.js").write_text("the file page.ts replaced, left behind\n", encoding="utf-8")
    assert build(site).returncode == 0
    assert set(served(site)) == {"page.js", "page.css", "old.js"}
    assert "color: red" in (dist / "page.css").read_text(encoding="utf-8")
    assert subprocess.run(["node", str(dist / "page.js")], capture_output=True, text=True).stdout == "3\n"
    # what is gone from web/ goes from dist/ too, and a build that fails is one
    (site / "web/old.js").unlink()
    assert build(site).returncode == 0
    assert not (dist / "old.js").exists()
    (site / "web/src/page.ts").write_text("import './nowhere.ts';\n", encoding="utf-8")
    assert build(site).returncode != 0


def test_the_same_bytes_keep_their_time(site: Path) -> None:
    """The server's ETag is made of it, so a new one makes every viewer download the file again."""
    before = served(site)
    for p in sources(site):  # what `npm install`, a checkout or an editor's save without a change does
        os.utime(p)
    assert build(site).returncode == 0
    assert served(site) == before


def test_other_bytes_get_another_time(site: Path) -> None:
    """As long as before, and from a file with an old date (rsync -a): size and time must still not both agree."""
    for p in sources(site):
        os.utime(p, (LONG_AGO, LONG_AGO))
    shutil.rmtree(site / "web/dist")
    assert build(site).returncode == 0
    before = served(site)
    for name, old, new in (("web/old.js", "= 1", "= 2"), ("web/src/page.ts", "sum(1, 2)", "sum(1, 3)")):
        p = site / name
        p.write_text(p.read_text(encoding="utf-8").replace(old, new), encoding="utf-8")
        os.utime(p, (LONG_AGO, LONG_AGO))
    assert build(site).returncode == 0
    after = served(site)
    for name in ("old.js", "page.js"):
        assert after[name][1] != before[name][1] and len(after[name][1]) == len(before[name][1])
        assert after[name][0] > before[name][0], name


def test_an_old_build_is_noticed_whatever_the_files_dates_say(site: Path) -> None:
    assert assets.web_trouble(str(site)) == ("", True)

    def old(name: str) -> None:
        why, can_serve = assets.web_trouble(str(site))
        assert name in why and "npm run build" in why and "\n" not in why and can_serve
        assert build(site).returncode == 0
        assert assets.web_trouble(str(site)) == ("", True)

    for name in ("web/old.js", "web/src/part/sum.ts", "package-lock.json"):
        p = site / name
        p.write_text(p.read_text(encoding="utf-8") + "\n", encoding="utf-8")
        os.utime(p, (LONG_AGO, LONG_AGO))
        old(name)
    (site / "web/old.js").rename(site / "web/new.js")
    old("web/new.js")
    (site / "web/new.js").unlink()
    old("web/new.js")
    (site / "web/src/part/lone.ts").write_text("export {};\n", encoding="utf-8")
    old("web/src/part/lone.ts")
    (site / "web/src/part/lone.ts").unlink()
    old("web/src/part/lone.ts")


def test_no_alarm_while_the_contents_are_the_same(site: Path) -> None:
    for when in (LONG_AGO, 4_000_000_000):
        for p in sources(site):
            os.utime(p, (when, when))
        assert assets.web_trouble(str(site)) == ("", True)


def test_a_build_that_stopped_halfway_does_not_count(site: Path) -> None:
    (site / "web/src/page.ts").write_text(PAGE.replace("2", "3"), encoding="utf-8")
    (site / "web/dist/old.js").unlink()
    (site / "web/dist/old.js").mkdir()  # (it can't be written)
    assert build(site).returncode != 0
    (site / "web/src/page.ts").write_text(PAGE, encoding="utf-8")  # as when dist/ was last whole
    assert "npm run build" in assets.web_trouble(str(site))[0]
    # the first one: there are no pages to go on with
    shutil.rmtree(site / "web/dist")
    (site / "web/dist/old.js").mkdir(parents=True)
    assert build(site).returncode != 0 and (site / "web/dist/page.js").exists()
    assert not assets.web_trouble(str(site))[1]


def test_no_build_says_what_to_run_and_the_image_needs_none(site: Path) -> None:
    for stamp in (None, "page.js\n"):  # never built; built before the stamp said what from
        shutil.rmtree(site / "web/dist")
        if stamp:
            (site / "web/dist").mkdir()
            (site / "web/dist/.built").write_text(stamp, encoding="utf-8")
        why, can_serve = assets.web_trouble(str(site))
        assert "npm run build" in why and "\n" not in why and not can_serve
        assert build(site).returncode == 0
    shutil.rmtree(site / "web/src")  # the image: web/dist/ alone
    (site / "web/old.js").unlink()
    assert assets.web_trouble(str(site)) == ("", True)


@pytest.mark.parametrize("name", ["helper.js", "lost.css", "lost.mts", "part/up.cts", "part/up.js", "part/pic.svg"])
def test_a_file_the_build_would_leave_out_stops_it(site: Path, name: str) -> None:
    (site / "web/src" / name).write_text("", encoding="utf-8")
    got = build(site)
    assert got.returncode != 0 and "web/src/" + name in got.stderr


def test_an_older_node_is_told_which_one_it_takes(site: Path) -> None:
    got = build(site, NODE_OPTIONS="--no-experimental-strip-types")  # what Node before 22.18 is without
    assert got.returncode != 0
    assert "22.18" in got.stderr and len(got.stderr.strip().split("\n")) == 1, got.stderr


def test_pytest_says_to_build_in_one_line(site: Path) -> None:
    """No web/dist/, or an old one: ten tests failed without a hint, or passed on the old pages."""
    shutil.copytree(ROOT / "watchparty", site / "watchparty", ignore=shutil.ignore_patterns("__pycache__"))
    (site / "tests/server").mkdir(parents=True)
    shutil.copy(ROOT / "tests/server/conftest.py", site / "tests/server")
    shutil.copy(ROOT / "pyproject.toml", site)
    (site / "tests/server/test_x.py").write_text("def test_x() -> None: ...\n", encoding="utf-8")

    def run(*args: str) -> subprocess.CompletedProcess[str]:
        cmd = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *args]
        return subprocess.run(cmd, cwd=site, capture_output=True, text=True)

    assert run().returncode == 0
    (site / "web/old.js").write_text("var OLD = 2;\n", encoding="utf-8")
    for args in ((), ("tests/server/test_x.py",), (".",)):
        got = run(*args)
        said = (got.stdout + got.stderr).strip()
        assert got.returncode != 0 and "passed" not in said and "npm run build" in said
        assert "\n" not in said or args == (".",)  # (pytest finds conftest.py late then, and says more around it)
    shutil.rmtree(site / "web/dist")
    assert "npm run build" in (got := run()).stdout + got.stderr and got.returncode != 0
