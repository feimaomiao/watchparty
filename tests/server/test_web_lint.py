"""What tsc, eslint and the check below refuse in web/src/, shown on files that break each rule (AGENTS.md)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

from helpers import own_scripts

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


def test_each_rule_refuses_what_it_is_for(tmp_path: Path) -> None:
    here = tmp_path.resolve()  # (macOS: /var is a link)
    part = here / "web/src/part"
    part.mkdir(parents=True)
    for name in ("eslint.config.js", "tsconfig.json"):
        shutil.copy(ROOT / name, here)
    shutil.copy(ROOT / "web/src/css.d.ts", here / "web/src")
    (part / "look.css").write_text("", encoding="utf-8")
    (part / "part.tsx").write_text("export interface Part {\n  b: number;\n}\n", encoding="utf-8")
    (part / "ok.ts").write_text(GOOD, encoding="utf-8")
    for name, (code, _) in BAD.items():
        (part / name).write_text(code + "\n", encoding="utf-8")
    got = subprocess.run(
        ["node", str(ROOT / "tests/toolchain.js"), "eslint", "--format", "json", "web/src"],
        cwd=here,
        capture_output=True,
        text=True,
    )
    assert got.stdout, got.stderr
    found = {Path(f["filePath"]).name: {m["ruleId"] for m in f["messages"]} for f in json.loads(got.stdout)}
    assert found.pop("ok.ts") == found.pop("part.tsx") == set()
    missed = {name: found.get(name) for name, (_, rule) in BAD.items() if rule not in found.get(name, set())}
    assert not missed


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
        ["node", str(ROOT / "tests/toolchain.js"), "tsc", "-p", "."], cwd=tmp_path, capture_output=True, text=True
    )
    assert re.findall(r"^web/src/(\S+)\(", got.stdout, re.M) == ["bad.ts"], got.stdout + got.stderr


def test_no_comment_turns_a_rule_off_for_more_than_a_line() -> None:
    wide = [p.name for p in own_scripts() if p.suffix != ".js" and WIDE.search(p.read_text(encoding="utf-8"))]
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


IMPORT = re.compile(r"^import\s+(?!type\b)[^;]*?['\"](\./[^'\"]+|\.\./[^'\"]+)['\"]", re.M)
# what a module keeps as it loads: a `let`, or a container that is empty or that its type lets anybody change
STATE = re.compile(
    r"^(?:export )?(?:let |const \w+\b(?!: ?Readonly)[^=\n]*= (?:new (?:Map|Set|WeakMap|WeakSet)\b|\[\]|\{\}))", re.M
)


def state_held_twice(src: Path) -> list[str]:
    """The modules of web/src/ that keep state and that two entries import: each entry would have its own."""
    entries: dict[Path, set[str]] = {}
    for entry in [*src.glob("*.ts"), *src.glob("*.tsx")]:
        todo = [entry]
        while todo:
            file = todo.pop()
            if entry.name in entries.setdefault(file, set()):
                continue
            entries[file].add(entry.name)
            found: list[str] = IMPORT.findall(file.read_text(encoding="utf-8"))
            todo += [(file.parent / name).resolve() for name in found if name.endswith((".ts", ".tsx"))]
    return sorted(
        f"{file.relative_to(src).as_posix()} ({', '.join(sorted(by))})"
        for file, by in entries.items()
        if len(by) > 1 and STATE.search(file.read_text(encoding="utf-8"))
    )


def test_no_module_two_entries_import_keeps_state(tmp_path: Path) -> None:
    src = tmp_path.resolve() / "src"
    (src / "a").mkdir(parents=True)
    for name in ("one", "two"):
        (src / f"{name}.ts").write_text("import { up } from './a/up.ts';\nup();\n", encoding="utf-8")
    (src / "a/up.ts").write_text("import {\n  n,\n  type T\n} from './held.ts';\nexport const up = () => n;", "utf-8")
    kept = ["let n = 1;", "export const n: T[] = [];", "const n = new Map<string, T>();", "export const n: T = {};"]
    plain = [
        "const n = 1;",
        "export const TYPES: ReadonlySet<string> = new Set<T['type']>([\n  'a'\n]);",
        "const f = () => {\n  let n = 1;\n};",
    ]
    for text in kept:
        (src / "a/held.ts").write_text(text, encoding="utf-8")
        assert state_held_twice(src) == ["a/held.ts (one.ts, two.ts)"], text
    for text in plain:
        (src / "a/held.ts").write_text(text, encoding="utf-8")
        assert not state_held_twice(src), text
    held = state_held_twice(ROOT / "web/src")
    assert not held, f"keep it on the namespace the scripts share (window.__wp...App), or in one entry: {held}"
