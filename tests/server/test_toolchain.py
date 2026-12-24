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

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
OWNER = "tests/toolchain.js"
HARD_CODED = re.compile(
    r"\.venv[/\\]+(bin|Scripts)\b|Google Chrome\.app|chrome\.exe|channel: *['\"]chrome|require\(['\"]playwright"
    r"|node_modules/|(from|import) *['\"](playwright|vite|eslint|typescript)"
    r"|web['\"/\\, ]+dist\b"
)
# the build itself, and what a harness page loads, which only a browser of toolchain.js opens
OWN_DIST = ("build-web.js", "tests/harness/room-host-stub.js")


def scripts() -> list[str]:
    got = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "-co", "--exclude-standard", "*.js", "*.mjs", "*.cjs", "*.ts", "*.tsx", "*.sh"],
        capture_output=True,
        text=True,
        check=True,
    )
    # .claude/ and .agents/ hold vendored skills
    return [f for f in got.stdout.split() if f != OWNER and not f.startswith((".claude/skills/", ".agents/"))]


def test_no_script_finds_its_own_python_chrome_playwright_or_pages() -> None:
    assert "run-tests.sh" in scripts()
    bad = []
    for f in (f for f in scripts() if f not in OWN_DIST):
        with open(os.path.join(ROOT, f), encoding="utf-8", errors="replace") as fh:
            for n, line in enumerate(fh, 1):
                code = line.split("#")[0] if f.endswith(".sh") else re.sub(r"(^|\s)//.*", "", line)
                if HARD_CODED.search(code):
                    bad.append("%s:%d" % (f, n))
    assert not bad, (
        "found on one system or in the main checkout only, or web/dist/ as it was left: use `const { PY, CHROME, "
        "playwright, WEB_DIST } = require('../toolchain')`, or `node tests/toolchain.js python` in a shell script, "
        "at %s" % bad
    )


def test_every_e2e_script_looks_for_a_leftover_server_first() -> None:
    """One left on the port answered in place of the script's own, and its checks ran on old code."""
    e2e = [f for f in scripts() if f.startswith("tests/e2e_") and not f.endswith(".sh")]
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


def checkout(tmp_path: Path, build: str = "") -> Path:
    """tests/toolchain.js alone in a folder, with a build that leaves a mark and packages that do nothing."""
    for name in ("vite", "playwright", "typescript/bin"):
        (tmp_path / "repo/node_modules" / name).mkdir(parents=True)
    (tmp_path / "repo/node_modules/playwright/index.js").write_text("", encoding="utf-8")
    (tmp_path / "repo/node_modules/typescript/bin/tsc").write_text("console.log('tsc');", encoding="utf-8")
    (tmp_path / "repo/tests").mkdir(parents=True)
    shutil.copy(os.path.join(ROOT, OWNER), tmp_path / "repo/tests")
    (tmp_path / "repo/build-web.js").write_text(build + "\nconsole.error('BUILT');", encoding="utf-8")
    (tmp_path / "repo/scratch.js").write_text("console.log('ran');", encoding="utf-8")
    return tmp_path / "repo"


def node(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ, CHROME="chrome", PY="python")
    return subprocess.run(["node", *args], cwd=repo, env=env, capture_output=True, text=True)


def test_a_worktree_uses_its_own_packages_alone(tmp_path: Path) -> None:
    """With the main checkout's, all went well until the sources imported a package: Vite looks beside them only."""
    repo, tree = checkout(tmp_path), tmp_path / "tree"
    git = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]
    subprocess.run([*git, "init", "-q"], check=True)
    subprocess.run([*git, "add", "tests", "build-web.js"], check=True)
    subprocess.run([*git, "commit", "-qm", "x"], check=True)
    subprocess.run([*git, "worktree", "add", "-q", "--detach", str(tree)], check=True)
    got = node(repo, OWNER, "tsc")
    assert (got.returncode, got.stdout) == (0, "tsc\n"), got.stderr
    for command in ("tsc", "build"):
        got = node(tree, OWNER, command)
        assert (got.returncode, got.stdout) == (1, "") and "run npm ci" in got.stderr
        assert len(got.stderr.strip().split("\n")) == 1, got.stderr


