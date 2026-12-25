"""build-web.ts, run on a small checkout of its own: what comes out, when it counts as old, and its file times."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from helpers import link_folder

from watchparty import assets

ROOT = Path(__file__).resolve().parents[2]
TOOLCHAIN = str(ROOT / "tests" / "toolchain.ts")
PAGE = "import './part/look.css';\nimport { sum } from './part/sum.ts';\nconsole.log(sum(1, 2));\n"
LONG_AGO = 1_500_000_000
RUN = "Run: npm install && npm run build"  # both: an update can bring other packages


def build(site: Path, **env: str) -> subprocess.CompletedProcess[str]:
    """The build of that checkout, with this one's Vite."""
    js = "try { require(process.argv[1]).default.buildWeb(process.argv[2]) } catch (e) { process.exitCode = 1 }"
    return subprocess.run(
        ["node", "-e", js, TOOLCHAIN, str(site)], env={**os.environ, **env}, capture_output=True, text=True
    )


@pytest.fixture
def site(tmp_path: Path) -> Path:
    """An entry of two files and a stylesheet, and a script that hasn't moved; built."""
    (tmp_path / "web/src/part").mkdir(parents=True)
    for name in ("build-web.ts", "tsconfig.json", "package.json", "package-lock.json"):
        shutil.copy(ROOT / name, tmp_path / name)
    (tmp_path / "web/src/part/sum.ts").write_text(
        "export const sum = (a: number, b: number): number => a + b;\n", encoding="utf-8"
    )
    (tmp_path / "web/src/part/look.css").write_text("p { color: red }\n", encoding="utf-8")
    (tmp_path / "web/src/page.ts").write_text(PAGE, encoding="utf-8")
    (tmp_path / "web/old.js").write_text("var OLD = 1;\n", encoding="utf-8")
    (tmp_path / "node_modules").mkdir()
    link_folder(tmp_path / "node_modules/vite", ROOT / "node_modules/vite")
    got = build(tmp_path)
    assert got.returncode == 0, got.stderr
    return tmp_path


def sources(site: Path) -> list[Path]:
    return [p for p in site.rglob("*") if p.is_file() and "dist" not in p.parts]


def served(site: Path) -> dict[str, tuple[int, bytes]]:
    """Each file of web/dist/ that can be served: its time, which the server's ETag is made of, and its bytes."""
    return {p.name: (p.stat().st_mtime_ns, p.read_bytes()) for p in (site / "web/dist").iterdir() if p.name[0] != "."}


def test_an_entry_becomes_one_script_and_the_rest_is_copied(site: Path) -> None:
    dist = site / "web/dist"
    (site / "web/page.js").write_text("the file page.ts replaced, left behind\n", encoding="utf-8")
    assert build(site).returncode == 0
    assert set(served(site)) == {"page.js", "page.css", "old.js"}
    assert "color: red" in (dist / "page.css").read_text(encoding="utf-8")
    assert subprocess.run(["node", str(dist / "page.js")], capture_output=True, text=True).stdout == "3\n"
    # what is gone from web/ goes from dist/ too, and a build that fails is one
    (site / "web/old.js").unlink()
    assert build(site).returncode == 0
    assert not (dist / "old.js").exists()
    (site / "web/src/page.ts").write_text("import './nowhere.ts';\n", encoding="utf-8")
    assert build(site).returncode != 0


