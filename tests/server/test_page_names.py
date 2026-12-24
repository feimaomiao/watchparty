"""The names the browser tests hold the pages by are still in the pages' sources.

The end-to-end scripts and the harnesses find things by id, by `wp-` class, by `data-*` attribute and through the
`window.__wp*` hooks: a contract, described in docs/development.md (The names tests hold on to). One that is renamed
or dropped in the pages alone shows up here in a second, by name, and not as a wait that ran out in a script minutes
later. Print them, with who uses each:

    .venv/bin/python tests/server/test_page_names.py

The sources are every file of ours under web/ and watchparty/pages/, however they are built and wherever in there
they are. That a name is still written somewhere is all this knows (for a hook's member, that the hook is still given
it): that it is still on the right thing is what the scripts themselves check.
"""

from __future__ import annotations

import functools
import re
import subprocess
from collections.abc import Iterable
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VENDORED = re.compile(r"^(hls\.min|subtitles-octopus|libpgs|rnnoise)")
TEXT = (".js", ".mjs", ".cjs", ".ts", ".tsx", ".html", ".css")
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
# after one of these, `.name` is a member the test uses, under the name it gave the hook in that file
HOOKS = r"__wp(?:Call|CallApp|Host|LocalCopy|LocalCopyApp|Notice|Overlay|OverlayApp|PlayHealth|Room|RoomApp)\b"
# What the tests themselves make up: accounts, passwords, clients, a container, what a harness puts on its own page.
# Whole names, and never one the pages have: that would hide the day they drop it (a test below).
OWN = {
    *("wp-alice", "wp-bob", "wp-nobody", "wp-shared-pw", "wp-e2e-test", "wp-sptest"),
    *("wp-e2e", "wp-e2e-admin-login", "wp-e2e-approver", "wp-e2e-approver-bob", "wp-room-chat", "wp-sim"),
    *("wp_admin", "wp_box_peer", "wp_pop_peer", "__wpSettingsPart", "__wpSocket"),
    *("#box", "#c", "#l", "#movie", "#other", "#stage", "#v", "#vol", "#settings"),  # (the last is an address's)
    "__wpHost.closeSettings",  # the harnesses' stand-in for the room page alone has it
    *("data-wp=setadmin", "data-wp=sethelp", "data-wp=setsignout"),  # looked for because they must not be there
}
# these hold what people made (a name, a color), so a test's value for one is its own
PEOPLES = {"data-user", "data-name", "data-hex", "data-d"}
# put together by the page: what is in the source instead
COMPOSED = {
    "wp-info-card": "wp-info-",
    "wp-info-lobby": "wp-info-",
    "wp-set-chat": "wp-set-",
    "data-k=tile-0": "tile-",
    "data-k=tile-1": "tile-",
}


class Pages:
    """The pages' sources: file by file, and as one text."""

    def __init__(self, files: Iterable[str]) -> None:
        self.files = list(files)
        self.text = "\n".join(self.files)


def short_names(text: str) -> list[tuple[str, str]]:
    """What a test calls a hook where it holds one (`const h = window.__wpHost`): (`h`, the hook)."""
    held = re.findall(rf"(?<![\w.$])(\w+) = (?:window\.)?({HOOKS}(?:\._debug)?)(?=[;,)\n])", text)

    def only_that(name: str) -> bool:  # (a letter that is something else further down says nothing)
        among = rf"(?:[\w$, ]+, )?{name}(?:, [\w$, ]+)?"
        bound = rf"(?<![\w.$]){name} = |(?<![\w.$]){name} =>|\({among}\) (?:=>|{{)|const \[{among}\]"
        return len(re.findall(bound, text)) == len([h for h in held if h[0] == name])

    return [(name, hook) for name, hook in set(held) if only_that(name)]


def kebab(name: str) -> str:
    return re.sub(r"[A-Z]", lambda m: "-" + m[0].lower(), name)


