"""What is served, what goes into the image and what is deployed must agree.

Or a deploy crash-loops (a module left out of the image) or serves a 404 (a web file left off a list).
Review S12, 2026-10-31.
- every served file (assets.WEB_ASSETS) has one source: web/<name>, or web/src/<name>.ts(x) that is built into
  it. web/ holds nothing else but src/, dist/ and NOTICE files, so the build can copy it whole
- web/dist/ is built, whole, and carries what isn't compiled byte for byte, but for the inline scripts of a page
- the Dockerfile copies the whole server package and its launcher
- when a deploy file list is named (git config watchparty.deployConf, or WP_DEPLOY_CONF): it carries
  every server module and all the image is built from, and what it verifies is on it.
"""

from __future__ import annotations

import glob
import os
import re
import subprocess

import pytest

from helpers import own_scripts, vendored_scripts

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
COMPRESSED = (".js", ".css", ".html", ".wasm")  # what the Dockerfile's gzip line takes from web/dist/


def server_files() -> set[str]:
    """The launcher, and every module and page of the watchparty package, as paths from the repo root."""
    out = {"watchparty_server.py"}
    for d, dirs, names in os.walk(os.path.join(ROOT, "watchparty")):
        dirs[:] = [x for x in dirs if x != "__pycache__"]
        out |= {os.path.relpath(os.path.join(d, n), ROOT) for n in names if n.endswith((".py", ".html"))}
    return out


def files_in(folder: str) -> set[str]:
    """The files directly in this folder of the repo."""
    d = os.path.join(ROOT, folder)
    return {n for n in os.listdir(d) if os.path.isfile(os.path.join(d, n)) and not n.startswith(".")}


def stamp() -> assets.Built:
    got = assets.built()
    assert got is not None  # (conftest.py)
    return got


def compiled() -> set[str]:
    """What web/src/ was built into: a script for each entry, and a stylesheet if it imports one (build-web.js)."""
    return set(stamp()["compiled"])


def dockerfile() -> str:
    return open(os.path.join(ROOT, "Dockerfile"), encoding="utf-8").read()


def image_inputs() -> list[str]:
    """What the Dockerfile copies out of the checkout, as it names it (web/*.wasm, watchparty, uv.lock)."""
    lines = [ln.split()[1:-1] for ln in dockerfile().splitlines() if ln.startswith("COPY ") and "--from" not in ln]
    return sorted({src for srcs in lines for src in srcs})


def image_files() -> set[str]:
    """Every file those are, from the repo's root. The checkout's own web/dist/ stays out (.dockerignore)."""
    out: set[str] = set()
    for src in image_inputs():
        for path in glob.glob(os.path.join(ROOT, src)):
            inside = [os.path.join(d, n) for d, _, names in os.walk(path) for n in names] or [path]
            out |= {os.path.relpath(f, ROOT).replace(os.sep, "/") for f in inside}
    skip = re.compile(r"^web/dist/|(^|/)(__pycache__/|\.DS_Store$)")
    return {f for f in out if not skip.search(f)}


def test_every_package_of_the_server_is_importable_and_goes_into_the_image() -> None:
    for d, dirs, names in os.walk(os.path.join(ROOT, "watchparty")):
        dirs[:] = [x for x in dirs if x != "__pycache__"]
        if any(n.endswith(".py") for n in names):
            assert "__init__.py" in names, "%s is not a package (no __init__.py)" % os.path.relpath(d, ROOT)
    copies = [ln.split()[1:] for ln in dockerfile().splitlines() if ln.startswith("COPY ") and "--from" not in ln]
    assert ["watchparty", "./watchparty"] in copies and ["watchparty_server.py", "./"] in copies


def test_every_served_file_has_one_source_and_web_holds_nothing_else() -> None:
    served, copied, built = set(assets.WEB_ASSETS), files_in("web"), compiled()
    assert not copied & built, "in web/ and in web/src/ too: delete the one in web/: %s" % sorted(copied & built)
    have = copied | built
    assert served <= have, "served but missing from web/ and web/src/: %s" % sorted(served - have)
    extra = {n for n in have - served if not n.endswith("-NOTICE.txt")}
    assert not extra, (
        "in web/ or directly in web/src/ but not served (what an entry imports goes in a folder of web/src/, tests "
        "and harnesses in tests/): %s" % sorted(extra)
    )
    folders = {e.name for e in os.scandir(os.path.join(ROOT, "web")) if e.is_dir()}
    assert folders <= {"src", "dist"}, "a folder in web/ that nothing builds or serves: %s" % sorted(folders)


def test_web_dist_is_built_and_what_is_not_compiled_is_copied_byte_for_byte() -> None:
    assert files_in("web/dist") == files_in("web") | compiled()
    inline = re.compile(rb'<script data-inline="[^"]+"></script>')  # (a script of web/src/inline/ takes its place)
    for name in files_in("web"):
        with open(os.path.join(ROOT, "web", name), "rb") as a, open(os.path.join(ROOT, "web/dist", name), "rb") as b:
            around, built = inline.split(a.read()), b.read()
        if around[1:]:
            page = rb"<script>.*?</script>".join(re.escape(part) for part in around)
            assert re.fullmatch(page, built, re.S), name
        else:
            assert around == [built], name


def test_the_image_has_all_the_build_uses() -> None:
    assert {f for f in stamp()["inputs"] if not f.startswith("web/")} <= set(image_inputs())


def test_a_check_over_our_scripts_misses_none_that_is_served() -> None:
    """As the check for Jellyfin's old headers does, which asks own_scripts()."""
    served = {n.removesuffix(".js") for n in assets.WEB_ASSETS if n.endswith(".js") and n not in vendored_scripts()}
    assert served <= {p.stem for p in own_scripts()}


def test_a_script_in_web_is_somebody_elses() -> None:
    """Ours are web/src/'s, where tsc and eslint look. .prettierignore has the others' names."""
    ours = {n for n in files_in("web") if n.endswith(".js")} - vendored_scripts()
    assert not ours, "scripts in web/ that no package's NOTICE is for: write them in web/src/: %s" % sorted(ours)


def test_the_dockerfile_compresses_web_dist_by_extension() -> None:
    m = re.search(r"gzip -k -9 -n ([^\n&\\]+)", dockerfile())
    assert m is not None and set(m.group(1).split()) == {"*" + e for e in COMPRESSED}


def deploy_list(name: str) -> str:
    text = open(DEPLOY_CONF, encoding="utf-8").read()
    m = re.search(name + r"=\(([^)]*)\)", text)
    return m.group(1) if m else ""


@pytest.mark.skipif(not DEPLOY_CONF or not os.path.exists(DEPLOY_CONF), reason="no deploy file list named")
def test_the_deploy_list_carries_all_the_image_is_built_from() -> None:
    files = set(deploy_list("FILES").split())
    need = {"Dockerfile", ".dockerignore"} | server_files() | image_files()
    missing = sorted(need - files)
    assert not missing, "not on the deploy list's FILES (no build, a crash loop or a 404): %s" % missing
    gone = sorted(f for f in files if not os.path.exists(os.path.join(ROOT, f)))
    assert not gone, "on the deploy list's FILES but not in the repo (the deploy would refuse): %s" % gone
    verified = re.findall(r'"([^"|]+)\|', deploy_list("VERIFY_PAIRS"))
    assert set(verified) <= files, "verified but not deployed: %s" % sorted(set(verified) - files)