def test_a_page_has_its_inline_scripts_in_it(site: Path) -> None:
    dist, page, code = site / "web/dist", site / "web/page.html", site / "web/src/inline/early.ts"
    code.parent.mkdir()
    code.write_text("import { sum } from '../part/sum.ts';\nconsole.log(sum(2, 3), '$&');\n", encoding="utf-8")
    marker = '<script data-inline="early.ts"></script>'
    page.write_text(f"<head>{marker}</head>\n<body>{marker}</body>\n", encoding="utf-8")
    assert build(site).returncode == 0
    assert set(served(site)) == {"page.js", "page.css", "old.js", "page.html"}
    html = (dist / "page.html").read_text(encoding="utf-8")
    head, body = re.findall(r"<script>(.*?)</script>", html, re.S)
    assert head == body and re.sub(r"<script>.*?</script>", "", html, flags=re.S) == "<head></head>\n<body></body>\n"
    assert subprocess.run(["node", "-e", head], capture_output=True, text=True).stdout == "5 $&\n"
    # a page is as new as the scripts in it
    was = served(site)["page.html"][0]
    (site / "web/src/part/sum.ts").write_text("export const sum = (): number => 6;\n", encoding="utf-8")
    assert build(site).returncode == 0 and served(site)["page.html"][0] > was


@pytest.mark.parametrize(
    ("code", "marker", "said"),
    [
        ("console.log('<!--<script>');", '<script data-inline="early.ts"></script>', "would end there in page.html"),
        ("import '../part/look.css';", '<script data-inline="early.ts"></script>', "early.css"),
        ("", '<script data-inline="gone.ts"></script>', "gone.ts"),
        ("", '<script data-inline="early.ts" ></script>', 'write <script data-inline="<name>.ts"></script>'),
    ],
)
def test_an_inline_script_that_cannot_be_in_a_page_stops_the_build(
    site: Path, code: str, marker: str, said: str
) -> None:
    (site / "web/src/inline").mkdir()
    (site / "web/src/inline/early.ts").write_text(code + "\n", encoding="utf-8")
    (site / "web/page.html").write_text(marker, encoding="utf-8")
    got = build(site)
    assert got.returncode != 0 and said in got.stderr, got.stderr


def test_import_in_a_function_works(site: Path) -> None:
    """Vite adds modules of its own for it, which are no files."""
    (site / "web/src/page.ts").write_text(
        "void import('./part/sum.ts').then(m => { console.log(m.sum(2, 2)); });\n", encoding="utf-8"
    )
    got = build(site)
    assert got.returncode == 0, got.stderr
    assert set(served(site)) == {"page.js", "old.js"}
    page = str(site / "web/dist/page.js")
    assert subprocess.run(["node", page], capture_output=True, text=True).stdout == "4\n"


def test_the_shell_does_not_pick_a_development_build(site: Path) -> None:
    (site / "web/src/page.ts").write_text(
        "console.log(process.env.NODE_ENV, import.meta.env.PROD);\n", encoding="utf-8"
    )
    assert build(site, NODE_ENV="development").returncode == 0
    page = str(site / "web/dist/page.js")
    env = {**os.environ, "NODE_ENV": "test"}  # (it is compiled in: the page has no process.env)
    assert subprocess.run(["node", page], env=env, capture_output=True, text=True).stdout == "production true\n"


def add_package(site: Path, name: str, **files: str) -> Path:
    package = site / "node_modules" / name
    package.mkdir(parents=True, exist_ok=True)
    (package / "package.json").write_text(json.dumps({"name": name, "version": "1.2.3"}), encoding="utf-8")
    (package / "LICENSE").write_text(f"The license of {name}.\n", encoding="utf-8")
    for file, text in files.items():
        (package / f"{file}.js").write_text(text, encoding="utf-8")
    return package


def test_a_package_does_not_date_the_script(site: Path) -> None:
    """Its files are as new as the last `npm ci`: a new image would give unchanged scripts another ETag."""
    package = add_package(site, "tiny", index="module.exports = 5;\n")
    (site / "web/src/page.ts").write_text("import five from 'tiny';\nconsole.log(five);\n", encoding="utf-8")
    for p in sources(site):
        os.utime(p, (LONG_AGO, LONG_AGO))
    os.utime(package / "index.js")
    shutil.rmtree(site / "web/dist")
    assert build(site).returncode == 0
    time, script = served(site)["page.js"]
    assert b"module.exports = 5" in script and time == LONG_AGO * 10**9