def used_in(text: str) -> set[str]:
    """The names in one test's text.

    `wp-dock`, `data-k`, `__wpCall`; `#adminForm` for an id without wp-, `data-wp=callbtn` for an attribute's value
    and `__wpCall.join` for a hook's member.
    """
    names = {m[0] for rx in NAMES for m in rx.finditer(text)}
    names |= {"#" + i for rx in IDS for i in rx.findall(text) if not i.startswith("wp-")}
    names |= {f"{attr}={value}" for attr, value in VALUES.findall(text) if attr not in PEOPLES}
    names |= {"data-" + kebab(name) for name in DATASET.findall(text)}
    hooks = [(re.escape(h), h) for h in set(re.findall(HOOKS + r"(?:\._debug)?", text))]
    hooks += [(rf"(?<![\w.$]){name}", hook) for name, hook in short_names(text)]
    names |= {f"{hook}.{member}" for rx, hook in hooks for member in re.findall(rx + r"\.([A-Za-z]\w*)", text)}
    return {n for n in names if not n.endswith(("-", "_"))}


def own_keys(text: str, start: int) -> str:
    """The object whose `{` is at `start`, with what is inside its values' braces left out."""
    out, depth, at = "", 0, start
    for m in re.compile(r"[{}]").finditer(text, start):
        if depth == 1:
            out += text[at : m.end()]
        depth += 1 if m[0] == "{" else -1
        at = m.start() if depth == 1 else m.end()
        if not depth:
            break
    return out


TYPED = r"(?:: [^=;\n]+)?"  # `const api: Call = `
IMPORTED = re.compile(r"import \{([^}]+)\} from")


def called(hook: str, source: str) -> list[str]:
    """What a source itself calls a hook: `R` in `const R = window.__wpRoomApp`."""
    held: list[str] = re.findall(rf"(?<![\w.$])(\w+){TYPED} = (?:[^;\n]* : )?\(?window\.{hook}\b(?! &&|\.)", source)
    return held + re.findall(rf"\b{hook} = (\w+);", source)


@functools.cache
def exported(hook: str, files: tuple[str, ...]) -> frozenset[str]:
    """What the files that import a hook from a module call it: `export const LC = (window.__wpLocalCopyApp = {})`."""
    return frozenset(n for f in files if hook in f for n in called(hook, f) if re.search(rf"\bexport const {n}\b", f))


@functools.cache
def set_up(hook: str, source: str, shared: frozenset[str]) -> tuple[str, str]:
    """What a source calls a hook, as a pattern, and the keys of the objects it is made of."""
    imported = {n for names in IMPORTED.findall(source) for n in re.findall(r"\w+", names)}
    names = "|".join([hook, *called(hook, source), *sorted(shared & imported)])
    names = "|".join([names, *re.findall(rf"(?<![\w.$])(?:{names})\[\w+\] = (\w+)\[", source)])  # (R[k] = parts[k])
    given_to = rf"(?<![\w.$])Object\.assign\((?:window\.)?(?:{names}), "
    names = "|".join([names, *re.findall(rf"(?<![\w.$])(?:{names}){TYPED} = Object\.assign\((\w+)[,)]", source)])
    parts = "|".join([names, *re.findall(rf"{given_to}(\w+)\)", source)])  # (`Object.assign(R, parts)`)
    is_set = rf"(?<![\w.$])(?:window\.)?(?:{parts}){TYPED} = (?:Object\.assign)?\(?"
    objects = re.finditer(rf"(?:{is_set}|{given_to})(?={{)", source)
    debug = re.finditer(r"(?<![\w.$])_debug: (?={)", source)
    return names, "\n".join(own_keys(source, m.end()) for ms in (objects, debug) for m in ms)


def given(hook: str, member: str, source: str, shared: frozenset[str]) -> bool:
    """Whether a source gives the hook that member: in the object it is set to, or by itself (`R.join = `)."""
    if member not in source or not (hook in source or any(n in source for n in shared)):
        return False
    names, keys = set_up(hook, source, shared)
    key = rf"(?<![\w.$'\"]){member}(?=:|,\n|, | ?\}}|\([^()]*\)(?:: [^{{]+)? {{)"
    return bool(re.search(key, keys) or re.search(rf"(?<![\w$])(?:{names})\.{member} = ", source))


