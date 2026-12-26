"""What tsc, eslint and the check below refuse in web/src/ and in the tests, shown on files that break each rule (AGENTS.md)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

from helpers import link_folder, node_scripts, own_scripts

ROOT = Path(__file__).resolve().parents[2]
# An exception is for one line and names its rules. A wider one would also turn off the rule that should refuse it,
# so eslint can't be the one to notice; and @ts-nocheck, excused on its one line, turns tsc off for the whole file,
# in capitals too, which its rule misses.
WIDE = re.compile(r"eslint-disable(?!-(next-)?line[ \t]+[@\w])|/\*\s*eslint\s|@ts-nocheck", re.I)

BAD = {
    "up_js.ts": ("import { ok } from './ok.js';\nconsole.log(ok);", "wp/file-name"),
    "no_ending.ts": ("export { ok } from './ok';", "wp/file-name"),
    "all_js.ts": ("export * from './ok.js';", "wp/file-name"),
    "later_js.ts": ("void import('./ok.js');", "wp/file-name"),
    "definite.ts": ("let x!: string;\nconsole.log(x);", "no-restricted-syntax"),
    "definite_field.ts": ("export class A {\n  x!: string;\n}", "no-restricted-syntax"),
    "declared_field.ts": ("export class A {\n  declare x: string;\n}", "no-restricted-syntax"),
    "cast.ts": ("export const x = JSON.parse('1') as number;", "@typescript-eslint/consistent-type-assertions"),
    "not_null.ts": ("export const x = [1][0]!;", "@typescript-eslint/no-non-null-assertion"),
    "nocheck.ts": ("// @ts-nocheck\nexport const x: number = 'a';", "@typescript-eslint/ban-ts-comment"),
    "let.ts": ("export const a: Record<string, number> = {};", "wp/no-plain-map"),
    "second.ts": ("export const a = 1,\n  b: Record<string, number> = {};", "wp/no-plain-map"),
    "arrow.ts": ("export const a: Record<string, () => void> = {};", "wp/no-plain-map"),
    "braces.ts": ("export const a: { [k: string]: { b: number } } = {};", "wp/no-plain-map"),
    "field.ts": ("export class A {\n  x: Record<string, number> = {};\n}", "wp/no-plain-map"),
    "later.ts": (
        "export class A {\n  x: Record<string, number> | null = null;\n  y() {\n    this.x = {};\n  }\n}",
        "wp/no-plain-map",
    ),
    "or_else.ts": ("let a: Record<string, number> | undefined;\n(a ??= {}).b = 1;", "wp/no-plain-map"),
    "returned.ts": ("export const f = (): Record<string, number> => ({});", "wp/no-plain-map"),
    "untyped.ts": ("export const a = {};", "wp/no-plain-map"),
    "one_more.ts": (
        "export const f = (m: Record<string, number>, k: string): typeof m => ({ ...m, [k]: 1 });",
        "wp/no-plain-map",
    ),
    "entries.ts": ("export const a = Object.fromEntries([['a', 1]]);", "wp/no-plain-map"),
    "copied.ts": (
        "export const f = (m: Record<string, number>): typeof m => Object.assign({}, m);",
        "wp/no-plain-map",
    ),
    "new_message.ts": (
        "export function f(x: 'a' | 'b'): number {\n  switch (x) {\n    case 'a':\n      return 1;\n"
        "    default:\n      return 2;\n  }\n}",
        "@typescript-eslint/switch-exhaustiveness-check",
    ),
    "effect.tsx": (
        "import { useEffect } from 'react';\nexport function A() {\n  useEffect(() => scrollTo(0, 0), []);\n"
        "  return null;\n}",
        "no-restricted-syntax",
    ),
    "hook.tsx": (
        "import { useState } from 'react';\nexport function A({ b }: { b: boolean }) {\n  if (b) useState(1);\n"
        "  return null;\n}",
        "react-hooks/rules-of-hooks",
    ),
    "portal.tsx": (
        "import { Dialog } from '@base-ui/react/dialog';\nexport const A = () => <Dialog.Portal keepMounted />;",
        "no-restricted-syntax",
    ),
    "portal_placed.tsx": (
        "import { Dialog } from '@base-ui/react/dialog';\n"
        "export const A = () => <Dialog.Portal container={document.body} />;",
        "no-restricted-syntax",
    ),
    "portal_taken.tsx": (
        "import { Dialog } from '@base-ui/react/dialog';\nconst { Portal } = Dialog;\n"
        "export const A = () => <Portal keepMounted />;",
        "no-restricted-syntax",
    ),
    "portal_renamed.tsx": (
        "import { Dialog } from '@base-ui/react/dialog';\nconst Out = Dialog.Portal;\n"
        "export const A = () => <Out keepMounted />;",
        "no-restricted-syntax",
    ),
    "later_package.ts": ("void import('@base-ui/react/dialog');", "no-restricted-syntax"),
    "later_template.ts": ("void import(`react-dom/client`);", "no-restricted-syntax"),
    "all_of_react.tsx": (
        "import React from 'react';\nexport function A() {\n  React.useEffect(() => scrollTo(0, 0), []);\n"
        "  return null;\n}",
        "no-restricted-imports",
    ),
    "star_react.ts": ("import * as React from 'react';\nconsole.log(React.version);", "no-restricted-imports"),
    "html.tsx": (
        "export const A = ({ b }: { b: string }) => <p dangerouslySetInnerHTML={{ __html: b }} />;",
        "no-restricted-syntax",
    ),
    "html_set.ts": ("export const f = (p: Element, b: string) => void (p.innerHTML = b);", "no-restricted-syntax"),
    "html_joined.ts": (
        "export const f = (p: Element, b: string) => void (p.outerHTML = '<b>' + b + '</b>');",
        "no-restricted-syntax",
    ),
    "html_insert.ts": (
        "export const f = (p: Element, b: string) => p.insertAdjacentHTML('beforeend', b);",
        "no-restricted-syntax",
    ),
    "color.tsx": ('export const A = () => <p className="p-2 bg-[#ffb454]" />;', "no-restricted-syntax"),
    "color_style.tsx": ("export const A = () => <p style={{ color: '#fff' }} />;", "no-restricted-syntax"),
    "color_named.tsx": (
        "export const A = ({ on }: { on: boolean }) => <p style={{ color: on ? 'white' : 'var(--wp-dim)' }} />;",
        "no-restricted-syntax",
    ),
    "color_border.tsx": ("export const A = () => <p style={{ border: '1px solid red' }} />;", "no-restricted-syntax"),
    "color_lab.tsx": ('export const A = () => <p className="bg-[lab(50%_0_0)]" />;', "no-restricted-syntax"),
    "color_lch.tsx": ("export const A = () => <p style={{ fill: 'lch(50% 0 0)' }} />;", "no-restricted-syntax"),
    "color_space.tsx": ('export const A = () => <p className="bg-[color(srgb_1_0_0)]" />;', "no-restricted-syntax"),
    "color_rgb.tsx": (
        "export const A = ({ b }: { b: string }) => <p className={`${b} text-[rgb(1_2_3)]`} />;",
        "no-restricted-syntax",
    ),
    "store.tsx": (
        "import { createStore } from '../ui/store.ts';\nexport const watch = () => createStore({ n: 0 });",
        "no-restricted-syntax",
    ),
    "raw_button.tsx": ("export const A = () => <button>go</button>;", "no-restricted-syntax"),
    "raw_select.tsx": ("export const A = () => <select />;", "no-restricted-syntax"),
    "raw_checkbox.tsx": ('export const A = () => <input className="p-2" type="checkbox" />;', "no-restricted-syntax"),
    "confirm.ts": ("export const f = () => confirm('Sure?');", "no-restricted-syntax"),
    "alert.ts": ("export const f = () => window.alert('No');", "no-restricted-syntax"),
    "base_ui.tsx": ("export { Button } from '@base-ui/react/button';", "no-restricted-imports"),
    "root.tsx": ("export { createRoot } from 'react-dom/client';", "no-restricted-imports"),
    "../ui/context.ts": ("export { createContext } from 'react';", "no-restricted-imports"),
    "../ui/context_react.ts": (
        "import React from 'react';\nexport const kept = React.createContext(1);",
        "no-restricted-imports",
    ),
    "assigned.ts": ("export const a: Record<string, number> = Object.assign({}, { b: 1 });", "wp/no-plain-map"),
}
GOOD = """import type { Part } from './part.tsx';
import './look.css';
export const ok = 1;
export const counts = new Map<string, number>();
export const f = (o: { a?: number } = {}): number => o.a ?? ok;
export const part: Part = { b: 1 };
export const names: Record<string, string> = { a: 'b' };
export const more = Object.assign({}, part, { c: 1 });
export function hear(x: 'a' | 'b', key: string): number {
  switch (key) {
    case 'k':
      return 3;
  }
  switch (x) {
    case 'a':
      return 1;
    case 'b':
      return 2;
  }
}
export const ask = () => fetch('/', { headers: { Accept: 'x' } });
"""


GOOD_VIEW = """import { useEffect } from 'react';
export interface Part {
  b: number;
}
export function A({ page, tone }: { page: string; tone: 'bad' | 'dim' }) {
  useEffect(() => {
    scrollTo(0, 0);
  }, [page]);
  return (
    <a href="#chat" className="bg-page/20 [&>#x]:p-[3px]">
      {page} #1
      <b style={{ color: tone === 'bad' ? 'var(--wp-alert)' : 'inherit', border: '1px solid var(--wp-line)' }} />
    </a>
  );
}
"""
GOOD_UI = """import { Dialog } from '@base-ui/react/dialog';
import type { RefObject } from 'react';
import { usePopupPlace } from './use-container.ts';
export const Out = ({ from, ...props }: Dialog.Portal.Props & { from: RefObject<Element | null> }) => (
  <Dialog.Portal {...props} {...usePopupPlace(from)} />
);
"""


def test_each_rule_refuses_what_it_is_for(tmp_path: Path) -> None:
    here = tmp_path.resolve()  # (macOS: /var is a link)
    part = here / "web/src/part"
    part.mkdir(parents=True)
    for name in ("eslint.config.ts", "tsconfig.json"):
        shutil.copy(ROOT / name, here)
    shutil.copy(ROOT / "web/src/css.d.ts", here / "web/src")
    (part / "look.css").write_text("", encoding="utf-8")
    (part / "part.tsx").write_text(GOOD_VIEW, encoding="utf-8")
    shutil.copytree(ROOT / "web/src/ui", here / "web/src/ui")
    (here / "web/src/ui/good.tsx").write_text(GOOD_UI, encoding="utf-8")
    link_folder(here / "node_modules", ROOT / "node_modules")  # (React's types)
    (part / "ok.ts").write_text(GOOD, encoding="utf-8")
    for name, (code, _) in BAD.items():
        (part / name).write_text(code + "\n", encoding="utf-8")
    got = subprocess.run(
        ["node", str(ROOT / "tests/toolchain.ts"), "eslint", "--format", "json", "web/src"],
        cwd=here,
        capture_output=True,
        text=True,
    )
    assert got.stdout, got.stderr
    found = {Path(f["filePath"]).name: {m["ruleId"] for m in f["messages"]} for f in json.loads(got.stdout)}
    assert found.pop("ok.ts") == found.pop("part.tsx") == found.pop("good.tsx") == set()
    found_in = {name: found.get(Path(name).name, set()) for name in BAD}
    missed = {name: found_in[name] for name, (_, rule) in BAD.items() if rule not in found_in[name]}
    assert not missed


# for what runs in Node: the same, without what only a page has to keep to
BAD_IN_NODE = {
    "any.ts": ("export const x = JSON.parse('1');", "@typescript-eslint/no-unsafe-assignment"),
    "any_written.ts": ("export const f = (x: any): void => void x;", "@typescript-eslint/no-explicit-any"),
    "floating.ts": ("export const f = (): void => {\n  fetch('x');\n};", "@typescript-eslint/no-floating-promises"),
    "require.ts": ("import fs = require('node:fs');\nfs.rmSync('x');", "@typescript-eslint/no-require-imports"),
    **{
        name: BAD[name]
        for name in ("no_ending.ts", "up_js.ts", "definite.ts", "declared_field.ts", "cast.ts", "not_null.ts")
        + ("nocheck.ts", "let.ts", "new_message.ts")
    },
}
GOOD_IN_NODE = """import path from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { ok } from '../../web/src/ok.ts';
test('a', () => {});
export const f = async (p: Page) => {
  await p.evaluate(() => (document.body.innerHTML = String(path.sep) + String(ok)));
  return import('vite');
};
"""


def test_what_runs_in_node_keeps_to_the_same_rules(tmp_path: Path) -> None:
    here = tmp_path.resolve()
    for folder in ("tests/web", "web/src"):
        (here / folder).mkdir(parents=True)
    for name in (
        "eslint.config.ts",
        "build-web.ts",
        "tsconfig.json",
        "tests/tsconfig.json",
        "tests/tsconfig.pages.json",
    ):
        shutil.copy(ROOT / name, here / name)
    (here / "web/src/ok.ts").write_text("export const ok: number = 1;\n", encoding="utf-8")
    (here / "tests/web/good.ts").write_text(GOOD_IN_NODE, encoding="utf-8")
    for name, (code, _) in BAD_IN_NODE.items():
        (here / "tests/web" / name).write_text(code + "\n", encoding="utf-8")
    link_folder(here / "node_modules", ROOT / "node_modules")
    got = subprocess.run(
        ["node", str(ROOT / "tests/toolchain.ts"), "eslint", "--format", "json", "tests", "build-web.ts"],
        cwd=here,
        capture_output=True,
        text=True,
    )
    assert got.stdout, got.stderr
    found = {Path(f["filePath"]).name: {m["ruleId"] for m in f["messages"]} for f in json.loads(got.stdout)}
    assert found.pop("good.ts") == found.pop("build-web.ts") == set()
    missed = {name: found.get(name) for name, (_, rule) in BAD_IN_NODE.items() if rule not in found.get(name, set())}
    assert not missed


# loaded by the harness pages as they are, from a file:// address, where nothing takes the types off
IN_HARNESS_PAGES = {"tests/harness/admin-page.js", "tests/harness/room-host-stub.js", "tests/harness/room-page.js"}


def test_no_script_of_ours_is_javascript() -> None:
    """Nothing checks one: tsc and eslint look at .ts files.

    Those directly in web/ each have a package's NOTICE (test_manifest.py), and the build stops at one in web/src/.
    """
    names = subprocess.run(
        ["git", "-C", str(ROOT), "ls-files", "-co", "--exclude-standard", "*.js", "*.jsx", "*.mjs", "*.cjs"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    ours = {n for n in names if not n.startswith(("web/", ".claude/skills/")) and (ROOT / n).exists()}
    assert ours == IN_HARNESS_PAGES, (
        "write it in TypeScript (docs/development.md -> Writing a script that runs in Node)"
    )


def test_what_a_stylesheet_exports_is_not_any(tmp_path: Path) -> None:
    """`declare module '*.css';` would make it one, and a class name read from it is undefined."""
    (tmp_path / "web/src").mkdir(parents=True)
    shutil.copy(ROOT / "tsconfig.json", tmp_path)
    shutil.copy(ROOT / "web/src/css.d.ts", tmp_path / "web/src")
    (tmp_path / "web/src/ok.ts").write_text("import './look.css';\n", encoding="utf-8")
    (tmp_path / "web/src/bad.ts").write_text(
        "import s from './look.css';\nexport const x: string = s;\n", encoding="utf-8"
    )
    got = subprocess.run(
        ["node", str(ROOT / "tests/toolchain.ts"), "tsc", "-p", "."], cwd=tmp_path, capture_output=True, text=True
    )
    assert re.findall(r"^web/src/(\S+)\(", got.stdout, re.M) == ["bad.ts"], got.stdout + got.stderr


def test_a_view_finds_no_react_on_window(tmp_path: Path) -> None:
    """createRoot() from there has no error boundary, and no import for eslint to refuse."""
    src = tmp_path.resolve() / "web/src"
    shutil.copytree(ROOT / "web/src/ui", src / "ui")
    for name in ("ui-base.ts", "css.d.ts"):
        shutil.copy(ROOT / "web/src" / name, src)
    shutil.copy(ROOT / "tsconfig.json", tmp_path)
    link_folder(tmp_path / "node_modules", ROOT / "node_modules")
    (src / "view.ts").write_text(
        "window.__wpUiBase?.['react-dom/client'].createRoot(document.body);\n", encoding="utf-8"
    )
    got = subprocess.run(
        ["node", str(ROOT / "tests/toolchain.ts"), "tsc", "-p", "."], cwd=tmp_path, capture_output=True, text=True
    )
    assert re.findall(r"^web/src/(\S+)\(", got.stdout, re.M) == ["view.ts"], got.stdout + got.stderr


def test_no_comment_turns_a_rule_off_for_more_than_a_line() -> None:
    scripts = [*own_scripts(), *node_scripts()]
    assert {"room.ts", "build-web.ts", "toolchain.ts", "lib.ts"} <= {p.name for p in scripts}
    wide = [p.name for p in scripts if WIDE.search(p.read_text(encoding="utf-8"))]
    assert not wide, "name the rule and one line: // eslint-disable-next-line <rule> -- <reason>, in %s" % wide


def test_what_counts_as_wide() -> None:
    for text in (
        "/* eslint-disable */",
        "/*\n eslint-disable no-x */",
        "/* eslint no-x: 0 */",
        "x(); // eslint-disable-line",
        "// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- why\n// @ts-nocheck",
        "// @TS-NOCHECK",
    ):
        assert WIDE.search(text), text
    for text in (
        "// eslint-disable-next-line no-x -- why",
        "x(); // eslint-disable-line @a/no-x -- why",
        "/* eslintish */",
    ):
        assert not WIDE.search(text), text


IMPORT = re.compile(
    r"(?:^(?:import\s+(?!type\b)[^;]*?|export [*{][^;]*?\bfrom )|(?<!typeof )\bimport\(\s*)['\"](\.\.?/[^'\"]+\.tsx?)['\"]",
    re.M,
)
COMMENT = re.compile(r"^\s*//.*|/\*[\s\S]*?\*/", re.M)
# what a module keeps as it loads: a `let`, or a container whose type lets anybody change it, also as a further name of
# its `const`. One that nobody changes says so: Readonly<...>, ReadonlyMap, `as const`.
HOLDS = r"(?:new (?:Map|Set|WeakMap|WeakSet)\b|Object\.(?:assign|create)\(|(?:dict|createStore)\b|[\[{](?![^;]*\bas const;))"
STATE = re.compile(
    r"^(?:export )?(?:let |const \w+\b(?!: ?[Rr]eadonly)(?:[^=]|=>)*=\s+%s"
    r"|const [^;]*?,\n  \w+\b(?!: ?[Rr]eadonly)(?:: [^=;()]+)? = %s)" % (HOLDS, HOLDS),
    re.M,
)


def imports(file: Path) -> list[Path]:
    """The modules whose code this one brings along (a type is gone from what is built)."""
    found: list[str] = IMPORT.findall(COMMENT.sub("", file.read_text(encoding="utf-8")))
    return [(file.parent / name).resolve() for name in found]


def entries_of(src: Path) -> dict[str, set[str]]:
    """Each module of web/src/ that an entry's bundle (or a page's inline script) has, with the entries that do."""
    entries: dict[Path, set[str]] = {}
    for entry in [*src.glob("*.ts"), *src.glob("*.tsx"), *src.glob("inline/*.ts")]:
        todo = [entry]
        while todo:
            file = todo.pop()
            if entry.name in entries.setdefault(file, set()):
                continue
            entries[file].add(entry.name)
            todo += imports(file)
    return {file.relative_to(src).as_posix(): by for file, by in entries.items()}


def state_held_twice(src: Path) -> list[str]:
    """The modules of web/src/ that keep state and that two entries import: each entry would have its own.

    One of ui/ is there for every view to come, so it counts with the first that imports it.
    """
    return sorted(
        f"{name} ({', '.join(sorted(by))})"
        for name, by in entries_of(src).items()
        if (len(by) > 1 or name.startswith("ui/")) and STATE.search((src / name).read_text(encoding="utf-8"))
    )


# Whose alone the modules of a folder are: they are bound to what that entry keeps.
OWNERS = {
    r"room/.+/": "room.ts",
    r"(overlay/page|callview|stickers)/": "chat-overlay.ts",
    r"call/(?!errors\.ts)": "call.ts",  # (how a join fails, for whoever asked for it)
    r"copies/": "local-copy.ts",
}


def from_anothers_folder(src: Path) -> list[str]:
    """The modules of an entry's own folder that another entry brings along, whatever way it came to them."""
    return sorted(
        f"{entry}: {name}"
        for name, by in entries_of(src).items()
        for folder, owner in OWNERS.items()
        if re.match(folder, name)
        for entry in by - {owner}
    )


