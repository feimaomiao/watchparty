"""What the React views share (web/src/ui-base.ts): on every page that needs it, once, and beside the older views."""

from __future__ import annotations

import re
from pathlib import Path

from helpers import own_scripts

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "web" / "dist"  # (conftest.py: built from web/ as it is now)
PAGES = [*(ROOT / "web").glob("*.html"), *(ROOT / "watchparty/pages").glob("*.html")]
REACT = re.compile(rb"__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ?=")  # (where React makes it)


def css_classes(css: str) -> set[str]:
    """The classes a stylesheet has rules for."""
    css = re.sub(r"/\*.*?\*/|\"[^\"\n]*\"|'[^'\n]*'", "", css, flags=re.S)
    return {re.sub(r"\\(.)", r"\1", name) for name in re.findall(r"\.(-?(?:[A-Za-z_]|\\.)(?:[\w-]|\\.)*)", css)}


def test_react_is_in_one_script() -> None:
    assert [p.name for p in DIST.glob("*.js") if REACT.search(p.read_bytes())] == ["ui-base.js"]


def test_each_page_loads_it_before_the_scripts_that_take_it() -> None:
    """And its stylesheet after the page's own, whose rules for plain elements would win otherwise."""
    takes_it = {p.name for p in DIST.glob("*.js") if b"__wpUiBase" in p.read_bytes()} - {"ui-base.js"}
    assert {"admin.js", "admin-signin.js"} <= takes_it
    seen: set[str] = set()
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        scripts = re.findall(r'<script\b[^>]*\bsrc="(?:\./)?([\w.-]+)', html)
        sheets = re.findall(r'<link\b[^>]*\bhref="(?:\./)?([\w.-]+\.css)', html)
        for name in takes_it.intersection(scripts):
            assert "ui-base.js" in scripts[: scripts.index(name)], f"{page.name}: ui-base.js comes before {name}"
            assert sheets[-1:] == ["ui-base.css"], f"{page.name}: ui-base.css is its last stylesheet"
            seen.add(name)
    assert seen == takes_it, f"on no page: {takes_it - seen}"


def test_tailwinds_classes_are_none_of_the_older_views() -> None:
    """One of the same name would restyle an old view on every page that has both."""
    old: set[str] = set()
    for sheet in (ROOT / "web").glob("*.css"):
        old |= css_classes(sheet.read_text(encoding="utf-8"))
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        old |= {name for names in re.findall(r'\bclass="([^"]*)"', html) for name in names.split()}
    for script in own_scripts():
        if script.suffix != ".tsx":  # `el.className = 'a b'`, `class="a b"`, `classList.add('a')`
            js = script.read_text(encoding="utf-8")
            for names in re.findall(r"""\bclass(?:Name)?\s*=\s*\\?["']([^"'\\]*)""", js):
                old |= set(names.split())
            old |= set(re.findall(r"""\bclassList\.\w+\(\s*["']([\w-]+)""", js))
    new = css_classes((DIST / "ui-base.css").read_text(encoding="utf-8"))
    assert len(new) > 100 and len(old) > 100  # (it read them)
    assert not new & old
