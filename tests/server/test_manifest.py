"""What is served, what goes into the image and what is deployed must agree.

Or a deploy crash-loops (a module left out of the image) or serves a 404 (a web file left off a list).
Review S12, 2026-10-31.
- web/ holds the served files (assets.WEB_ASSETS) and nothing else but their NOTICE files, so the
  Dockerfile can copy and pre-compress it whole
- the Dockerfile copies the whole server package and its launcher
- when a deploy file list is named (git config watchparty.deployConf, or WP_DEPLOY_CONF): it carries
  every server module and every web file, and what it verifies is on it.
"""

from __future__ import annotations

import os
import re
import subprocess

import pytest

from watchparty import assets

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")


def _deploy_conf() -> str:
    """The host's own deploy file list, if this clone names one (it is never in the repo)."""
    path = os.environ.get("WP_DEPLOY_CONF", "")
    if not path:
        got = subprocess.run(
            ["git", "-C", ROOT, "config", "--get", "watchparty.deployConf"], capture_output=True, text=True
        )
        path = got.stdout.strip()
    return os.path.expanduser(path) if path else ""


DEPLOY_CONF = _deploy_conf()
COMPRESSED = (".js", ".css", ".html", ".wasm")  # what the Dockerfile's gzip line takes from web/


def server_files() -> set[str]:
    """The launcher, and every module and page of the watchparty package, as paths from the repo root."""
    out = {"watchparty_server.py"}
    for d, dirs, names in os.walk(os.path.join(ROOT, "watchparty")):
        dirs[:] = [x for x in dirs if x != "__pycache__"]
        out |= {os.path.relpath(os.path.join(d, n), ROOT) for n in names if n.endswith((".py", ".html"))}
    return out


def web_files() -> set[str]:
    return {n for n in os.listdir(os.path.join(ROOT, "web")) if n != ".DS_Store"}


def dockerfile() -> str:
    return open(os.path.join(ROOT, "Dockerfile"), encoding="utf-8").read()


def test_every_package_of_the_server_is_importable_and_goes_into_the_image() -> None:
    for d, dirs, names in os.walk(os.path.join(ROOT, "watchparty")):
        dirs[:] = [x for x in dirs if x != "__pycache__"]
        if any(n.endswith(".py") for n in names):
            assert "__init__.py" in names, "%s is not a package (no __init__.py)" % os.path.relpath(d, ROOT)
    copies = [ln.split()[1:] for ln in dockerfile().splitlines() if ln.startswith("COPY ") and "--from" not in ln]
    assert ["watchparty", "./watchparty"] in copies and ["watchparty_server.py", "./"] in copies


def test_web_holds_exactly_the_served_files_and_their_notices() -> None:
    served, have = set(assets.WEB_ASSETS), web_files()
    assert served <= have, "served but missing from web/: %s" % sorted(served - have)
    extra = {n for n in have - served if not n.endswith("-NOTICE.txt")}
    assert not extra, "in web/ but not served (tests and harnesses live in tests/): %s" % sorted(extra)


def test_the_dockerfile_compresses_web_by_extension() -> None:
    m = re.search(r"gzip -k -9 -n ([^\n&\\]+)", dockerfile())
    assert m is not None and set(m.group(1).split()) == {"*" + e for e in COMPRESSED}


def deploy_list(name: str) -> str:
    text = open(DEPLOY_CONF, encoding="utf-8").read()
    m = re.search(name + r"=\(([^)]*)\)", text)
    return m.group(1) if m else ""


@pytest.mark.skipif(not DEPLOY_CONF or not os.path.exists(DEPLOY_CONF), reason="no deploy file list named")
def test_the_deploy_list_carries_every_module_and_web_file() -> None:
    files = set(deploy_list("FILES").split())
    need = {"Dockerfile", "pyproject.toml", "uv.lock"} | server_files() | {"web/" + n for n in web_files()}
    missing = sorted(need - files)
    assert not missing, "not on the deploy list's FILES (the container would crash-loop or 404): %s" % missing
    gone = sorted(f for f in files if not os.path.exists(os.path.join(ROOT, f)))
    assert not gone, "on the deploy list's FILES but not in the repo (the deploy would refuse): %s" % gone
    verified = re.findall(r'"([^"|]+)\|', deploy_list("VERIFY_PAIRS"))
    assert set(verified) <= files, "verified but not deployed: %s" % sorted(set(verified) - files)