def in_a_circle(src: Path) -> list[str]:
    """The modules of web/src/ that import each other in a circle, all of one circle in one line."""
    left = {file: set(imports(file)) for file in [*src.rglob("*.ts"), *src.rglob("*.tsx")]}
    while free := {file for file, needs in left.items() if not needs & left.keys()}:
        left = {file: needs for file, needs in left.items() if file not in free}
    # (what is left stands on a circle, or is in one: those that nobody left imports are in none)
    while tops := left.keys() - {needed for needs in left.values() for needed in needs}:
        left = {file: needs for file, needs in left.items() if file not in tops}
    return sorted(file.relative_to(src).as_posix() for file in left)


# What the tests take of a script, and the lines that may name it: the one that sets it, and its type. Before the
# scripts were one each, their files shared such a name on window.
HOOK = re.compile(r"__wp(?:Room|Overlay|Call|LocalCopy)App\b|__W\w+_TEST__")
SETS_A_HOOK = re.compile(
    r"window\.__wpRoomApp = R;|\s+__wpRoomApp\?: RoomApp;|Object\.assign\(\(window\.__WATCHPARTY_TEST__ \?\?= \{\}\), forTests\);"
    r"|\s+const T = window\.__WATCHPARTY_TEST__;|window\.__WP_\w+_TEST__ = |\s+__W\w+_TEST__\?: "
)


