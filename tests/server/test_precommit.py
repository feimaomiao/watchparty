from __future__ import annotations

import json
import os
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import NotRequired, TypedDict

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]


class Hook(TypedDict):
    id: str
    additional_dependencies: NotRequired[list[str]]


class Repo(TypedDict):
    repo: str
    rev: NotRequired[str]
    hooks: list[Hook]


class Config(TypedDict):
    repos: list[Repo]


def _config() -> Config:
    return yaml.safe_load((ROOT / ".pre-commit-config.yaml").read_text(encoding="utf-8"))


def _hook(config: Config, hook_id: str) -> tuple[Repo, Hook]:
    for repo in config["repos"]:
        for hook in repo["hooks"]:
            if hook["id"] == hook_id:
                return repo, hook
    raise AssertionError(f"no {hook_id} hook in .pre-commit-config.yaml")


def test_ruff_matches_uv_lock() -> None:
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    locked = next(p["version"] for p in lock["package"] if p["name"] == "ruff")
    repo, _ = _hook(_config(), "ruff-format")
    assert repo["rev"] == f"v{locked}", f"ruff-pre-commit rev {repo['rev']} != uv.lock ruff {locked}"


def test_prettier_matches_package_lock() -> None:
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    locked = lock["packages"]["node_modules/prettier"]["version"]
    _, hook = _hook(_config(), "prettier")
    assert hook["additional_dependencies"] == [f"prettier@{locked}"], (
        f"prettier hook {hook['additional_dependencies']} != package-lock.json prettier {locked}"
    )


@pytest.mark.skipif(sys.platform == "win32", reason="the stand-in for npm is a script with a #! line")
def test_no_test_a_commit_runs_gets_the_hooks_repository(tmp_path: Path) -> None:
    """Tests that made a repository of their own set core.bare in ours, twice."""
    first = tmp_path / "npm"
    first.write_text("#!/bin/sh\nenv\nexit 1\n", encoding="utf-8")
    first.chmod(0o755)
    hook = {
        "GIT_DIR": str(ROOT / ".git"),
        "GIT_INDEX_FILE": "index",
        "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
    }
    got = subprocess.run(
        ["bash", "run-tests.sh"], cwd=ROOT, env={**os.environ, **hook}, capture_output=True, encoding="utf-8"
    )
    assert "PATH=" in got.stdout, got.stderr
    assert "GIT_DIR=" not in got.stdout and "GIT_INDEX_FILE=" not in got.stdout, "run-tests.sh: unset git's variables"
