"""Each checkout has a throwaway Jellyfin of its own, and none takes another's.

"up" used to begin with `docker rm -f wp-sptest`, whoever's it was: a second worktree that wanted to test
removed the Jellyfin under the first one's running test. Docker here is a stand-in that keeps its containers
in a file; its `run`, which makes the movies, fails, so "up" stops right after it has claimed a container.
"""

from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
from pathlib import Path
from typing import TypedDict

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SCRIPT = os.path.join(ROOT, "tests", "e2e_jellyfin", "throwaway_jellyfin.sh")
INSTANCE = os.path.join(ROOT, "tests", "e2e_jellyfin", "instance.ts")
LABEL = "wp-sptest.checkout"

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="the stand-in for docker is a script with a #! line")

DOCKER = """#!%s
import json, os, sys
path = os.environ["FAKE_DOCKER"]
have = json.load(open(path, encoding="utf-8"))
args = sys.argv[1:]
LATER = {"named": "named, still", "named, still": "created"}
if args[0] == "version":
    print("amd64")
elif args[0] == "ps":
    want = args[args.index("--filter") + 1].removeprefix("label=%s=")
    print("\\n".join(n for n, c in have.items() if c["owner"] == want and ("-a" in args or c["status"] == "running")))
elif args[:2] == ["container", "inspect"]:
    if args[-1] not in have:
        sys.exit("no such container")
    c = have[args[-1]]
    if c["status"] in LATER:
        c["status"] = LATER[c["status"]]
        json.dump(have, open(path, "w", encoding="utf-8"))
        sys.exit("no such container")
    print("id-%%s|%%s|%%s" %% (args[-1], c["status"], c["owner"]))
elif args[0] == "create":
    name = args[args.index("--name") + 1]
    if name in have:
        sys.exit("name in use")
    have[name] = {"status": "created", "owner": args[args.index("--label") + 1].split("=", 1)[1]}
elif args[0] == "rm":
    for n in args[2:]:
        have.pop(n.removeprefix("id-"), None)
elif args[0] != "volume":
    sys.exit(7)
json.dump(have, open(path, "w", encoding="utf-8"))
""" % (sys.executable, LABEL)


class Container(TypedDict):
    status: str
    owner: str


class Machine:
    """One Docker, and checkouts a, b and c beside each other."""

    def __init__(self, tmp: Path) -> None:
        self.state = tmp / "docker.json"
        self.bin = tmp / "bin"
        self.bin.mkdir()
        (self.bin / "docker").write_text(DOCKER, encoding="utf-8")
        (self.bin / "docker").chmod(0o755)
        self.a, self.b, self.c = (str(tmp / n) for n in "abc")
        for d in (self.a, self.b, self.c):
            os.mkdir(d)
        self.put({})

    def put(self, have: dict[str, Container]) -> None:
        self.state.write_text(json.dumps(have), encoding="utf-8")

    def owners(self) -> dict[str, str]:
        have: dict[str, Container] = json.loads(self.state.read_text(encoding="utf-8"))
        return {name: c["owner"] for name, c in have.items()}

    def call(self, checkout: str | None, *cmd: str) -> subprocess.CompletedProcess[str]:
        env = {k: v for k, v in os.environ.items() if not k.startswith("WP_SPTEST")}
        env |= {"PATH": "%s%s%s" % (self.bin, os.pathsep, env["PATH"]), "FAKE_DOCKER": str(self.state)}
        if checkout:
            env["WP_SPTEST_CHECKOUT"] = checkout
        return subprocess.run(cmd, env=env, capture_output=True, text=True)

    def sh(self, checkout: str | None, what: str) -> subprocess.CompletedProcess[str]:
        return self.call(checkout, "bash", SCRIPT, what)

    def run_all(self) -> None:
        """What `docker start` would do."""
        self.put({name: {"status": "running", "owner": owner} for name, owner in self.owners().items()})


@pytest.fixture
def m(tmp_path: Path) -> Machine:
    return Machine(tmp_path)


def test_two_checkouts_have_one_each_and_a_third_is_told_who(m: Machine) -> None:
    m.sh(m.a, "up")
    m.sh(m.b, "up")
    both = {"wp-sptest": m.a, "wp-sptest-1": m.b}
    assert m.owners() == both
    got = m.sh(m.c, "up")
    assert got.returncode == 1 and m.a in got.stderr and m.b in got.stderr
    assert m.owners() == both


