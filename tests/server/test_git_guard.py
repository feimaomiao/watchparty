from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
GUARD = os.path.join(".claude", "hooks", "git-guard.ts")


def git(at: Path, *args: str) -> None:
    own = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]
    subprocess.run(["git", "-C", str(at), *own, *args], check=True)


@pytest.fixture(scope="module")
def repo(tmp_path_factory: pytest.TempPathFactory) -> Path:
    top = tmp_path_factory.mktemp("guard")
    main = top / "main"
    (main / ".claude" / "hooks").mkdir(parents=True)
    with open(os.path.join(ROOT, GUARD), encoding="utf-8") as f:
        (main / GUARD).write_text(f.read(), encoding="utf-8")
    (main / "package.json").write_text('{"type": "module"}', encoding="utf-8")
    git(top, "init", "-q", "main")
    git(main, "add", ".")
    git(main, "commit", "-qm", "x")
    git(main, "worktree", "add", "-q", "--detach", str(top / "tree"))
    git(top, "init", "-q", "other")
    return top


def as_claude_starts_it(project: Path) -> list[str]:
    with open(os.path.join(ROOT, ".claude", "settings.json"), encoding="utf-8") as f:
        (entry,) = json.load(f)["hooks"]["PreToolUse"]
    assert set(entry["matcher"].split("|")) == {"Bash", "PowerShell"}
    (hook,) = entry["hooks"]
    return [hook["command"], *(a.replace("${CLAUDE_PROJECT_DIR}", project.as_posix()) for a in hook["args"])]


def refused(repo: Path, command: str, at: str = "main", node_options: str = "") -> bool:
    call = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": str(repo / at)}
    got = subprocess.run(
        as_claude_starts_it(repo / "main"),
        input=json.dumps(call),
        capture_output=True,
        text=True,
        encoding="utf-8",
        env={**os.environ, "NODE_OPTIONS": node_options},
    )
    assert got.returncode in (0, 2), got.stderr
    assert bool(got.stderr) == (got.returncode == 2), got.stderr
    return got.returncode == 2


@pytest.mark.parametrize(
    "command",
    [
        "git stash -q && .venv/Scripts/python -m pytest -q tests/server/test_copy_cache.py",
        "node t.js | tail -15; git stash -q && (node t.js && echo BASE_OK || echo BASE_FAIL); git stash pop -q",
        'echo "== main\'s code"; git stash push -q watchparty && $P -m pytest -q',
        "git stash",
        "git stash drop",
        "git commit --no-verify -m x",
        "git commit -nm x",
        "git -c core.hooksPath=/dev/null merge x",
    ],
)
def test_refused_in_every_checkout(repo: Path, command: str) -> None:
    assert refused(repo, command) and refused(repo, command, "tree")
    assert not refused(repo, command, "other"), "another repository is not ours to guard"


@pytest.mark.parametrize(
    "command",
    [
        "git add -A",
        "git add -u && git commit -m x",
        "git add .",
        "git commit -qam docs",
        "git checkout -- docs/development.md",
        "git checkout -q -- .",
        "git restore web/room.js",
        "git reset --hard origin/main",
        "git clean -fd",
    ],
)
def test_refused_only_where_agents_share_the_files(repo: Path, command: str) -> None:
    assert refused(repo, command)
    assert not refused(repo, command, "tree"), "a worktree is one agent's own"
    assert refused(repo, "cd ../main && " + command, "tree") and refused(repo, "git -C ../main" + command[3:], "tree")


@pytest.mark.parametrize(
    "command",
    [
        "git stash list",
        "git stash pop",
        "git add web/room.js tests/server/test_call.py",
        "git commit -m 'no more git stash; git add -A'",
        "git commit -F - <<'E'\nabout\ngit stash\nE",
        "git checkout -b fix/x origin/main",
        "git restore --staged web/room.js",
        "git diff --stat; git log -n 3; echo git add -A",
        'cd "$S/clone" && git add . && git commit -qam x',
    ],
)
def test_left_alone(repo: Path, command: str) -> None:
    assert not refused(repo, command)


ME = socket.gethostname()


@pytest.mark.parametrize(
    "command",
    [
        f"ssh -o ConnectTimeout=8 me@{ME} 'K=$(cat ~/.config/key); curl -s http://127.0.0.1:8096/Plugins'",
        f"W=/x/tree; cd $W; hostname -s\nssh -o ConnectTimeout=6 -o BatchMode=yes {ME} 'docker ps'",
        f"ssh {ME.split('.')[0].upper()} true",
        f"SECRET=$(ssh -p22 -l me {ME} 'cat ~/secret') node t.ts",
        f"ssh ssh://me@{ME}:22 true",
    ],
)
def test_no_ssh_to_the_machine_it_is_on(repo: Path, command: str) -> None:
    assert refused(repo, command) and refused(repo, command, "tree") and refused(repo, command, "other")


@pytest.mark.parametrize(
    "command",
    [
        f"ssh me@not-{ME} 'hostname'",
        f"ssh -l {ME} elsewhere.example 'ping {ME}'",
        f"echo ssh {ME}; git commit -m 'ssh {ME}'",
        "ssh -V",
    ],
)
def test_ssh_elsewhere_is_left_alone(repo: Path, command: str) -> None:
    assert not refused(repo, command)


