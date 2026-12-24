"""GitHub skips a job when any job before it was skipped, however far back, and the run is still green.

Skipping `test` on pushes to main stopped `image` (9252aca) and then `publish` (e143e65): no image was
published for a day while every run passed.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import TypedDict

import pytest
import yaml

WORKFLOWS = sorted((Path(__file__).resolve().parents[2] / ".github" / "workflows").glob("*.yml"))
Job = TypedDict("Job", {"if": str, "needs": str | list[str]}, total=False)


def skipped_in_silence(jobs: Mapping[str, Job]) -> list[str]:
    """The jobs that go when a conditional job before them does, without saying so in an `if` of their own."""

    def before(name: str) -> Iterator[str]:
        needs = jobs[name].get("needs", [])
        for n in [needs] if isinstance(needs, str) else needs:
            yield n
            yield from before(n)

    def decides(job: Job) -> bool:
        return any(f in str(job.get("if", "")) for f in ("always()", "cancelled()", "failure()"))

    return sorted(n for n, job in jobs.items() if not decides(job) and any("if" in jobs[b] for b in before(n)))


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_no_job_is_skipped_in_silence(path: Path) -> None:
    bad = skipped_in_silence(yaml.safe_load(path.read_text(encoding="utf-8"))["jobs"])
    assert not bad, (
        f"{path.name}: {bad} would be skipped, with a green run, whenever a job before them is. Give each an "
        "`if: always() && !cancelled() && needs.<job>.result == 'success'` (or say 'skipped' is fine too)"
    )


def test_the_two_that_were() -> None:
    test: Job = {"if": "github.event_name != 'push'"}
    image: Job = {"needs": ["test"]}
    publish: Job = {"needs": "image"}
    assert skipped_in_silence({"test": test, "image": image, "publish": publish}) == ["image", "publish"]
    image = {**image, "if": "always() && !cancelled()"}
    assert skipped_in_silence({"test": test, "image": image, "publish": publish}) == ["publish"]
    assert skipped_in_silence({"test": {}, "image": {"needs": "test"}}) == []


def test_the_required_check_waits_for_every_job() -> None:
    """Main's ruleset names `test` alone: a job it doesn't wait for can fail and the pull request still merges."""
    jobs = yaml.safe_load((WORKFLOWS[0].parent / "ci.yml").read_text(encoding="utf-8"))["jobs"]
    after = {"test", "image", "publish"}
    assert set(jobs["test"]["needs"]) == set(jobs) - after - {"windows"}, "ci.yml: test.needs (windows isn't required)"


def test_every_part_of_the_call_script_has_a_job() -> None:
    root = WORKFLOWS[0].parents[2]
    parts = re.search(
        r"^const PARTS = \[(.+)\];$", (root / "tests/e2e_call/e2e_call.js").read_text(encoding="utf-8"), re.M
    )
    assert parts
    jobs = (root / ".github/workflows/e2e.yml").read_text(encoding="utf-8")
    assert re.findall(r"e2e_call\.js --part=(\w+)", jobs) == re.findall(r"\w+", parts[1])
