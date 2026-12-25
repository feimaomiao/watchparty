"""The names the browser tests hold the pages by are still in the pages' sources.

The end-to-end scripts and the harnesses find things by id, by `wp-` class, by `data-*` attribute and through the
`window.__wp*` hooks: a contract, described in docs/development.md (The names tests hold on to). One that is renamed
or dropped in the pages alone shows up here in a second, by name, and not as a wait that ran out in a script minutes
later. Print them, with who uses each:

    .venv/bin/python tests/server/test_page_names.py

The sources are every file of ours under web/ and watchparty/pages/, however they are built and wherever in there
they are, but the stylesheets: a rule there finds nothing by itself. That a name is still written somewhere is all this
knows: that it is on the right thing, and that a hook still has its members, is what the scripts themselves check.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VENDORED = re.compile(r"^(hls\.min|subtitles-octopus|libpgs|rnnoise)")
TEXT = (".js", ".mjs", ".cjs", ".ts", ".tsx", ".html")
NAMES = (
    re.compile(r"(?<![\w-])wp-[a-z0-9][\w-]*"),  # ids and classes alike
    re.compile(r"(?<![\w-])data-[a-z][\w-]*"),
    re.compile(r"\bwp_[a-z][a-z_]*"),  # what the pages keep in localStorage
    re.compile(r"\b__(?:wp|WP)\w+"),
)
IDS = (  # without wp-: `#adminForm`
    re.compile(r"""getElementById\(['"]([\w-]+)['"]\)"""),
    re.compile(r"""['"`\s]#((?![0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\b)[a-z][\w-]*)"""),  # (a color is no id)
)
VALUES = re.compile(r"""\[(data-[\w-]+)=\\?["']?([\w-]+)\\?["']?\]""")  # `[data-wp="callbtn"]`
DATASET = re.compile(r"\.dataset\.([a-z]\w*)")
# What the tests themselves make up: accounts, passwords, clients, a container, what a harness puts on its own page.
# Whole names, and never one the pages have: that would hide the day they drop it (a test below).
OWN = {
    *("wp-alice", "wp-bob", "wp-nobody", "wp-shared-pw", "wp-e2e-test", "wp-sptest"),
    *("wp-e2e", "wp-e2e-admin-login", "wp-e2e-approver", "wp-e2e-approver-bob", "wp-sim"),
    *("wp_admin", "__wpSettingsPart", "__wpSocket"),
    *("#box", "#c", "#l", "#movie", "#other", "#stage", "#v", "#vol", "#settings"),  # (the last is an address's)
    *("data-wp=setadmin", "data-wp=sethelp", "data-wp=setsignout"),  # looked for because they must not be there
    *("data-base-ui-portal", "data-open"),  # (Base UI's own, around each popup and on it)
}
# these hold what people made (a name, a color), so a test's value for one is its own
PEOPLES = {"data-user", "data-name", "data-hex", "data-d"}
# put together by the page: what may be in the source instead of the whole name
COMPOSED = {
    "wp-info-card": "wp-info-",
    "wp-info-lobby": "wp-info-",
    "wp-set-chat": "wp-set-",
    "wp_box_peer": "wp_box_",
    "wp_pop_peer": "wp_pop_",
    "data-k=tile-0": "tile-",
    "data-k=tile-1": "tile-",
}
# ...and /admin's: made in one component (web/src/admin/), with the name of each where it is used. Both must be there.
ADMIN_PAGES = {f"#{part}-{page}": page for part in ("nav", "page") for page in ("calls", "chat", "general", "rooms")}
ADMIN_PAGES |= {"#nav-dashboard": "dashboard", "#page-dashboard": "dashboard"}
FIELD_ERRORS = {"#historySizeErr": "historySize"}
# ...and the parts of Settings that web/src/home/side.tsx makes
SETTINGS_PARTS = {f"wp-set-{part}": part for part in ("shows", "room", "appearance", "downloads")}

# a hook the pages read and the tests set: the others have to be assigned to somewhere, a type alone is no hook
SET_BY_TESTS = {"__wpCallDebug"}


def kebab(name: str) -> str:
    return re.sub(r"[A-Z]", lambda m: "-" + m[0].lower(), name)


def used_in(text: str) -> set[str]:
    """The names in one test's text.

    `wp-dock`, `data-k`, `__wpCall`; `#adminForm` for an id without wp-, and `data-wp=callbtn` for an attribute's value.
    """
    names = {m[0] for rx in NAMES for m in rx.finditer(text)}
    names |= {"#" + i for rx in IDS for i in rx.findall(text) if not i.startswith("wp-")}
    names |= {f"{attr}={value}" for attr, value in VALUES.findall(text) if attr not in PEOPLES}
    names |= {"data-" + kebab(name) for name in DATASET.findall(text)}
    return {n for n in names if not n.endswith(("-", "_"))}


