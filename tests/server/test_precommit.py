"""The pre-commit hooks run the same ruff and prettier as the checkout.

.pre-commit-config.yaml pins them on its own (ruff's hook repo, prettier's node env), so its versions must
match uv.lock and package-lock.json, or the hook and `.venv/bin/ruff` / `npx prettier` format differently.
"""

from __future__ import annotations

import json
import tomllib
from pathlib import Path
from typing import NotRequired, TypedDict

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