HANDLES = ("CHROME", "playwright", "WEB_DIST")  # what a script needs to look at a page


def test_no_script_gets_at_the_pages_without_a_build(tmp_path: Path) -> None:
    """The harness runners passed on an old web/dist/ when run by themselves."""
    repo = checkout(tmp_path)
    for name in HANDLES:
        got = node(repo, "-e", "const t = require('./tests/toolchain'); t[process.argv[1]]; t.WEB_DIST", name)
        assert (got.returncode, got.stderr) == (0, "BUILT\n"), name  # once
    got = node(repo, OWNER, "run", "scratch.js")
    assert (got.stdout, got.stderr) == ("ran\n", "BUILT\n")


def test_a_build_that_fails_stops_the_script(tmp_path: Path) -> None:
    """Even one that takes a missing package for a reason to skip (run-realtime.js)."""
    repo = checkout(tmp_path, "process.exit(1);")
    for name in HANDLES:
        got = node(
            repo, "-e", "try { require('./tests/toolchain')[process.argv[1]] } catch {}; console.log('on')", name
        )
        assert (got.returncode, got.stdout) == (1, "") and "web/dist" in got.stderr, name
    got = node(repo, OWNER, "run", "scratch.js")
    assert (got.returncode, got.stdout) == (1, "")


FAKE_PLAYWRIGHT = """
const { EventEmitter } = require('events');
const newContext = async () => new EventEmitter();
module.exports = { chromium: { launch: async () => ({ newContext }), connect: async () => ({ newContext }) } };
"""


@pytest.mark.parametrize("start", ["launch", "connect"])
def test_an_error_on_a_page_fails_the_script(tmp_path: Path, start: str) -> None:
    """Scripts passed, or only logged it, with a ReferenceError every second in room.js."""
    repo = checkout(tmp_path)
    (repo / "node_modules/playwright/index.js").write_text(FAKE_PLAYWRIGHT, encoding="utf-8")
    js = """
      (async () => {
        const context = await (await require('./tests/toolchain').playwright.chromium[process.argv[1]]()).newContext();
        const err = { page: () => null, error: () => new ReferenceError('nope is not defined') };
        for (let i = 0; i < +process.argv[2]; i++) context.emit('weberror', err);
        process.exit(0);
      })();
    """
    assert (node(repo, "-e", js, start, "0").returncode, node(repo, "-e", js, start, "2").returncode) == (0, 1)
    assert "2 x ReferenceError: nope is not defined" in node(repo, "-e", js, start, "2").stdout


def test_the_python_it_finds_runs_the_server() -> None:
    env = {k: v for k, v in os.environ.items() if k != "PY"}
    got = subprocess.run(["node", os.path.join(ROOT, OWNER), "python"], capture_output=True, text=True, env=env)
    assert got.returncode == 0, "no .venv found: run uv sync"
    subprocess.run([got.stdout.strip(), "-c", "import aiohttp"], check=True)


def test_a_simulation_on_another_checkout_asks_for_its_packages(tmp_path: Path) -> None:
    """In one line, before anything is built or Chrome is looked for: Vite named the first import it couldn't find."""
    (tmp_path / "build-web.js").write_text("", encoding="utf-8")
    env = dict(os.environ, WP_SIM_ROOT=str(tmp_path))
    script = os.path.join(ROOT, "tests", "e2e_sim", "lib.js")
    got = subprocess.run(["node", script], env=env, capture_output=True, text=True)
    assert got.returncode == 1 and got.stderr.endswith(f"run npm ci in {tmp_path}\n") and got.stderr.count("\n") == 1