def in_source(name: str, pages: Pages) -> bool:
    def has(rx: str) -> bool:
        return re.search(rx, pages.text) is not None

    if name in COMPOSED:
        return has(re.escape(COMPOSED[name]) + r"(?:['\"]\s*\+|\$\{)")
    if name.startswith("#"):
        return name[1:] in pages.text and has(rf"\bid(?:=|', |\", )\\?['\"]{name[1:]}['\"\\]")
    if "=" in name:
        attr, value = name.split("=")
        return in_source(attr, pages) and has(rf"['\"`=]{re.escape(value)}['\"`\\ >]")
    if "." in name:
        hook, *_, member = name.split(".")
        shared = exported(hook, tuple(pages.files))
        return any(given(hook, member, f, shared) for f in pages.files)
    camel = re.sub(r"-(\w)", lambda m: m[1].upper(), name.removeprefix("data-"))
    return (name in pages.text and has(rf"(?<![\w-]){re.escape(name)}(?![\w-])")) or (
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


def pages_source() -> Pages:
    got = subprocess.run(
        ["git", "-C", str(ROOT), "ls-files", "-co", "--exclude-standard", "web", "watchparty/pages"],
        capture_output=True,
        text=True,
        check=True,
    )
    files = [ROOT / f for f in got.stdout.splitlines()]
    return Pages(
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
    assert len(names) > 500, "far fewer names than there were: does this still find them?"


def test_no_name_is_excused_for_nothing() -> None:
    names, pages = names_by_test(), pages_source()
    both = sorted(n for n in OWN if in_source(n, pages))
    assert not both, f"in OWN, but the pages have it, and nobody would see them drop it: {both}"
    unused = sorted(n for n in (*OWN, *COMPOSED) if n not in names)
    assert not unused, f"in OWN or COMPOSED, and no test uses it any more: {unused}"


def test_what_counts() -> None:
    js = """
      const h = window.__wpHost, d = window.__wpRoom._debug, s = window.__wpCall;
      h.setPref('wp_lc_ahead', '1'); d.tl(); window.__wpCall.join(); all.map(s => s.innerText);
      p.click('#wp-pp'); q('.wp-tile--self [data-wp="x"]'); document.getElementById('adminForm'); ok('#qc');
      color('#c0453f'); login('wp-alice'); mkdtemp('wp-pieces-'); q('[data-user="Bob"]'); b.dataset.lcTotal;
    """
    assert used_in(js) == {
        *("__wpHost", "__wpHost.setPref", "__wpRoom", "__wpRoom._debug.tl", "__wpCall", "__wpCall.join"),
        *("wp_lc_ahead", "wp-pp", "wp-tile--self", "data-wp", "data-wp=x", "#adminForm", "#qc", "wp-alice"),
        *("data-user", "data-lc-total"),
    }


def test_what_the_pages_have() -> None:
    js = """
      window.__wpCall = { join: join, on(ev) { x = { leave: 1 } } }; '<b id="wp-pp" data-k="go">' + 'wp-set-' + part;
      var R = (window.__wpRoomApp = {}); R.TL = null; el.dataset.lcTotal = 1; el.setAttribute('id', 'qc'); c = 'v';
    """
    tsx = """
      const api: CallHook = { setMic, leave }; window.__wpHost = api; interface CallHook { setCam(): void }
      <button id="adminForm" data-lc={what} data-wp="callbtn" />
    """
    state = "export const LC = (window.__wpLocalCopyApp = {}); const noParts = { dropAhead: missing };"
    part = """
      import { LC, words } from './state.ts'; LC.emit = emit;
      const R: RoomApp = Object.assign({ P: null }, noParts); window.__wpRoomApp = R; Object.assign(R, { setSub });
    """
    pages = Pages([js, tsx, state, part, "LC.linkNow = notImported;"])
    there = ("wp-pp", "__wpCall.join", "__wpCall.on", "__wpRoomApp.TL", "wp-set-chat", "data-k", "data-k=go", "#qc")
    there += ("data-lc-total", "__wpHost.leave", "#adminForm", "data-lc", "data-wp=callbtn")
    there += ("__wpLocalCopyApp.emit", "__wpRoomApp.P", "__wpRoomApp.setSub")
    assert [n for n in there if not in_source(n, pages)] == []
    gone = (
        "wp-p",
        "wp-pp-x",
        "__wpCall.leave",
        "__wpCall.setMic",
        "__wpCall.setCam",
        "__wpHost.setCam",
        "__wpRoomApp.join",
        "#v",
    )
    gone += ("wp-info-card", "data-k=join", "data-wp=go-on", "data-lc-x", "data-mode")
    gone += ("__wpLocalCopyApp.linkNow", "__wpRoomApp.dropAhead")
    assert [n for n in gone if in_source(n, pages)] == []


if __name__ == "__main__":
    for name, by in names_by_test().items():
        print(f"{name:32} {', '.join(by)}")
