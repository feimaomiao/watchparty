"""The git commands that took other agents' work with them (.claude/hooks/git-guard.js), and the way to do
without: tests/on-commit.js. `git stash` was the habit for seeing a test fail on old code, and files of
another agent were swept into a commit, or put back to the last commit, more than once."""

import json
import os
import subprocess

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
GUARD = os.path.join(".claude", "hooks", "git-guard.js")


def git(at, *args):
    subprocess.run(["git", "-C", str(at), "-c", "user.name=t", "-c", "user.email=t@t", *args], check=True)


@pytest.fixture(scope="module")
def repo(tmp_path_factory):
    """A repository with the guard in it, a worktree of it, and another repository."""
    top = tmp_path_factory.mktemp("guard")
    main = top / "main"
    (main / ".claude" / "hooks").mkdir(parents=True)
    with open(os.path.join(ROOT, GUARD), encoding="utf-8") as f:
        (main / GUARD).write_text(f.read(), encoding="utf-8")
    git(top, "init", "-q", "main")
    git(main, "add", ".")
    git(main, "commit", "-qm", "x")
    git(main, "worktree", "add", "-q", "--detach", str(top / "tree"))
    git(top, "init", "-q", "other")
    return top


def refused(repo, command, at="main"):
    call = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": str(repo / at)}
    got = subprocess.run(
        ["node", str(repo / "main" / GUARD)], input=json.dumps(call), capture_output=True, text=True, encoding="utf-8"
    )
    assert got.returncode in (0, 2), got.stderr
    assert bool(got.stderr) == (got.returncode == 2), got.stderr
    return got.returncode == 2


@pytest.mark.parametrize(
    "command",
    [
        # as they were typed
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
def test_refused_in_every_checkout(repo, command):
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
def test_refused_only_where_agents_share_the_files(repo, command):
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
def test_left_alone(repo, command):
    assert not refused(repo, command)


def test_a_branch_unrelated_to_main_is_not_pushed(repo):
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


def test_claude_runs_it_on_both_shells():
    with open(os.path.join(ROOT, ".claude", "settings.json"), encoding="utf-8") as f:
        (entry,) = json.load(f)["hooks"]["PreToolUse"]
    assert set(entry["matcher"].split("|")) == {"Bash", "PowerShell"}
    assert entry["hooks"][0]["args"] == ["${CLAUDE_PROJECT_DIR}/" + GUARD.replace(os.sep, "/")]


def test_on_commit_runs_new_tests_on_old_code_and_cleans_up():
    def run(*args):
        return subprocess.run(["node", "tests/on-commit.js", *args], cwd=ROOT, capture_output=True, text=True)

    me = "tests/server/" + os.path.basename(__file__)
    probe = "import os, sys, aiohttp; print(os.getcwd()); sys.exit(3 if os.path.exists(%r) else 4)" % me
    first = subprocess.run(["git", "rev-list", "--max-parents=0", "HEAD"], cwd=ROOT, capture_output=True, text=True)
    for args, code in (([first.stdout.split()[0]], 4), (["HEAD", "--with", me], 3)):
        got = run(*args, "--", "python", "-c", probe)
        assert got.returncode == code, got.stderr
        assert got.stdout.strip() != ROOT and not os.path.exists(got.stdout.strip())
    assert run("HEAD").returncode == 2