def test_a_stylesheet_is_as_new_as_what_it_imports(site: Path) -> None:
    """Vite puts it in without a word: an image built after a change to it alone kept the old ETag."""
    (site / "web/src/part/look.css").write_text('@import "./more.css";\n', encoding="utf-8")
    more = site / "web/src/part/more.css"
    more.write_text("b { color: blue }\n", encoding="utf-8")
    for p in sources(site):
        os.utime(p, (LONG_AGO, LONG_AGO))
    os.utime(more, (LONG_AGO + 60, LONG_AGO + 60))
    shutil.rmtree(site / "web/dist")
    assert build(site).returncode == 0
    time, sheet = served(site)["page.css"]
    assert b"color: blue" in sheet and time == (LONG_AGO + 60) * 10**9


def test_a_stylesheet_uses_the_files_of_web(site: Path) -> None:
    """The one that is served, big or small, for two entries, and found beside the stylesheet: a proxy can add a path."""
    files = {"icons.woff2": b"\x00\xff" * 4000, "small.svg": b'<svg xmlns="http://www.w3.org/2000/svg"/>'}
    for name, data in files.items():
        (site / "web" / name).write_bytes(data)
    (site / "web/src/part/look.css").write_text(
        '@import "./more.css";\np { background: url("../../small.svg") }\n', encoding="utf-8"
    )
    (site / "web/src/part/more.css").write_text(
        '@font-face { font-family: I; src: url("../../icons.woff2") }\n', encoding="utf-8"
    )
    (site / "web/src/other.ts").write_text("import './part/look.css';\n", encoding="utf-8")
    got = build(site)
    assert got.returncode == 0 and not got.stderr, got.stderr
    after = served(site)
    assert set(after) == {"page.js", "page.css", "other.js", "other.css", "old.js", *files}
    for sheet in ("page.css", "other.css"):
        assert set(re.findall(rb'url\("?([^")]*)', after[sheet][1])) == {b"./icons.woff2", b"./small.svg"}
    for name, data in files.items():
        assert after[name][1] == data


def test_the_licenses_of_the_packages_are_served(site: Path) -> None:
    """Of those whose code is in it alone: also of one another package brings along, and of one in a stylesheet."""
    add_package(site, "tiny", index="module.exports = require('@some/deep') + 1;\n")
    deep = add_package(site, "tiny/node_modules/@some/deep", index="module.exports = 5;\n")
    (deep / "package.json").write_text('{"name": "@some/deep", "version": "0.1.0"}', encoding="utf-8")
    add_package(site, "unused", index="module.exports = 5;\n")
    (site / "web/src/page.ts").write_text("import six from 'tiny';\nconsole.log(six);\n", encoding="utf-8")
    assert build(site).returncode == 0
    said = served(site)["packages-NOTICE.txt"][1].decode()
    assert re.findall(r"^(\S+ \d\S+)$", said, re.M) == ["tiny 1.2.3", "@some/deep 0.1.0"]
    assert "The license of tiny." in said and "unused" not in said
    (site / "node_modules/tiny/LICENSE").unlink()
    got = build(site)
    assert got.returncode != 0 and "tiny" in got.stderr and "no license" in got.stderr


def with_ui_base(site: Path) -> None:
    """`shared` once on a page: a stand-in for React (web/src/ui-base.ts)."""
    add_package(site, "shared", index="module.exports = { n: 7 };\n", part="module.exports = { n: 8 };\n")
    add_package(site, "uses-it", index="module.exports = require('shared').n;\n")
    # (the real one's stylesheet is Tailwind's, which this one needn't have)
    for name in ("tailwindcss", "@tailwindcss"):
        link_folder(site / "node_modules" / name, ROOT / "node_modules" / name)
    (site / "web/src/ui-base.ts").write_text(
        "import * as shared from 'shared';\nObject.assign(window, { __wpUiBase: { shared } });\n", encoding="utf-8"
    )


