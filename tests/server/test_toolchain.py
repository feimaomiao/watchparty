"""One lookup of the checkout's Python, Google Chrome and npm packages, tests/toolchain.js.

Each script used to carry its own, right on the machine it was written on: on Windows ./run-tests.sh said
there was no .venv, so neither the tests nor the commit hook ran there, and a fix to one e2e script left
eleven copies behind.
"""

from __future__ import annotations

import os
import re
import shutil
import socket
import subprocess
from pathlib import Path

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
OWNER = "tests/toolchain.js"
HARD_CODED = re.compile(
    r"\.venv[/\\]+(bin|Scripts)\b|Google Chrome\.app|chrome\.exe|channel: *['\"]chrome|require\(['\"]playwright"
    r"|node_modules/|(from|import) *['\"](playwright|vite|eslint|typescript)"
)


def scripts() -> list[str]:
    got = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "-co", "--exclude-standard", "*.js", "*.mjs", "*.cjs", "*.ts", "*.tsx", "*.sh"],
        capture_output=True,
        text=True,
        check=True,
    )
    # .claude/ and .agents/ hold vendored skills
    return [f for f in got.stdout.split() if f != OWNER and not f.startswith((".claude/skills/", ".agents/"))]


def test_no_script_finds_its_own_python_chrome_or_playwright() -> None:
    assert "run-tests.sh" in scripts()
    bad = []
    for f in scripts():
        with open(os.path.join(ROOT, f), encoding="utf-8", errors="replace") as fh:
            for n, line in enumerate(fh, 1):
                code = line.split("#")[0] if f.endswith(".sh") else re.sub(r"(^|\s)//.*", "", line)
                if HARD_CODED.search(code):
                    bad.append("%s:%d" % (f, n))
    assert not bad, (
        "found on one system or in the main checkout only: use `const { PY, CHROME, playwright } = "
        "require('../toolchain')`, or `node tests/toolchain.js python` in a shell script, at %s" % bad
    )


def test_every_e2e_script_looks_for_a_leftover_server_first() -> None:
    """One left on the port answered in place of the script's own, and its checks ran on old code."""
    e2e = [f for f in scripts() if f.startswith("tests/e2e_") and f.endswith(".js")]
    bad = []
    for f in e2e:
        with open(os.path.join(ROOT, f), encoding="utf-8") as fh:
            code = fh.read()
        if re.search(r"spawn\(\s*PY\b", code) and "await portsFree(" not in code:
            bad.append(f)
    assert not bad, "`await portsFree(<port>)` (tests/toolchain.js) goes before the server starts in %s" % bad


def test_a_taken_port_stops_the_script() -> None:
    js = "require('./tests/toolchain').portsFree(+process.argv[1]).then(() => console.log('free'))"
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        s.listen()
        port = str(s.getsockname()[1])
        got = subprocess.run(["node", "-e", js, port], cwd=ROOT, capture_output=True, text=True)
        assert got.returncode == 2 and port in got.stderr
    got = subprocess.run(["node", "-e", js, port], cwd=ROOT, capture_output=True, text=True)
    assert got.stdout.strip() == "free"


def test_a_scratch_script_finds_what_the_repo_uses(tmp_path: Path) -> None:
    """Scripts written outside the repo kept meeting "Cannot find module 'playwright'"."""
    js, py = tmp_path / "x.js", tmp_path / "x.py"
    js.write_text("require('playwright'); console.log(process.argv[2]);", encoding="utf-8")
    py.write_text("import aiohttp, watchparty; print('ok')", encoding="utf-8")
    for script, args, said in ((js, ["hi"], "hi"), (py, [], "ok")):
        got = subprocess.run(
            ["node", os.path.join(ROOT, OWNER), "run", str(script), *args], capture_output=True, text=True, cwd=tmp_path
        )
        assert (got.returncode, got.stdout.strip()) == (0, said), got.stderr


def test_the_build_finds_vite_from_a_checkout_without_packages(tmp_path: Path) -> None:
    """A worktree has none of its own: build-web.js alone, copied out of the repo, only has what it is given."""
    (tmp_path / "web" / "src" / "part").mkdir(parents=True)
    for name in ("build-web.js", "tsconfig.json", "package-lock.json"):
        shutil.copy(os.path.join(ROOT, name), tmp_path / name)
    # an entry of two files and a stylesheet; and what isn't ported yet, copied
    (tmp_path / "web/src/part/sum.ts").write_text("export const sum = (a: number, b: number): number => a + b;\n")
    (tmp_path / "web/src/part/look.css").write_text("p { color: red }\n")
    page = "import './part/look.css';\nimport { sum } from './part/sum.ts';\nconsole.log(sum(1, 2));\n"
    (tmp_path / "web/src/page.ts").write_text(page)
    (tmp_path / "web/old.js").write_text("var OLD = 1;\n")
    (tmp_path / "web/page.js").write_text("the file page.ts replaced, left behind\n")
    js = "require(process.argv[1]).buildWeb(process.argv[2])"
    build = ["node", "-e", js, os.path.join(ROOT, OWNER), str(tmp_path)]
    dist = tmp_path / "web" / "dist"
    subprocess.run(build, check=True)
    assert {p.name for p in dist.iterdir()} == {".built", "page.js", "page.css", "old.js"}
    assert "color: red" in (dist / "page.css").read_text()
    assert subprocess.run(["node", str(dist / "page.js")], capture_output=True, text=True).stdout == "3\n"
    # built again with nothing changed, every file keeps its time: the server's ETag is made of it, and
    # viewers would download everything again after each deploy
    times = {p.name: p.stat().st_mtime_ns for p in dist.iterdir() if p.name != ".built"}
    os.utime(dist / "old.js")
    subprocess.run(build, check=True)
    assert {p.name: p.stat().st_mtime_ns for p in dist.iterdir() if p.name != ".built"} == times
    # what is gone from web/ goes from dist/ too, and a build that fails is one
    (tmp_path / "web/old.js").unlink()
    subprocess.run(build, check=True)
    assert not (dist / "old.js").exists()
    (tmp_path / "web/src/page.ts").write_text("import './nowhere.ts';\n")
    assert subprocess.run(build, capture_output=True).returncode != 0


def test_the_python_it_finds_runs_the_server() -> None:
    env = {k: v for k, v in os.environ.items() if k != "PY"}
    got = subprocess.run(["node", os.path.join(ROOT, OWNER), "python"], capture_output=True, text=True, env=env)
    assert got.returncode == 0, "no .venv found: run uv sync"
    subprocess.run([got.stdout.strip(), "-c", "import aiohttp"], check=True)
