from __future__ import annotations

import re
from pathlib import Path

from helpers import own_scripts

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "web" / "dist"
PAGES = [*DIST.glob("*.html"), *(ROOT / "watchparty/pages").glob("*.html")]
REACT = b"react.transitional.element"  # (what each of its parts knows an element by)


def css_classes(css: str) -> set[str]:
    css = re.sub(r"/\*.*?\*/|\"[^\"\n]*\"|'[^'\n]*'", "", css, flags=re.S)
    return {re.sub(r"\\(.)", r"\1", name) for name in re.findall(r"\.(-?(?:[A-Za-z_]|\\.)(?:[\w-]|\\.)*)", css)}


COLORED = re.compile(
    r"^\s*((?:[\w-]*(?:color|shadow|shadow-size)|fill|stroke|background(?:-image)?|outline|--tw-gradient-(?:from|via|to)"
    r"|border(?:-(?:top|right|bottom|left|block|inline)[\w-]*)?):\s*[^;{}]+);",
    re.M,
)
NO_COLOR = set(
    "var color-mix in oklab calc transparent currentcolor inherit initial inset none solid drop-shadow "
    "linear-gradient radial-gradient".split()
)


OUR_RGB = re.compile(r"rgb\((?:var\(--[\w-]+\)|0 0 0 / calc\([\d.]+ \* var\(--wp-(?:shadow|scrim)\)\))\)")


def written_colors(css: str) -> list[str]:
    found: list[str] = COLORED.findall(css)
    return [
        d
        for d in found
        if set(re.findall(r"(?<![\w.#-])[a-z][a-z-]*|#(?!0000\b)\w+", OUR_RGB.sub("", d.split(":", 1)[1].lower())))
        - NO_COLOR
        and d != "--tw-ring-offset-color: #fff"  # (Tailwind's own, for a class we have none of)
    ]


def test_a_color_of_a_class_is_a_token() -> None:
    for bad in (
        "background-color: white",
        "background-color: #fff",
        "background-color: lab(50% 0 0)",
        "color: RebeccaPurple",
        "color: rgb(255 0 0)",
        "color: rgb(0 0 0)",
        "background-color: rgb(20 20 26 / calc(.5 * var(--wp-scrim)))",
        "--tw-shadow: 0 0 2px var(--tw-shadow-color, rgb(255 0 0 / calc(.5 * var(--wp-shadow))))",
        "--tw-shadow: 0 0 2px var(--tw-shadow-color, red)",
        "border: 1px solid tan",
        "border-bottom: 1px solid red",
        "background-image: linear-gradient(red, #00f)",
        "--tw-drop-shadow-size: drop-shadow(0 0 2px var(--tw-drop-shadow-color, red))",
        "--tw-gradient-from: red",
    ):
        assert written_colors(f".a {{\n  {bad};\n}}\n") == [bad]
    css = (DIST / "ui-base.css").read_text(encoding="utf-8")
    assert len(COLORED.findall(css)) > 50
    assert not written_colors(css)


def test_the_rooms_rules_for_plain_elements_leave_the_components_alone() -> None:
    rules = [
        part.strip()
        for sheet in ("room.css", "chat-overlay.css")
        for heads in re.findall(
            r"([^{}]+)\{", re.sub(r"/\*.*?\*/", "", (ROOT / "web" / sheet).read_text("utf-8"), flags=re.S)
        )
        for part in heads.split(",")
    ]
    plain = [
        r for r in rules if re.match(r"(?:button|input|select|textarea|label|a|p|span|div)(?![\w.#\[-])[^\s.#>+~]*$", r)
    ]
    assert len(plain) >= 8
    assert not [r for r in plain if ":where(:not([data-slot]))" not in r]


CLASSED = re.compile(
    r"""\bclass\s*=\s*\\?["']([^"'\\]*)"""
    r"""|\bclassName\s*\+?=(?!=)([^;]*)|\bclassList\.\w+\(([^;]*)|\bsetAttribute\(\s*['"]class['"],([^;]*)"""
    r"""|\bel\(\s*['"]\w+['"],([^,;]*)"""
)


