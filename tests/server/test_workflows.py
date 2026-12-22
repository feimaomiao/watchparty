"""GitHub skips a job when any job before it was skipped, however far back, and the run is still green.
Skipping `test` on pushes to main stopped `image` (9252aca) and then `publish` (e143e65): no image was
published for a day while every run passed."""

from pathlib import Path

import pytest
import yaml

WORKFLOWS = sorted((Path(__file__).resolve().parents[2] / ".github" / "workflows").glob("*.yml"))


def skipped_in_silence(jobs):
    """The jobs that go when a conditional job before them does, without saying so in an `if` of their own."""

    def before(name):
        needs = jobs[name].get("needs", [])
        for n in [needs] if isinstance(needs, str) else needs:
            yield n
            yield from before(n)

    def decides(job):
        return any(f in str(job.get("if", "")) for f in ("always()", "cancelled()", "failure()"))

    return sorted(n for n, job in jobs.items() if not decides(job) and any("if" in jobs[b] for b in before(n)))


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_no_job_is_skipped_in_silence(path):
    bad = skipped_in_silence(yaml.safe_load(path.read_text(encoding="utf-8"))["jobs"])
    assert not bad, (
        f"{path.name}: {bad} would be skipped, with a green run, whenever a job before them is. Give each an "
        "`if: always() && !cancelled() && needs.<job>.result == 'success'` (or say 'skipped' is fine too)"
    )


def test_the_two_that_were():
    test, image, publish = {"if": "github.event_name != 'push'"}, {"needs": ["test"]}, {"needs": "image"}
    assert skipped_in_silence({"test": test, "image": image, "publish": publish}) == ["image", "publish"]
    image = {**image, "if": "always() && !cancelled()"}
    assert skipped_in_silence({"test": test, "image": image, "publish": publish}) == ["publish"]
    assert skipped_in_silence({"test": {}, "image": {"needs": "test"}}) == []