def test_up_again_keeps_the_same_one(m: Machine) -> None:
    m.sh(m.a, "up")
    m.sh(m.b, "up")
    m.sh(m.a, "down")
    m.sh(m.b, "up")
    assert m.owners() == {"wp-sptest-1": m.b}


def test_down_removes_only_its_own(m: Machine) -> None:
    m.sh(m.a, "up")
    assert m.sh(m.b, "down").returncode == 0
    assert m.owners() == {"wp-sptest": m.a}
    assert m.sh(m.a, "down").returncode == 0
    assert m.owners() == {}


def test_one_nobody_uses_is_taken(m: Machine) -> None:
    m.put({"wp-sptest": {"status": "exited", "owner": m.a}})
    m.sh(m.b, "up")
    assert m.owners() == {"wp-sptest": m.b}
    m.put({"wp-sptest": {"status": "running", "owner": m.a + "-removed"}})
    m.sh(m.b, "up")
    assert m.owners() == {"wp-sptest": m.b}


def test_the_loser_of_a_race_goes_on_to_the_next(m: Machine) -> None:
    """Docker keeps the name for the winner a moment before it knows the container: that is not another failure."""
    m.put({"wp-sptest": {"status": "named", "owner": m.b}})
    m.sh(m.a, "up")
    assert m.owners() == {"wp-sptest": m.b, "wp-sptest-1": m.a}


def test_one_from_before_the_labels_is_left_alone(m: Machine) -> None:
    m.put({"wp-sptest": {"status": "running", "owner": ""}})
    m.sh(m.a, "up")
    assert m.owners() == {"wp-sptest": "", "wp-sptest-1": m.a}


def test_the_test_scripts_find_their_own_checkouts(m: Machine) -> None:
    m.sh(m.a, "up")
    m.sh(m.b, "up")
    m.run_all()
    for checkout, port in ((m.a, 18096), (m.b, 18196)):
        url = "http://127.0.0.1:%d" % port
        assert m.sh(checkout, "url").stdout.strip() == url
        assert m.call(checkout, "node", INSTANCE).stdout.strip() == url
    assert m.sh(m.c, "url").returncode == 1
    got = m.call(m.c, "node", INSTANCE)
    assert got.returncode == 2 and not got.stdout and "throwaway_jellyfin.sh" in got.stderr


def test_both_name_a_checkout_the_same_way(m: Machine) -> None:
    """Without the variable: the shell writes the label, node looks for it."""
    m.sh(None, "up")
    m.run_all()
    assert m.call(None, "node", INSTANCE).stdout.strip() == "http://127.0.0.1:18096"


def test_two_scripts_never_share_one(m: Machine) -> None:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = str(s.getsockname()[1])
    hold = "require(process.argv[1]).onlyOne(+process.argv[2]); setTimeout(() => console.log('on its own'), 300)"
    cmd = ["node", "-e", hold + "; process.stdin.resume()", INSTANCE, port]
    env = os.environ | {"WP_SPTEST_URL": "http://127.0.0.1:1"}
    with subprocess.Popen(cmd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as first:
        assert first.stdout and first.stdout.readline().strip() == "on its own"
        second = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert second.returncode == 2 and "another script" in second.stderr
        first.kill()
    third = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
    assert (third.returncode, third.stdout.strip()) == (0, "on its own")


def test_no_script_names_a_jellyfin_itself() -> None:
    """One that did would test on another checkout's."""
    fixed = re.compile(r"18[01]96|(?:exec|logs|pause|inspect)\W+wp-sptest")
    bad = []
    for folder in ("e2e_room", "e2e_sim", "e2e_jellyfin"):
        for f in sorted(Path(ROOT, "tests", folder).iterdir()):
            if f.suffix in (".js", ".ts", ".sh", ".py") and str(f) not in (SCRIPT, INSTANCE):
                lines = f.read_text(encoding="utf-8").splitlines()
                bad += ["%s/%s:%d" % (folder, f.name, n) for n, line in enumerate(lines, 1) if fixed.search(line)]
    assert not bad, "ask tests/e2e_jellyfin/instance.ts for JF and NAME at %s" % bad