def test_a_page_has_a_shared_package_once(site: Path) -> None:
    with_ui_base(site)
    (site / "web/src/page.ts").write_text(
        "import { n } from 'shared';\nfunction sayIt(what: number) {\n  console.log(what);\n}\nsayIt(n);\nsayIt(n);\n",
        encoding="utf-8",
    )
    (site / "web/src/other.ts").write_text("import { n } from 'shared';\nconsole.log(n + 1);\n", encoding="utf-8")
    got = build(site)
    assert got.returncode == 0 and not got.stderr, got.stderr
    after = served(site)
    # minified, which no other script is: a stack in an error report names our functions
    assert [name for name, (_, bytes_) in after.items() if b"n:7" in bytes_] == ["ui-base.js"]
    assert b"n: 7" not in b"".join(bytes_ for _, bytes_ in after.values())
    assert b"function sayIt(what) {\n" in after["page.js"][1]
    js = "globalThis.window = globalThis;" + "".join(
        f"require({json.dumps(str(site / 'web/dist' / name))});" for name in ("ui-base.js", "page.js", "other.js")
    )
    assert subprocess.run(["node", "-e", js], capture_output=True, text=True).stdout == "7\n7\n8\n"


@pytest.mark.parametrize(
    ("code", "said"),
    [
        ("import { n } from 'shared/part.js';\nconsole.log(n);\n", "shared/part.js is not in web/src/ui-base.ts"),
        # (what it leaves behind is a require(), and a browser has none)
        ("import n from 'uses-it';\nconsole.log(n);\n", "import that package in web/src/ui-base.ts"),
        ("void import('shared').then(console.log);\n", "page.ts takes shared with import()"),
        ("import '../../node_modules/shared/part.js';\n", "page.ts brings a second copy of shared"),
        ("void import('../../node_modules/shared/index.js');\n", "page.ts brings a second copy of shared"),
        # (a Mac's and Windows' disks have it, any other says there is none)
        ("import { n } from 'Shared';\nconsole.log(n);\n", "Shared"),
    ],
)
def test_a_second_copy_of_a_shared_package_stops_the_build(site: Path, code: str, said: str) -> None:
    with_ui_base(site)
    (site / "web/src/page.ts").write_text(code, encoding="utf-8")
    got = build(site)
    assert got.returncode != 0 and said in got.stderr, got.stderr


def test_a_package_that_came_into_ui_base_with_another_is_there_once_too(site: Path) -> None:
    with_ui_base(site)
    add_package(site, "within", index="module.exports = 9;\n")
    (site / "node_modules/shared/index.js").write_text("module.exports = { n: require('within') };\n", encoding="utf-8")
    page = site / "web/src/page.ts"
    page.write_text("import { n } from 'shared';\nconsole.log(n);\n", encoding="utf-8")
    assert build(site).returncode == 0
    page.write_text("import nine from 'within';\nconsole.log(nine);\n", encoding="utf-8")
    got = build(site)
    assert got.returncode != 0 and "page.ts brings a second copy of within" in got.stderr, got.stderr
    # nor may two others have one each, with ui-base.ts knowing nothing of it
    add_package(site, "alone", index="module.exports = 4;\n")
    page.write_text("import four from 'alone';\nconsole.log(four);\n", encoding="utf-8")
    assert build(site).returncode == 0
    (site / "web/src/other.ts").write_text("import four from 'alone';\nconsole.log(four + 1);\n", encoding="utf-8")
    got = build(site)
    assert got.returncode != 0 and "a second copy of alone" in got.stderr, got.stderr


def test_a_font_that_would_not_be_served_stops_the_build(site: Path) -> None:
    package = add_package(site, "tiny")
    (package / "look.css").write_text("@font-face { font-family: T; src: url(./t.woff2) }\n", encoding="utf-8")
    (package / "t.woff2").write_bytes(b"\x00\xff" * 4000)
    (site / "web/src/page.ts").write_text("import 'tiny/look.css';\n", encoding="utf-8")
    got = build(site)
    assert got.returncode != 0 and "t.woff2" in got.stderr and "put a copy of it in web/" in got.stderr
    shutil.copy(package / "t.woff2", site / "web")
    assert build(site).returncode == 0