def test_a_branch_unrelated_to_main_is_not_pushed(repo: Path) -> None:
    main = repo / "main"
    git(main, "branch", "old")
    git(repo / "tree", "commit", "-q", "--allow-empty", "-m", "new history")
    git(repo / "tree", "update-ref", "refs/remotes/origin/main", "HEAD")
    git(repo / "tree", "commit", "-q", "--allow-empty", "-m", "work")
    git(repo / "tree", "branch", "new")
    for command in ("git push", "git push -u origin old", "git push origin HEAD:old", "git push --all origin"):
        assert refused(repo, command), command
    for command in ("git push -u origin new", "git push origin --delete old", "git push origin :old"):
        assert not refused(repo, command, "tree"), command


def test_no_git_command_runs_where_the_guard_does_not_start(repo: Path) -> None:
    """Claude Code goes on after a hook that fails in any other way than with 2, so the guard would just be gone."""
    before_ts = "--no-experimental-strip-types"
    assert refused(repo, "git status", node_options=before_ts)
    assert not refused(repo, "node --version", node_options=before_ts)


def test_on_commit_runs_new_tests_on_old_code_and_cleans_up(tmp_path: Path) -> None:
    here = tmp_path / "repo"
    (here / "tests").mkdir(parents=True)
    for f in ("on-commit.ts", "toolchain.ts"):
        shutil.copy(os.path.join(ROOT, "tests", f), here / "tests")
    git(here, "init", "-q")
    git(here, "add", ".")
    git(here, "commit", "-q", "-m", "old")
    (here / "tests" / "new.py").write_text("", encoding="utf-8")

    temp = tmp_path / "temp"
    temp.mkdir()

    def run(*args: str) -> subprocess.CompletedProcess[str]:
        env = dict(os.environ, PY=sys.executable, TMPDIR=str(temp), TEMP=str(temp), TMP=str(temp))
        return subprocess.run(["node", "tests/on-commit.ts", *args], cwd=here, env=env, capture_output=True, text=True)

    probe = "import os, sys, aiohttp; print(os.getcwd()); sys.exit(3 if os.path.exists('tests/new.py') else 4)"
    for args, code in ((["HEAD"], 4), (["HEAD", "--with", "tests/new.py"], 3)):
        got = run(*args, "--", "python", "-c", probe)
        assert got.returncode == code, got.stderr
        assert got.stdout.strip() != str(here) and not os.path.exists(got.stdout.strip())
    assert run("HEAD").returncode == 2
    got = run("no-such-ref", "--", "node", "-v")
    assert (got.returncode, got.stdout, got.stderr) == (2, "", "no such commit: no-such-ref\n")
    assert not list(temp.iterdir())


def test_on_commit_builds_with_this_checkouts_packages_and_leaves_them_alone(tmp_path: Path) -> None:
    here = tmp_path / "repo"
    (here / "web" / "src").mkdir(parents=True)
    (here / "tests").mkdir()
    for f in ("build-web.ts", "tsconfig.json", "package-lock.json", "tests/on-commit.ts", "tests/toolchain.ts"):
        shutil.copy(os.path.join(ROOT, f), here / f)
    (here / "web/src/page.ts").write_text("import five from 'tiny';\nconsole.log(five);\n", encoding="utf-8")
    (here / ".gitignore").write_text("node_modules/\n", encoding="utf-8")
    git(here, "init", "-q")
    git(here, "add", ".")
    git(here, "commit", "-q", "-m", "x")
    packages = here / "node_modules"
    for name, script in (("tiny", "module.exports = 5;\n"), ("@some/tool", "")):
        (packages / name).mkdir(parents=True)
        (packages / name / "index.js").write_text(script, encoding="utf-8")
        (packages / name / "package.json").write_text('{"name": "tiny", "version": "1.0.0"}', encoding="utf-8")
        (packages / name / "LICENSE").write_text("Do as you like.", encoding="utf-8")
    vite = json.dumps(Path(ROOT, "node_modules/vite/dist/node/index.js").resolve().as_uri())
    (packages / "vite").mkdir()
    (packages / "vite/package.json").write_text('{"type": "module", "exports": "./index.js"}', encoding="utf-8")
    (packages / "vite/index.js").write_text(f"export * from {vite};\n", encoding="utf-8")
    before = {p: p.read_bytes() for p in packages.rglob("*") if p.is_file()}

    # what a page prints, and then what npm does: `install` replaces single packages, `ci` empties node_modules/
    install = "fs.rmSync('node_modules/@some/tool', { recursive: true });"
    ci = "for (const n of fs.readdirSync('node_modules')) fs.rmSync('node_modules/' + n, { recursive: true });"
    for js in ("", install, ci):
        got = subprocess.run(
            ["node", "tests/on-commit.ts", "HEAD", "--", "node", "-e", "require('./web/dist/page.js');" + js],
            cwd=here,
            env=dict(os.environ, PY=sys.executable),
            capture_output=True,
            text=True,
        )
        assert (got.returncode, got.stdout) == (0, "5\n"), got.stderr
        assert {p: p.read_bytes() for p in packages.rglob("*") if p.is_file()} == before


def test_the_tests_leave_the_repository_being_committed_to_alone(tmp_path: Path) -> None:
    git(tmp_path, "init", "-q")
    config = (tmp_path / ".git" / "config").read_text(encoding="utf-8")
    hook = {"GIT_DIR": str(tmp_path / ".git"), "GIT_INDEX_FILE": str(tmp_path / ".git" / "index")}
    got = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", __file__, "-k", "test_left_alone"],
        cwd=ROOT,
        env=dict(os.environ, **hook),
        capture_output=True,
        text=True,
    )
    assert got.returncode == 0, got.stdout
    assert (tmp_path / ".git" / "config").read_text(encoding="utf-8") == config
    assert not (tmp_path / ".git" / "index").exists()
