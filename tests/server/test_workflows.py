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


def test_a_change_to_anything_in_the_image_builds_it() -> None:
    """ci.yml names the image's inputs twice; the Dockerfile's COPY lines are what they really are."""
    root = WORKFLOWS[0].parents[2]
    text = (root / ".github/workflows/ci.yml").read_text(encoding="utf-8")
    on_push = set(yaml.safe_load(text)[True]["push"]["paths"])  # (YAML 1.1 reads the key `on` as true)
    in_pr = re.search(r"^ +(Dockerfile\|\S+)\)$", text, re.M)
    assert in_pr is not None
    copies = [
        ln.split()[1:-1] for ln in (root / "Dockerfile").read_text(encoding="utf-8").splitlines() if ln[:5] == "COPY "
    ]
    inputs = {src for srcs in copies for src in srcs if not srcs[0].startswith("--from")} | {
        "Dockerfile",
        ".dockerignore",
    }
    folders = {src.split("/")[0] for src in inputs if (root / src.split("/")[0]).is_dir()}
    files = {src for src in inputs if src.split("/")[0] not in folders}
    assert files | {f"{d}/**" for d in folders} <= on_push, "ci.yml: on.push.paths"
    assert files | {f"{d}/*" for d in folders} <= set(in_pr.group(1).split("|")), "ci.yml: Classify changed files"


def test_the_two_that_were() -> None:
    test: Job = {"if": "github.event_name != 'push'"}
    image: Job = {"needs": ["test"]}
    publish: Job = {"needs": "image"}
    assert skipped_in_silence({"test": test, "image": image, "publish": publish}) == ["image", "publish"]
    image = {**image, "if": "always() && !cancelled()"}
    assert skipped_in_silence({"test": test, "image": image, "publish": publish}) == ["publish"]
    assert skipped_in_silence({"test": {}, "image": {"needs": "test"}}) == []