def readers_of_a_hook(src: Path) -> list[str]:
    """The lines of web/src/ that name what is there for the tests, but for the one that sets it and its type."""
    return sorted(
        f"{file.relative_to(src).as_posix()}: {line.strip()}"
        for file in [*src.rglob("*.ts"), *src.rglob("*.tsx")]
        for line in COMMENT.sub("", file.read_text(encoding="utf-8")).splitlines()
        if HOOK.search(line.split(" // ")[0]) and not SETS_A_HOOK.match(line)
    )


def test_no_module_two_entries_import_keeps_state(tmp_path: Path) -> None:
    src = tmp_path.resolve() / "src"
    (src / "a").mkdir(parents=True)
    for name in ("one", "two"):
        (src / f"{name}.ts").write_text("import { up } from './a/up.ts';\nup();\n", encoding="utf-8")
    kept = [
        "let n = 1;",
        "export const n: T[] = [];",
        "const n = new Map<string, T>();",
        "export const n: T = {};",
        "export const n: { a: T | null } = { a: null };",
        "const n: { a: T[]; f: () => void } = {\n  a: []\n};",
        "export const n: T & U = Object.assign(t, u);",
        "const n: Dict<T> = dict();",
        "export const n = createStore<T>({ a: 1 });",
        "const N = 1,\n  n = new Map<string, T>();",
        "const N = 1,\n  n: { a: T | null } = { a: null };",
    ]
    plain = [
        "const n = 1;",
        "export const TYPES: ReadonlySet<string> = new Set<T['type']>([\n  'a'\n]);",
        "const f = () => {\n  let n = 1;\n};",
        "const f = (o: { a?: T } = {}): T => {\n  const b = 1,\n    c = [];\n};",
        "const N: Readonly<Record<T, number>> = { a: 1 };",
        "const N: readonly T[] = [1];",
        "export const N = {\n  a: 1\n} as const;",
        "const M = 1,\n  N: ReadonlyMap<string, T> = new Map([['a', 1]]);",
    ]
    for up in (
        "import {\n  n,\n  type T\n} from './held.ts';\nexport const up = () => n;",
        "export { up } from './held.ts';",
        "import {\n  // this one; no other\n  n\n} from './held.ts';\nexport const up = () => n;",
        "export const up = () => import('./held.ts');",
    ):
        (src / "a/up.ts").write_text(up, encoding="utf-8")
        for text in kept:
            (src / "a/held.ts").write_text(text, encoding="utf-8")
            assert state_held_twice(src) == ["a/held.ts (one.ts, two.ts)"], text
        for text in plain:
            (src / "a/held.ts").write_text(text, encoding="utf-8")
            assert not state_held_twice(src), text
    (src / "ui").mkdir()
    (src / "ui/new.tsx").write_text("export const kept = createStore({ n: 0 });\n", encoding="utf-8")
    (src / "one.ts").write_text("import { kept } from './ui/new.tsx';\nkept.get();\n", encoding="utf-8")
    assert state_held_twice(src) == ["ui/new.tsx (one.ts)"]
    held = state_held_twice(ROOT / "web/src")
    assert not held, (
        "keep it in one entry, and let the others ask it (window.__wpCall and the like); what nobody changes has a "
        f"Readonly type: {held}"
    )