def test_a_checkout_behind_a_link_makes_the_same_script(site: Path, tmp_path_factory: pytest.TempPathFactory) -> None:
    """Its comments name the source files: they named folders above the checkout."""
    before = served(site)
    link = tmp_path_factory.mktemp("elsewhere") / "link"
    link_folder(link, site)
    js = "require(process.argv[1]).buildWeb(process.argv[2]).catch(e => { console.error(e); process.exitCode = 1; })"
    got = subprocess.run(["node", "-e", js, str(ROOT / "build-web.ts"), str(link)], capture_output=True, text=True)
    assert got.returncode == 0, got.stderr
    assert b"// web/src/page.ts" in before["page.js"][1] and served(site) == before


def test_the_same_bytes_keep_their_time(site: Path) -> None:
    """The server's ETag is made of it, so a new one makes every viewer download the file again."""
    before = served(site)
    stamp = site / "web/dist/.built"
    written = stamp.stat().st_mtime_ns
    for p in sources(site):  # what `npm install`, a checkout or an editor's save without a change does
        os.utime(p)
    assert build(site).returncode == 0
    assert served(site) == before
    assert stamp.stat().st_mtime_ns == written  # never called old meanwhile, which stops a pytest beside it


def test_other_bytes_get_another_time(site: Path) -> None:
    """As long as before, and from a file with an old date (rsync -a): size and time must still not both agree."""
    for p in sources(site):
        os.utime(p, (LONG_AGO, LONG_AGO))
    shutil.rmtree(site / "web/dist")
    assert build(site).returncode == 0
    before = served(site)
    for name, old, new in (("web/old.js", "= 1", "= 2"), ("web/src/page.ts", "sum(1, 2)", "sum(1, 3)")):
        p = site / name
        p.write_text(p.read_text(encoding="utf-8").replace(old, new), encoding="utf-8")
        os.utime(p, (LONG_AGO, LONG_AGO))
    assert build(site).returncode == 0
    after = served(site)
    for name in ("old.js", "page.js"):
        assert after[name][1] != before[name][1] and len(after[name][1]) == len(before[name][1])
        assert after[name][0] > before[name][0], name


def test_other_bytes_get_another_last_modified(site: Path) -> None:
    """It has whole seconds, rounded up: a client that sends nothing else back was told nothing had changed."""
    old, new = site / "web/old.js", (LONG_AGO * 1000 + 700) * 10**6
    os.utime(site / "web/dist/old.js", ns=(new - 5 * 10**8, new - 5 * 10**8))
    old.write_text("var OLD = 2;\n", encoding="utf-8")
    os.utime(old, ns=(new, new))
    assert build(site).returncode == 0
    time, script = served(site)["old.js"]
    assert b"= 2" in script and time > (LONG_AGO + 1) * 10**9


def test_an_old_build_is_noticed_whatever_the_files_dates_say(site: Path) -> None:
    assert assets.web_trouble(str(site)) == ""

    def old(name: str) -> None:
        why = assets.web_trouble(str(site))
        assert name in why and RUN in why and "\n" not in why and assets.built(str(site))
        assert build(site).returncode == 0
        assert assets.web_trouble(str(site)) == ""

    for name in ("web/old.js", "web/src/part/sum.ts", "package-lock.json"):
        p = site / name
        p.write_text(p.read_text(encoding="utf-8") + "\n", encoding="utf-8")
        os.utime(p, (LONG_AGO, LONG_AGO))
        old(name)
    (site / "web/old.js").rename(site / "web/new.js")
    old("web/new.js")
    (site / "web/new.js").unlink()
    old("web/new.js")
    (site / "web/src/part/lone.ts").write_text("export {};\n", encoding="utf-8")
    old("web/src/part/lone.ts")
    (site / "web/src/part/lone.ts").unlink()
    old("web/src/part/lone.ts")


def test_no_alarm_while_the_contents_are_the_same(site: Path) -> None:
    for when in (LONG_AGO, 4_000_000_000):
        for p in sources(site):
            os.utime(p, (when, when))
        assert assets.web_trouble(str(site)) == ""


