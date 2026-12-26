from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VENDORED = re.compile(r"^(hls\.min|subtitles-octopus|libpgs|rnnoise)")
TEXT = (".js", ".mjs", ".cjs", ".ts", ".tsx", ".html")
NAMES = (
    re.compile(r"(?<![\w-])wp-[a-z0-9][\w-]*"),
    re.compile(r"(?<![\w-])data-[a-z][\w-]*"),
    re.compile(r"\bwp_[a-z][a-z_]*"),
    re.compile(r"\b__(?:wp|WP)\w+"),
)
IDS = (
    re.compile(r"""getElementById\(['"]([\w-]+)['"]\)"""),
    re.compile(r"""['"`\s]#((?![0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\b)[a-z][\w-]*)"""),
)
VALUES = re.compile(r"""\[(data-[\w-]+)=\\?["']?([\w-]+)\\?["']?\]""")
DATASET = re.compile(r"\.dataset\.([a-z]\w*)")
OWN = {
    *("wp-alice", "wp-bob", "wp-nobody", "wp-shared-pw", "wp-e2e-test", "wp-sptest"),
    *("wp-e2e", "wp-e2e-admin-login", "wp-e2e-approver-bob", "wp-sim"),
    *("wp_admin", "__wpSettingsPart", "__wpSocket"),
    *("#box", "#c", "#l", "#movie", "#other", "#stage", "#v", "#vol", "#settings"),
    *("data-wp=setadmin", "data-wp=sethelp", "data-wp=setsignout"),
    *("data-base-ui-portal", "data-open"),  # (Base UI's own, around each popup and on it)
}
PEOPLES = {"data-user", "data-name", "data-hex", "data-d"}
COMPOSED = {
    "wp-info-card": "wp-info-",
    "wp-info-lobby": "wp-info-",
    "wp-set-chat": "wp-set-",
    "wp_box_peer": "wp_box_",
    "wp_pop_peer": "wp_pop_",
    "data-k=tile-0": "tile-",
    "data-k=tile-1": "tile-",
}
ADMIN_PAGES = {f"#{part}-{page}": page for part in ("nav", "page") for page in ("calls", "chat", "general", "rooms")}
ADMIN_PAGES |= {"#nav-dashboard": "dashboard", "#page-dashboard": "dashboard"}
FIELD_ERRORS = {"#historySizeErr": "historySize"}
SETTINGS_PARTS = {f"wp-set-{part}": part for part in ("shows", "room", "appearance", "downloads")}

SET_BY_TESTS = {"__wpCallDebug"}


def kebab(name: str) -> str:
    return re.sub(r"[A-Z]", lambda m: "-" + m[0].lower(), name)


def used_in(text: str) -> set[str]:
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
        f.read_text(encoding="utf-8") for f in files if f.suffix in TEXT and not VENDORED.match(f.name) and f.exists()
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
