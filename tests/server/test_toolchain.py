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