def test_an_entrys_own_folder_is_its_alone(tmp_path: Path) -> None:
    """What its modules keep is there once: another entry has the room from window.__wpHost, the chat from __wpOverlay."""
    src = tmp_path.resolve() / "src"
    shutil.copytree(ROOT / "web/src", src)
    assert not from_anothers_folder(src)
    # an R nobody fills, and a socket nobody opens: by way of a module that both may have, too
    text = (src / "room/timeline.ts").read_text(encoding="utf-8")
    (src / "room/timeline.ts").write_text(f"export {{ BASE }} from './page/core.ts';\n{text}", encoding="utf-8")
    (src / "room-new.ts").write_text("import { targetPos } from './room/timeline.ts';\n", encoding="utf-8")
    assert "room-new.ts: room/page/core.ts" in from_anothers_folder(src)
    assert any(held.startswith("room/page/core.ts (") for held in state_held_twice(src))
    (src / "room/timeline.ts").write_text(text, encoding="utf-8")
    (src / "room-new.ts").write_text("import type { RoomApp } from './room/page/core.ts';\n", encoding="utf-8")
    assert not from_anothers_folder(src)
    for name in ("overlay/page/core.ts", "stickers/state.ts", "callview/types.ts", "call/state.ts", "copies/state.ts"):
        (src / "room-new.ts").write_text(f"import './{name}';\n", encoding="utf-8")
        assert f"room-new.ts: {name}" in from_anothers_folder(src)