def script_classes(js: str) -> set[str]:
    found: set[str] = set()
    for plain, *values in CLASSED.findall(js):
        found |= set(plain.split())
        for value in values:
            value = re.sub(r"[=!]==?\s*(?:'[^'\n]*'|\"[^\"\n]*\")", "", value)
            for text in re.findall(r"'([^'\n]*)'|\"([^\"\n]*)\"|`([^`]*)`", value):
                found |= set("".join(text).split())
    return found


def test_what_a_script_uses_as_a_class() -> None:
    for js in (
        "x.className = 'a b';",
        "h = '<p class=\"a b\">';",
        "x.className = wide ? 'a' : 'b';",
        "x.className =\n  on === 'c' ? 'a' : 'b';",
        "x.className += ' a b';",
        "x.className = 'a' + (on ? ' b' : '');",
        "x.className = `a ${on} b`;",
        "x.setAttribute('class', 'a b');",
        "x.classList.toggle('a', on);\nx.classList.add('b');",
        "x.classList.add('a', 'b');",
        "add(el('div', 'a b', 'c'));",
    ):
        assert script_classes(js) >= {"a", "b"} and "c" not in script_classes(js), js
    assert not script_classes("if (x.className === 'a') x.style.display = 'b';")


def test_react_is_in_one_script() -> None:
    assert [p.name for p in DIST.glob("*.js") if REACT in p.read_bytes()] == ["ui-base.js"]


LATER = dict.fromkeys(["local-copy.js", "chat-overlay.js"], "room.html")


def test_each_page_loads_it_before_the_scripts_that_take_it() -> None:
    takes_it = {p.name for p in DIST.glob("*.js") if b"__wpUiBase" in p.read_bytes()} - {"ui-base.js"}
    assert {"admin.js", "admin-signin.js", "room.js"} <= takes_it
    seen: set[str] = set()
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        scripts = re.findall(r"""["'](?:\./)?([\w.-]+\.js)["']""", html)
        sheets = re.findall(r"""["'](?:\./)?([\w.-]+\.css)["']""", html)
        scripts += [name for name, on in LATER.items() if on == page.name]
        for name in takes_it.intersection(scripts):
            assert "ui-base.js" in scripts[: scripts.index(name)], f"{page.name}: ui-base.js comes before {name}"
            assert sheets[-1:] == ["ui-base.css"], f"{page.name}: ui-base.css is its last stylesheet"
            seen.add(name)
    assert seen == takes_it, f"on no page: {takes_it - seen}"


def test_no_script_is_written_in_a_page() -> None:
    for page in (ROOT / "web").glob("*.html"):
        found = re.findall(r"<script[^>]*>", page.read_text(encoding="utf-8"))
        assert found and all(re.fullmatch(r'<script data-inline="[\w-]+\.ts">', s) for s in found), page.name


def test_tailwinds_classes_are_none_of_the_older_views() -> None:
    old: set[str] = set()
    for sheet in (ROOT / "web").glob("*.css"):
        old |= css_classes(sheet.read_text(encoding="utf-8"))
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        old |= {name for names in re.findall(r'\bclass="([^"]*)"', html) for name in names.split()}
    for script in own_scripts():
        if script.suffix != ".tsx":
            old |= script_classes(script.read_text(encoding="utf-8"))
    new = css_classes((DIST / "ui-base.css").read_text(encoding="utf-8"))
    assert len(new) > 100 and len(old) > 100
    clash = new & old
    assert not clash


def test_a_page_as_high_as_the_window_is_as_high_as_what_shows() -> None:
    """An iPhone's 100vh is the window without Safari's bars: with them the last row lies under one."""
    found = 0
    for sheet in (ROOT / "web").glob("*.css"):
        for name, then in re.findall(r"([\w-]+): 100vh;\s*([^;]*)", sheet.read_text(encoding="utf-8")):
            assert then == f"{name}: 100dvh", f"{sheet.name}: {name}: 100vh; and no {name}: 100dvh; after it"
            found += 1
    assert found > 3
