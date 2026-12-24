"""Runs before every server test.

While a commit hook runs, git says which repository it is about in the environment (GIT_DIR,
GIT_INDEX_FILE), and that wins over `git -C`: a test that made a repository of its own in a temp folder
changed the one being committed to.

The server is tested on the pages it serves, web/dist/: without them, or with ones older than web/, nothing runs.
"""

import os
import subprocess

import pytest

_LOCAL = subprocess.run(["git", "rev-parse", "--local-env-vars"], capture_output=True, text=True, check=True)
for _name in _LOCAL.stdout.split():
    os.environ.pop(_name, None)


def pytest_configure() -> None:
    from watchparty.assets import web_trouble

    why, _ = web_trouble()
    if why:
        pytest.exit(why, returncode=1)