def test_modules_import_in_one_direction(tmp_path: Path) -> None:
    """In a circle, what is there first depends on which module was asked for first.

    What a lower one asks of an upper one goes through a module that both know (overlay/page/asks.ts), or what they share
    moves into a third.
    """
    src = tmp_path.resolve() / "src"
    shutil.copytree(ROOT / "web/src", src)
    assert not in_a_circle(src)
    core, dock = "overlay/page/core.ts", "callview/dock.ts"
    text = (src / core).read_text(encoding="utf-8")
    (src / core).write_text(f"import type {{ Dock }} from '../../{dock}';\n{text}", encoding="utf-8")
    assert not in_a_circle(src)  # (a type is gone from what is built)
    (src / core).write_text(f"import '../../{dock}';\n{text}", encoding="utf-8")
    assert {core, dock} <= set(in_a_circle(src))
    assert "chat-overlay.ts" not in in_a_circle(src)


def test_nothing_of_ours_reads_what_is_there_for_the_tests(tmp_path: Path) -> None:
    """A script's modules import each other, and the scripts know of each other what window.__wpHost and the like have."""
    src = tmp_path.resolve() / "src"
    shutil.copytree(ROOT / "web/src", src)
    assert not readers_of_a_hook(src)
    for name, line in (
        ("room/sync/skip.ts", "const R = window.__wpRoomApp;"),
        ("local-copy.ts", "window.__wpRoomApp = undefined;"),
        ("overlay/page/core.ts", "const { __wpRoomApp: R } = window;"),
        ("callview/dock.ts", "const { state } = window.__WATCHPARTY_TEST__;"),
        ("callview/dock.ts", "window.__wpOverlayApp = {};"),
        ("call/photos.ts", "const C = window.__wpCallApp;"),
        ("copies/ahead.ts", "const { st } = window.__WP_LC_TEST__;"),
        ("copies/pieces/open.ts", "const LC = window.__wpLocalCopyApp;"),
    ):
        text = (src / name).read_text(encoding="utf-8")
        (src / name).write_text(f"{text}\n{line}\n", encoding="utf-8")
        assert readers_of_a_hook(src) == [f"{name}: {line}"]
        (src / name).write_text(text, encoding="utf-8")