def in_source(name: str, pages: str) -> bool:
    def has(rx: str) -> bool:
        return re.search(rx, pages) is not None

    if name in COMPOSED and has(re.escape(COMPOSED[name]) + r"(?:['\"]\s*\+|\$\{)"):
        return True
    if name in ADMIN_PAGES:
        return has(rf"\bid={{`{name[1:].split('-')[0]}-\$") and has(rf'page="{ADMIN_PAGES[name]}"')
    if name in FIELD_ERRORS:
        return has(r"\bid={`\$\{id}Err`") and in_source("#" + FIELD_ERRORS[name], pages)
    if name in SETTINGS_PARTS:
        return has(r"= `wp-set-\$\{id}`") and has(rf"<Part\s+id=\"{SETTINGS_PARTS[name]}\"")
    if name.startswith("__") and name not in SET_BY_TESTS:
        return has(rf"\b{name}\s*=(?![=>])|\bObject\.assign\(window, \{{ {name}:")
    if name.startswith("#"):
        return name[1:] in pages and has(rf"(?:\bid(?:=\{{?|', |\", )|\.id\s*=\s*)\\?['\"]{name[1:]}['\"\\]")
    if "=" in name:
        attr, value = name.split("=")
        if value in SETTINGS_PARTS:
            return in_source(value, pages) and has(rf"\b{attr}=\{{`wp-set-\$")
        return in_source(attr, pages) and has(rf"['\"`=]{re.escape(value)}['\"`\\ >]")
    camel = re.sub(r"-(\w)", lambda m: m[1].upper(), name.removeprefix("data-"))
    return (name in pages and has(rf"(?<![\w-]){re.escape(name)}(?![\w-])")) or (
        name.startswith("data-") and has(rf"\.dataset\.{camel}\b")
    )


def names_by_test() -> dict[str, list[str]]:
    """Each name, and the tests that use it."""
    names: dict[str, list[str]] = {}
    for f in sorted(p for d in ("harness", "e2e_*") for p in (ROOT / "tests").glob(d + "/**/*")):
        if f.suffix in (*TEXT, ".py"):
            for n in used_in(f.read_text(encoding="utf-8")):
                names.setdefault(n, []).append(f"{f.parent.name}/{f.name}")
    return dict(sorted(names.items()))


def pages_source() -> str:
    got = subprocess.run(
        ["git", "-C", str(ROOT), "ls-files", "-co", "--exclude-standard", "web", "watchparty/pages"],
        capture_output=True,
        text=True,
        check=True,
    )
    files = [ROOT / f for f in got.stdout.splitlines()]
    return "\n".join(
        f.read_text(encoding="utf-8")
        for f in files
        if f.suffix in TEXT and not VENDORED.match(f.name) and f.exists()  # (deleted, not committed yet)
    )


def test_the_pages_still_have_the_names_the_browser_tests_use() -> None:
    names, pages = names_by_test(), pages_source()
    gone = {n: by for n, by in names.items() if n not in OWN and not in_source(n, pages)}
    assert not gone, (
        "names the browser tests use that no source of the pages has any more. Keep the name, or change the tests "
        f"with it (never what they check): {gone}"
    )
    assert len(names) > 450, "far fewer names than there were: does this still find them?"


def test_no_name_is_excused_for_nothing() -> None:
    names, pages = names_by_test(), pages_source()
    both = sorted(n for n in OWN if in_source(n, pages))
    assert not both, f"in OWN, but the pages have it, and nobody would see them drop it: {both}"
    unused = sorted(n for n in (*OWN, *COMPOSED, *FIELD_ERRORS, *SETTINGS_PARTS) if n not in names)
    assert not unused, f"in OWN or COMPOSED, and no test uses it any more: {unused}"


def test_what_counts() -> None:
    js = """
      window.__wpHost.setPref('wp_lc_ahead', '1');
      p.click('#wp-pp'); q('.wp-tile--self [data-wp="x"]'); document.getElementById('adminForm'); ok('#qc');
      color('#c0453f'); login('wp-alice'); mkdtemp('wp-pieces-'); q('[data-user="Bob"]'); b.dataset.lcTotal;
    """
    assert used_in(js) == {
        *("__wpHost", "wp_lc_ahead", "wp-pp", "wp-tile--self", "data-wp", "data-wp=x", "#adminForm", "#qc", "wp-alice"),
        *("data-user", "data-lc-total"),
    }


def test_what_the_pages_have() -> None:
    pages = """
      window.__wpCall = call; '<b id="wp-pp" data-k="go">' + 'wp-set-' + part;
      el.dataset.lcTotal = 1; el.setAttribute('id', 'qc'); c = 'v';
      <button id="adminForm" data-lc={what} data-wp="callbtn" />
      row.id = 'made'; <i id={'braced'} className="wp-info-lobby" />
      declare global { interface Window { __wpNotice?: Notice; __wpHost: Host } } const id = 'local';
      window.__wpOverlay =
        api; if (window.__wpRoom === undefined) window.__wpRoom => 1;
      <a id={`nav-${page}`} /> <Link page="chat" /> <p id={`${id}Err`} /> <Text id="historySize" />
      const at = `wp-set-${id}`; <b data-for={`wp-set-${id}`} /> <Part
 id="room" />
    """
    there = ("wp-pp", "__wpCall", "wp-set-chat", "data-k", "data-k=go", "#qc", "data-lc-total", "#adminForm")
    there += ("data-lc", "data-wp=callbtn", "#made", "#braced", "wp-info-lobby", "__wpOverlay")
    there += ("#nav-chat", "#historySizeErr", "wp-set-room", "data-for=wp-set-room")
    assert [n for n in there if not in_source(n, pages)] == []
    gone = ("wp-p", "wp-pp-x", "__wpCallApp", "#v", "wp-info-card", "data-k=join", "data-wp=go-on", "data-lc-x")
    gone += ("__wpNotice", "__wpHost", "__wpRoom", "#local", "wp_pop_peer", "#page-chat", "#nav-calls")
    gone += ("wp-set-shows", "data-for=wp-set-shows")
    assert [n for n in gone if in_source(n, pages)] == []


if __name__ == "__main__":
    for name, by in names_by_test().items():
        print(f"{name:32} {', '.join(by)}")
