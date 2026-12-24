"""The names the browser tests hold the pages by are still in the pages' sources.

The end-to-end scripts and the harnesses find things by id, by `wp-` class, by `data-wp*` attribute and through the
`window.__wp*` hooks: a contract, described in docs/development.md (The names tests hold on to). One that is renamed
or dropped in the pages alone shows up here in a second, by name, and not as a wait that ran out in a script minutes
later. Print them, with who uses each:

    .venv/bin/python tests/server/test_page_names.py

The sources are every file of ours under web/ and watchparty/pages/, however they are built and wherever in there
they are. That a name is still written somewhere is all this knows: that it is still on the right thing is what the
scripts themselves check.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VENDORED = re.compile(r"^(hls\.min|subtitles-octopus|libpgs|rnnoise)")
TEXT = (".js", ".ts", ".tsx", ".html", ".css")
NAMES = (
    re.compile(r"(?<![\w-])(?:data-)?wp-[a-z0-9][\w-]*"),  # ids, classes and data-wp-* alike
    re.compile(r"\bdata-wp\b(?!-)"),
    re.compile(r"\bwp_[a-z][a-z_]*"),  # what the pages keep in localStorage
    re.compile(r"\b__(?:wp|WP)\w+"),
    re.compile(r"""getElementById\(['"]([\w-]+)['"]\)"""),
    re.compile(r"""['"`\s]#((?![0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\b)[a-z][\w-]*)"""),  # (a color is no id)
)
# after one of these, `.name` is a member the test uses, under the name it gave the hook in that file
HOOKS = r"__wp(?:Call|CallApp|Host|LocalCopy|LocalCopyApp|Notice|Overlay|OverlayApp|PlayHealth|Room|RoomApp)\b"
# names of the tests' own: accounts, containers, folders, what a harness puts on its own page
OWN = re.compile(
    r"wp-(alice|bob|nobody|shared-pw|sptest|sim|e2e|pieces|tones|homeprofile|roomcolors|roomgifs|gifsearch|"
    r"room|early|change|switch|dl|dl9|probe|weak|vg|hls)(-.*)?|wp_(admin|box_peer|pop_peer)|"
    r"__wp(AdminFetch|SettingsPart|Socket)|box|c|v|movie|other|stage"
)
# put together by the page: what is in the source instead
COMPOSED = {
    "wp-info-card": "wp-info-",
    "wp-info-lobby": "wp-info-",
    "wp-set-chat": "wp-set-",
}


def short_names(text: str) -> list[tuple[str, str]]:
    """What a test calls a hook where it holds one (`const h = window.__wpHost`): (`h`, the hook)."""
    held = re.findall(rf"(?<![\w.$])(\w+) = (?:window\.)?({HOOKS}(?:\._debug)?)(?=[;,)\s])", text)

    def only_that(name: str) -> bool:  # (a letter that is something else further down says nothing)
        bound = rf"(?<![\w.$]){name} = |(?<![\w.$]){name} =>|\((?:[\w$, ]+, )?{name}(?:, [\w$, ]+)?\) (?:=>|{{)"
        return len(re.findall(bound, text)) == len([h for h in held if h[0] == name])

    return [(name, hook) for name, hook in set(held) if only_that(name)]


def used_in(text: str) -> set[str]:
    """The names in one test's text: `wp-dock`, `data-wp-help`, `__wpCall`, and `__wpCall.join` for a hook's member."""
    names = {m[m.lastindex or 0] for rx in NAMES for m in rx.finditer(text)}
    hooks = [(re.escape(h), h) for h in set(re.findall(HOOKS + r"(?:\._debug)?", text))]
    hooks += [(rf"(?<![\w.$]){name}", hook) for name, hook in short_names(text)]
    names |= {f"{hook}.{member}" for rx, hook in hooks for member in re.findall(rx + r"\.([A-Za-z]\w*)", text)}
    return {n for n in names if not n.endswith(("-", "_")) and not OWN.fullmatch(n)}


def in_source(name: str, source: str) -> bool:
    """A name, whole; a hook's member (`__wpCall.join`): the hook and the member's own name."""
    if name in COMPOSED:
        return re.search(re.escape(COMPOSED[name]) + r"(?:['\"]\s*\+|\$\{)", source) is not None
    return all(re.search(rf"(?<![\w-]){re.escape(part)}(?![\w-])", source) for part in name.split("."))


def names_by_test() -> dict[str, list[str]]:
    """Each name, and the tests that use it."""
    names: dict[str, list[str]] = {}
    for f in sorted(p for d in ("harness", "e2e_*") for p in (ROOT / "tests").glob(d + "/*")):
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
    names, source = names_by_test(), pages_source()
    gone = {n: by for n, by in names.items() if not in_source(n, source)}
    assert not gone, (
        "names the browser tests use that no source of the pages has any more. Keep the name, or change the tests "
        f"with it (never what they check): {gone}"
    )
    assert len(names) > 300, "far fewer names than there were: does this still find them?"
    assert all(n in names for n in COMPOSED), "a name in COMPOSED that no test uses any more"


def test_what_counts() -> None:
    js = """
      const h = window.__wpHost, d = window.__wpRoom._debug, s = window.__wpCall;
      h.setPref('wp_lc_ahead', '1'); d.tl(); window.__wpCall.join(); all.map(s => s.innerText);
      p.click('#wp-pp'); q('.wp-tile--self [data-wp="x"]'); document.getElementById('adminForm'); ok('#qc');
      color('#c0453f'); login('wp-alice'); mkdtemp('wp-pieces-');
    """
    assert used_in(js) == {
        *("__wpHost", "__wpHost.setPref", "__wpRoom", "__wpRoom._debug.tl", "__wpCall", "__wpCall.join"),
        *("wp_lc_ahead", "wp-pp", "wp-tile--self", "data-wp", "adminForm", "qc"),
    }
    source = "window.__wpCall = { join: join }; '<b id=\"wp-pp\">' + 'wp-set-' + part"
    assert all(in_source(n, source) for n in ("wp-pp", "__wpCall.join", "wp-set-chat"))
    assert not any(in_source(n, source) for n in ("wp-p", "wp-pp-x", "__wpCall.leave", "wp-info-card"))


if __name__ == "__main__":
    for name, by in names_by_test().items():
        print(f"{name:32} {', '.join(by)}")
