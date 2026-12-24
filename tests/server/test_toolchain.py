"""One lookup of the checkout's Python and of Google Chrome, tests/toolchain.js.

Each script used to carry its own, right on the machine it was written on: on Windows ./run-tests.sh said
there was no .venv, so neither the tests nor the commit hook ran there, and a fix to one e2e script left
eleven copies behind.
"""

from __future__ import annotations

import os
import re
import socket
import subprocess
from pathlib import Path

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
OWNER = "tests/toolchain.js"
HARD_CODED = re.compile(
    r"\.venv[/\\]+(bin|Scripts)\b|Google Chrome\.app|chrome\.exe|channel: *['\"]chrome|require\(['\"]playwright"
)


def scripts() -> list[str]:
    got = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "-co", "--exclude-standard", "*.js", "*.sh"],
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
        if f.endswith((".js", ".py", ".sh")):
            with open(os.path.join(ROOT, f), encoding="utf-8") as fh:
                bad += ["%s:%d" % (f, n) for n, line in enumerate(fh, 1) if fixed.search(line)]
    assert not bad, "take it from freePort() (tests/toolchain.js) at %s" % bad


def test_a_free_port_can_be_listened_on() -> None:
    js = "console.log(require('./tests/toolchain').freePort())"
    got = subprocess.run(["node", "-e", js], cwd=ROOT, capture_output=True, text=True, check=True)
    with socket.socket() as s:
        s.bind(("127.0.0.1", int(got.stdout)))


def test_a_scratch_script_finds_what_the_repo_uses(tmp_path: Path) -> None:
    """Scripts written outside the repo kept meeting "Cannot find module 'playwright'"."""
    if not subprocess.run(["node", os.path.join(ROOT, OWNER), "modules"], capture_output=True).stdout.strip():
        pytest.skip("npm install not run (CI's server-only runs)")
    js, py = tmp_path / "x.js", tmp_path / "x.py"
    js.write_text("require('playwright'); console.log(process.argv[2]);", encoding="utf-8")
    py.write_text("import aiohttp, watchparty; print('ok')", encoding="utf-8")
    for script, args, said in ((js, ["hi"], "hi"), (py, [], "ok")):
        got = subprocess.run(
            ["node", os.path.join(ROOT, OWNER), "run", str(script), *args], capture_output=True, text=True, cwd=tmp_path
        )
        assert (got.returncode, got.stdout.strip()) == (0, said), got.stderr


def test_the_python_it_finds_runs_the_server() -> None:
    env = {k: v for k, v in os.environ.items() if k != "PY"}
    got = subprocess.run(["node", os.path.join(ROOT, OWNER), "python"], capture_output=True, text=True, env=env)
    assert got.returncode == 0, "no .venv found: run uv sync"
    subprocess.run([got.stdout.strip(), "-c", "import aiohttp"], check=True)
