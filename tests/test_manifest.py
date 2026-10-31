"""The served-file manifest lives in several places; these must agree, or a deploy crash-loops (a
module left out of the image) or serves a 404 (a web file left off a list). Review S12, 2026-10-31.
- the Python modules the server imports are all copied into the image (Dockerfile COPY *.py)
- the files the Dockerfile pre-compresses are served (_WEB_ASSETS), and every served file exists
- with the ops repo checked out beside it (~/ops): its deploy list carries every module
  the server imports and every served web file, and what it verifies is on it."""
import ast, os, re
import pytest
import watchparty_server as wps

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
DEPLOY_CONF = os.path.expanduser("~/deploy-files.conf")


def local_modules():
    """Top-level modules of this repo that the server needs, following imports from watchparty_server."""
    seen, todo = set(), ["watchparty_server"]
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        tree = ast.parse(open(os.path.join(ROOT, name + ".py"), encoding="utf-8").read())
        for node in ast.walk(tree):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else \
                [node.module] if isinstance(node, ast.ImportFrom) and node.module and not node.level else []
            for n in names:
                top = n.split(".")[0]
                if os.path.exists(os.path.join(ROOT, top + ".py")):
                    todo.append(top)
    return seen


def dockerfile():
    return open(os.path.join(ROOT, "Dockerfile"), encoding="utf-8").read()


def test_every_module_the_server_imports_goes_into_the_image():
    copies = [l for l in dockerfile().splitlines() if l.startswith("COPY ") and "--from" not in l]
    copied = set()
    for l in copies:
        parts = l.split()[1:-1]
        copied |= {p for p in parts if p.endswith(".py")}
    if "*.py" in copied:
        return
    missing = sorted(m + ".py" for m in local_modules() if m + ".py" not in copied)
    assert not missing, "not copied into the image: %s" % missing


def test_what_the_dockerfile_compresses_is_served_and_every_served_file_exists():
    m = re.search(r"gzip -k -9 -n ((?:[^\n]|\\\n)+)", dockerfile())
    gz = {t for t in m.group(1).split() if t != "\\"}            # (the line continuations' backslashes)
    assert gz <= set(wps._WEB_ASSETS), "compressed but not served: %s" % sorted(gz - set(wps._WEB_ASSETS))
    missing = [n for n in wps._WEB_ASSETS if not os.path.exists(os.path.join(ROOT, "web", n))]
    assert not missing, "served but missing from web/: %s" % missing


def deploy_list(name):
    text = open(DEPLOY_CONF, encoding="utf-8").read()
    m = re.search(name + r"=\(([^)]*)\)", text)
    return m.group(1) if m else ""


@pytest.mark.skipif(not os.path.exists(DEPLOY_CONF), reason="the ops repo (~/ops) isn't here")
def test_the_deploy_list_carries_every_module_and_served_file():
    files = set(deploy_list("FILES").split())
    need = {"Dockerfile", "requirements.txt"} | {m + ".py" for m in local_modules()} | {"web/" + n for n in wps._WEB_ASSETS}
    missing = sorted(need - files)
    assert not missing, "not on deploy-files.conf FILES (the container would crash-loop or 404): %s" % missing
    verified = re.findall(r'"([^"|]+)\|', deploy_list("VERIFY_PAIRS"))
    assert set(verified) <= files, "verified but not deployed: %s" % sorted(set(verified) - files)