def test_a_build_that_stopped_halfway_does_not_count(site: Path) -> None:
    (site / "web/src/page.ts").write_text(PAGE.replace("2", "3"), encoding="utf-8")
    (site / "web/dist/old.js").unlink()
    (site / "web/dist/old.js").mkdir()  # (it can't be written)
    assert build(site).returncode != 0
    (site / "web/src/page.ts").write_text(PAGE, encoding="utf-8")  # as when dist/ was last whole
    assert RUN in assets.web_trouble(str(site)) and assets.built(str(site))
    # the first one: there are no pages to go on with
    shutil.rmtree(site / "web/dist")
    (site / "web/dist/old.js").mkdir(parents=True)
    assert build(site).returncode != 0 and (site / "web/dist/page.js").exists()
    assert assets.built(str(site)) is None


def test_no_build_says_what_to_run_and_the_image_needs_none(site: Path) -> None:
    # never built; built before the stamp said what from; a stamp that says something else
    for stamp in (None, "page.js\n", "{}", "[]", '{"inputs": null, "compiled": []}'):
        shutil.rmtree(site / "web/dist")
        if stamp:
            (site / "web/dist").mkdir()
            (site / "web/dist/.built").write_text(stamp, encoding="utf-8")
        why = assets.web_trouble(str(site))
        assert RUN in why and "\n" not in why and assets.built(str(site)) is None
        assert build(site).returncode == 0
    shutil.rmtree(site / "web/src")  # the image: web/dist/ alone
    (site / "web/old.js").unlink()
    assert assets.web_trouble(str(site)) == ""


@pytest.mark.parametrize("name", ["helper.js", "lost.css", "lost.mts", "part/up.cts", "part/up.js", "part/pic.svg"])
def test_a_file_the_build_would_leave_out_stops_it(site: Path, name: str) -> None:
    (site / "web/src" / name).write_text("", encoding="utf-8")
    got = build(site)
    assert got.returncode != 0 and "web/src/" + name in got.stderr


@pytest.mark.parametrize("script", ["build", "watch"])
def test_an_older_node_is_told_which_one_it_takes(script: str) -> None:
    """By package.json, before the .ts that builds: Node says only that it doesn't know the extension."""
    npm = shutil.which("npm")
    assert npm
    env = {**os.environ, "NODE_OPTIONS": "--no-experimental-strip-types"}  # what Node before 22.18 is without
    got = subprocess.run([npm, "run", "-s", script], cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)
    assert got.returncode != 0
    assert "22.18" in got.stderr and len(got.stderr.strip().split("\n")) == 1, got.stderr


def test_pytest_says_to_build_in_one_line(site: Path) -> None:
    """No web/dist/, or an old one: ten tests failed without a hint, or passed on the old pages."""
    shutil.copytree(ROOT / "watchparty", site / "watchparty", ignore=shutil.ignore_patterns("__pycache__"))
    (site / "tests/server").mkdir(parents=True)
    shutil.copy(ROOT / "tests/server/conftest.py", site / "tests/server")
    shutil.copy(ROOT / "pyproject.toml", site)
    (site / "tests/server/test_x.py").write_text("def test_x() -> None: ...\n", encoding="utf-8")

    def run(*args: str) -> subprocess.CompletedProcess[str]:
        cmd = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *args]
        return subprocess.run(cmd, cwd=site, capture_output=True, text=True)

    assert run().returncode == 0
    (site / "web/old.js").write_text("var OLD = 2;\n", encoding="utf-8")
    for args in ((), ("tests/server/test_x.py",), (".",)):
        got = run(*args)
        said = (got.stdout + got.stderr).strip()
        assert got.returncode != 0 and "passed" not in said and RUN in said
        assert "\n" not in said or args == (".",)  # (pytest finds conftest.py late then, and says more around it)
    shutil.rmtree(site / "web/dist")
    assert RUN in (got := run()).stdout + got.stderr and got.returncode != 0
