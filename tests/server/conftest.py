"""While a commit hook runs, GIT_DIR and GIT_INDEX_FILE name the repository being committed to, and beat `git -C`."""

import os
import subprocess

import pytest

_LOCAL = subprocess.run(["git", "rev-parse", "--local-env-vars"], capture_output=True, text=True, check=True)
for _name in _LOCAL.stdout.split():
    os.environ.pop(_name, None)


def pytest_configure() -> None:
    from watchparty.assets import web_trouble

    why = web_trouble()
    if why:
        pytest.exit(why, returncode=1)
