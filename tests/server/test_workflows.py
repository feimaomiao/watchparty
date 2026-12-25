"""The workflows run what they are there for.

GitHub skips a job when any job before it was skipped, however far back, and the run is still green.
Skipping `test` on pushes to main stopped `image` (9252aca) and then `publish` (e143e65): no image was
published for a day while every run passed.

The end-to-end scripts each have a job in e2e.yml, or a reason here why not: the ones nobody ran broke along
with the pages they drive.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import TypedDict

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("*.yml"))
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


def test_the_required_check_waits_for_every_job() -> None:
    """Main's ruleset names `test` alone: a job it doesn't wait for can fail and the pull request still merges."""
    jobs = yaml.safe_load((WORKFLOWS[0].parent / "ci.yml").read_text(encoding="utf-8"))["jobs"]
    after = {"test", "image", "publish"}
    assert set(jobs["test"]["needs"]) == set(jobs) - after - {"windows"}, "ci.yml: test.needs (windows isn't required)"


# what a person runs, and why no job can
MANUAL = {"tests/e2e_call/voicegate_check.ts": "its speech comes from macOS's `say`"}
# what the scripts are made of
PARTS = {
    "tests/e2e_call/addresses.ts",
    "tests/e2e_call/calls.ts",
    "tests/e2e_call/e2e.css",
    "tests/e2e_call/servers.py",
    "tests/e2e_jellyfin/instance.ts",
    "tests/e2e_jellyfin/throwaway_jellyfin.sh",
    "tests/e2e_room/lib.ts",
    "tests/e2e_sim/cdp.ts",
    "tests/e2e_sim/flaky.ts",
    "tests/e2e_sim/lib.ts",
    "tests/e2e_sim/root.ts",
    "tests/e2e_sim/run.sh",
}


def sim_runs() -> list[str]:
    """Each line of tests/e2e_sim/run.sh's list: a script and its arguments."""
    listed = re.search(r"^runs='(.+?)'$", (ROOT / "tests/e2e_sim/run.sh").read_text(encoding="utf-8"), re.M | re.S)
    assert listed
    return listed[1].splitlines()


def e2e_jobs() -> tuple[list[str], list[str]]:
    """What e2e.yml's jobs name: the scripts, and the pattern of each that picks runs out of run.sh's list.

    A script that several jobs share out by --part= is one script here.
    """
    jobs = yaml.safe_load((ROOT / ".github/workflows/e2e.yml").read_text(encoding="utf-8"))["jobs"]
    lines = [ln.split() for job in jobs["e2e"]["strategy"]["matrix"]["include"] for ln in job["scripts"].splitlines()]
    shared = {script for script, *args in lines if args}
    scripts = [script for script, *args in lines if not args] + sorted(shared)
    sims: list[str] = []
    for job in jobs["jellyfin"]["strategy"]["matrix"]["include"]:
        scripts = scripts + job.get("scripts", "").split()
        sims += [job["runs"]] if "runs" in job else []
    return scripts, sims


def test_every_end_to_end_script_has_a_job() -> None:
    got = subprocess.run(  # (every file, so a script in a language new here counts too)
        ["git", "-C", str(ROOT), "ls-files", "-co", "--exclude-standard", "tests/e2e_*/*"],
        capture_output=True,
        text=True,
        check=True,
    )
    there = {f for f in got.stdout.split() if (ROOT / f).exists()}
    scripts, _ = e2e_jobs()
    run = [*scripts, *sorted({"tests/e2e_sim/" + r.split()[0] for r in sim_runs()})]
    assert sorted([*run, *MANUAL, *PARTS]) == sorted(there), (
        "each file of tests/e2e_* is named once: in a job of .github/workflows/e2e.yml (one of e2e_sim in the list "
        "of its run.sh), or here, in MANUAL with why no job can run it, or in PARTS"
    )


def test_every_part_of_the_call_script_has_a_job() -> None:
    script = (ROOT / "tests/e2e_call/e2e_call.ts").read_text(encoding="utf-8")
    parts = re.search(r"^const PARTS = \[(.+)\];$", script, re.M)
    assert parts
    jobs = (ROOT / ".github/workflows/e2e.yml").read_text(encoding="utf-8")
    assert re.findall(r"e2e_call\.ts --part=(\w+)", jobs) == re.findall(r"\w+", parts[1])


@pytest.mark.skipif(sys.platform == "win32", reason="the step runs on Linux; bash here may be WSL's")
@pytest.mark.parametrize(("scripts", "runs"), [(" ", ""), ("", ""), ("\n", " ")])
def test_a_job_that_tests_nothing_fails(scripts: str, runs: str) -> None:
    """A blank `scripts`, typed by hand, was green with nothing run."""
    jobs = yaml.safe_load((ROOT / ".github/workflows/e2e.yml").read_text(encoding="utf-8"))["jobs"]
    [step] = [s["run"] for s in jobs["picked"]["steps"] if "$SCRIPTS" in s.get("run", "")]
    # (bash -e, as GitHub runs it, with no docker or node to reach)
    env = {"SCRIPTS": scripts, "RUNS": runs, "PATH": "/nowhere"}
    bash = shutil.which("bash")
    assert bash
    got = subprocess.run([bash, "-e", "-c", step], env=env, capture_output=True, text=True, cwd=ROOT)
    assert got.returncode == 1 and "nothing was run" in got.stdout, got


def test_every_simulation_is_in_one_job() -> None:
    _, sims = e2e_jobs()
    jobs = {r: [s for s in sims if re.match(s, r)] for r in sim_runs()}
    assert all(len(j) == 1 for j in jobs.values()), (
        f"runs of tests/e2e_sim/run.sh in no job of e2e.yml, or in two: {jobs}"
    )
    assert all(any(re.match(s, r) for r in jobs) for s in sims), f"a job of e2e.yml that picks no run: {sims}"
