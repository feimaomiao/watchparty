"""One lookup of the checkout's Python, Google Chrome and npm packages, tests/toolchain.ts.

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
import time
from pathlib import Path

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
OWNER = "tests/toolchain.ts"
HARD_CODED = re.compile(
    r"\.venv[/\\]+(bin|Scripts)\b|Google Chrome\.app|chrome\.exe|channel: *['\"]chrome|node_modules/"
    r"|\brequire\(\s*['\"]playwright|(\bfrom|\bimport) *\(?\s*['\"](playwright|vite|eslint)\b"
    r"|web['\"/\\, ]+dist\b"
)
# the build and the lint themselves, and what a harness page loads, which only a browser of toolchain.ts opens
OWN_LOOKUP = ("build-web.ts", "eslint.config.ts", "tests/harness/room-host-stub.js")

# a type is gone before anything runs (and `import ts from 'typescript'` is this checkout's, whoever asks)
TYPE_IMPORT = re.compile(r"^import type\b[^;]*;", re.M)

MADE = re.compile(r"mkdtempSync\(.*['\"](wp-[\w-]+-)['\"]\)")


def read(f: str) -> str:
    return (Path(ROOT) / f).read_text(encoding="utf-8")


def scripts() -> list[str]:
    got = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "-co", "--exclude-standard", "*.js", "*.mjs", "*.cjs", "*.ts", "*.tsx", "*.sh"],
        capture_output=True,
        text=True,
        check=True,
    )
    # .claude/ and .agents/ hold vendored skills
    return [f for f in got.stdout.split() if f != OWNER and not f.startswith((".claude/skills/", ".agents/"))]


def looked_up(code: str, comment: str = r"(^|\s)//.*") -> list[int]:
    """The lines that find one of these themselves."""
    code = TYPE_IMPORT.sub(lambda m: "\n" * m[0].count("\n"), code)
    return [n for n, line in enumerate(code.splitlines(), 1) if HARD_CODED.search(re.sub(comment, "", line))]


def test_no_script_finds_its_own_python_chrome_playwright_or_pages() -> None:
    assert {"run-tests.sh", "tests/harness/serve.ts", "tests/e2e_sim/cdp.ts"} <= set(scripts())
    bad = []
    for f in (f for f in scripts() if f not in OWN_LOOKUP):
        code = (Path(ROOT) / f).read_text(encoding="utf-8", errors="replace")
        lines = looked_up(code, "#.*") if f.endswith(".sh") else looked_up(code)
        bad += ["%s:%d" % (f, n) for n in lines]
    assert not bad, (
        "found on one system or in the main checkout only, or web/dist/ as it was left: use `const { PY, CHROME, "
        "playwright, WEB_DIST } = toolchain` (`import toolchain from '../toolchain.ts'`), or `node tests/toolchain.ts python` in a shell script, "
        "at %s" % bad
    )


def test_what_counts_as_a_lookup() -> None:
    for code in (
        "const { chromium } = require('playwright');",
        "import { chromium } from 'playwright';",
        "import playwright, {\n  type Page\n} from 'playwright';",
        "import 'playwright';",
        "const { chromium } = await import('playwright');",
        "import { build } from 'vite';",
        "const dist = path.join(ROOT, 'web', 'dist');",
        "spawn('.venv/bin/python', []);",
    ):
        assert looked_up(code), code
    for code in (
        "import type { Page } from 'playwright';\nimport ts from 'typescript';",
        "import type {\n  Browser,\n  Page\n} from 'playwright';",
        "import toolchain from '../toolchain.ts';",
        "// import { chromium } from 'playwright';",
    ):
        assert not looked_up(code), code


def test_no_script_picks_a_port_itself() -> None:
    """The same script in two worktrees met on it, and a server left on it answered with old code."""
    fixed = re.compile(
        r"--port['\", ]+\d|[lL]isten\([1-9]|TCPSite\([^)]*, [1-9]\d+\)|(?<!\$)\bport\s*[=:|(]+\s*[1-9]\d{3}"
        r"|goto\(['\"`]http://127\.0\.0\.1:\d|(?:BASE|WP2?) = ['\"`]http://127\.0\.0\.1:\d",
        re.I,
    )
    got = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "-co", "--exclude-standard", "tests/e2e_*", "tests/harness"],
        capture_output=True,
        text=True,
        check=True,
    )
    bad = []
    for f in got.stdout.split():
        if f.endswith((".js", ".ts", ".py", ".sh")):
            with open(os.path.join(ROOT, f), encoding="utf-8") as fh:
                bad += ["%s:%d" % (f, n) for n, line in enumerate(fh, 1) if fixed.search(line)]
    assert not bad, "take it from freePort() (tests/toolchain.ts) at %s" % bad


def test_a_script_that_starts_the_server_takes_its_port_from_us() -> None:
    """freePort() builds web/dist/ first: a server started on another port could answer with old pages."""
    asks = re.compile(r"\bfreePort\(\)|\bfreePort\b.*\btoolchain\b|['\"]\./addresses(\.[jt]s)?['\"]")
    e2e = [f for f in scripts() if f.startswith("tests/e2e_") and not f.endswith(".sh")]
    start = [f for f in e2e if re.search(r"spawn\(\s*(?:\w+\.)?PY\b", read(f))]
    assert "tests/e2e_sim/lib.ts" in start and "tests/e2e_call/admin_check.ts" in start
    bad = [f for f in start if not asks.search(read(f))]
    assert not bad, "take the port from freePort() (tests/toolchain.ts) or tests/e2e_call/addresses.ts in %s" % bad


def test_a_free_port_can_be_listened_on(tmp_path: Path) -> None:
    got = node(checkout(tmp_path), "-e", "console.log(require('./tests/toolchain.ts').freePort())")
    with socket.socket() as s:
        s.bind(("127.0.0.1", int(got.stdout)))


def test_what_old_runs_left_is_swept(tmp_path: Path) -> None:
    for name, hours in (("wp-room-old", 4), ("wp-room-new", 1), ("wp-subsync-store-old", 4), ("wp-on-commit-old", 4)):
        (tmp_path / name / "film").mkdir(parents=True)
        at = time.time() - hours * 3600
        os.utime(tmp_path / name, (at, at))
    js = "require('./tests/toolchain.ts').sweep(process.argv[1])"
    subprocess.run(["node", "-e", js, str(tmp_path)], cwd=ROOT, check=True)
    assert sorted(p.name for p in tmp_path.iterdir()) == ["wp-on-commit-old", "wp-room-new", "wp-subsync-store-old"]

    made = {m for f in scripts() if f.startswith("tests/e2e_") for m in MADE.findall(read(f))}
    for name in made:
        (tmp_path / (name + "x")).mkdir()
        os.utime(tmp_path / (name + "x"), (0, 0))
    subprocess.run(["node", "-e", js, str(tmp_path)], cwd=ROOT, check=True)
    left = sorted(n for n in made if (tmp_path / (n + "x")).exists())
    assert made and not left, "no sweep takes these temp folders away: add them to LEFT in %s: %s" % (OWNER, left)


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
    """tests/toolchain.ts alone in a folder, with a build that leaves a mark and packages that do nothing."""
    for name in ("vite", "playwright", "typescript/bin"):
        (tmp_path / "repo/node_modules" / name).mkdir(parents=True)
    (tmp_path / "repo/node_modules/playwright/index.js").write_text("exports.chromium = null;", encoding="utf-8")
    (tmp_path / "repo/node_modules/typescript/bin/tsc").write_text("console.log('tsc');", encoding="utf-8")
    (tmp_path / "repo/tests").mkdir(parents=True)
    shutil.copy(os.path.join(ROOT, OWNER), tmp_path / "repo/tests")
    (tmp_path / "repo/build-web.ts").write_text(build + "\nconsole.error('BUILT');", encoding="utf-8")
    (tmp_path / "repo/scratch.js").write_text("console.log('ran');", encoding="utf-8")
    return tmp_path / "repo"


def node(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ, CHROME="chrome", PY="python", **dict.fromkeys(("TMPDIR", "TEMP", "TMP"), str(repo)))
    return subprocess.run(["node", *args], cwd=repo, env=env, capture_output=True, text=True)


def test_a_worktree_uses_its_own_packages_alone(tmp_path: Path) -> None:
    """With the main checkout's, all went well until the sources imported a package: Vite looks beside them only."""
    repo, tree = checkout(tmp_path), tmp_path / "tree"
    git = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]
    subprocess.run([*git, "init", "-q"], check=True)
    subprocess.run([*git, "add", "tests", "build-web.ts"], check=True)
    subprocess.run([*git, "commit", "-qm", "x"], check=True)
    subprocess.run([*git, "worktree", "add", "-q", "--detach", str(tree)], check=True)
    got = node(repo, OWNER, "tsc")
    assert (got.returncode, got.stdout) == (0, "tsc\n"), got.stderr
    for command in ("tsc", "build"):
        got = node(tree, OWNER, command)
        assert (got.returncode, got.stdout) == (1, "") and "run npm ci" in got.stderr
        assert len(got.stderr.strip().split("\n")) == 1, got.stderr


