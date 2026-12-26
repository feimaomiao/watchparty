from __future__ import annotations

import re
from pathlib import Path

TESTS = Path(__file__).resolve().parents[1]
SCRIPTED = re.compile(
    r"\.click\(\)|\bclick\(.*force(?:: *true|=True)|dispatchEvent\([^)]*['\"]click|\.dispatchEvent\(['\"]click"
    r"|^\s*(?:\{ )?force(?:: *true|=True)"
)
ARGS = r"""\((?:'[^'\n]*'|"[^"\n]*"|`[^`]*`|[^'"`()])*\)"""
LOCATOR = re.compile(rf"await \w+\s*\.(?:locator|getBy\w+){ARGS}(?:\s*\.\w+{ARGS})*?\s*\.click\(\)")
REASON = "// clicked by script: "


def scripted(code: str) -> list[int]:
    code = LOCATOR.sub(lambda m: "\n" * m[0].count("\n"), code)
    return [
        n
        for n, line in enumerate(code.splitlines(), 1)
        if SCRIPTED.search(re.sub(r"(^|\s)//.*", "", line)) and REASON not in line
    ]


def test_the_end_to_end_scripts_click_like_a_person() -> None:
    files = [f for f in TESTS.glob("e2e_*/**/*") if f.suffix in (".ts", ".py")]
    assert len(files) > 25
    bad = [f"{f.relative_to(TESTS)}:{n}" for f in files for n in scripted(f.read_text(encoding="utf-8"))]
    assert not bad, (
        f"a hidden button would be pressed too: use `page.click(selector)` (`tab.click` in e2e_sim). Where a person "
        f"couldn't click by design, say why on the line: `{REASON}<why>`. At {bad}"
    )


def test_what_counts() -> None:
    code = """
      await p.click('#wp-pp');
      await B.locator('.wp-gif-pick').nth(1).click();
      await A.click(() => document.querySelector('.wp-add'));
      await p.evaluate(() => document.querySelector('#x').click());
        if (b) b.click();
      await p.click('#x', { force: true });
      e.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      b.click(); // clicked by script: the tab is hidden
      await p.locator('#x').evaluate(e => e.click());
      await p.locator('#x').evaluate(() => document.querySelector('#x').click());
      await p
        .locator('.wp-row:has(b)', { hasText: 'Bob' })
        .first()
        .click();
      fs.rmSync(dir, { recursive: true, force: true });
      await p.click('.wp-row:has(b)', {
        force: true
      });
      page.click("#x", force=True)
    """
    assert scripted(code) == [5, 6, 7, 8, 10, 11, 18, 20]