# what a script needs to look at a page, or to serve it
HANDLES = (".CHROME", ".playwright", ".WEB_DIST", ".freePort()")


def test_no_script_gets_at_the_pages_without_a_build(tmp_path: Path) -> None:
    """The harness runners passed on an old web/dist/ when run by themselves."""
    repo = checkout(tmp_path)
    for name in HANDLES:
        got = node(repo, "-e", f"const t = require('./tests/toolchain.ts'); t{name}; t.WEB_DIST")
        assert (got.returncode, got.stderr) == (0, "BUILT\n"), name  # once
    got = node(repo, OWNER, "run", "scratch.js")
    assert (got.stdout, got.stderr) == ("ran\n", "BUILT\n")


def test_a_build_that_fails_stops_the_script(tmp_path: Path) -> None:
    """Even one that takes a missing package for a reason to skip (run-realtime.ts)."""
    repo = checkout(tmp_path, "process.exit(1);")
    for name in HANDLES:
        got = node(repo, "-e", f"try {{ require('./tests/toolchain.ts'){name} }} catch {{}}; console.log('on')")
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
        const context = await (await require('./tests/toolchain.ts').playwright.chromium[process.argv[1]]()).newContext();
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
    (tmp_path / "build-web.ts").write_text("", encoding="utf-8")
    # (as run-tests.sh does: a word of Node's own about package.json)
    env = dict(os.environ, WP_SIM_ROOT=str(tmp_path), NODE_OPTIONS="--disable-warning=MODULE_TYPELESS_PACKAGE_JSON")
    script = os.path.join(ROOT, "tests", "e2e_sim", "lib.ts")
    got = subprocess.run(["node", script], env=env, capture_output=True, text=True)
    assert got.returncode == 1 and got.stderr.endswith(f"run npm ci in {tmp_path}\n") and got.stderr.count("\n") == 1
