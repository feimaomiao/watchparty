"""Where things are: the port, the web files, and the runtime state beside config.json.

Set from the command line (watchparty_server.py --config / --host / --port, `parse_args`); everything else the
server is told is a setting in config.json, edited in /admin. No environment variable is read.
"""

from __future__ import annotations

import argparse
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the repo; /app in the image
WEB_DIR = os.path.join(ROOT, "web", "dist")  # made from web/ by `npm run build` (build-web.js)
PORT = 8770
HOST = "127.0.0.1"  # the Docker image passes --host 0.0.0.0
CONFIG_PATH = os.path.join(ROOT, "config.json")
LOG_MAX_BYTES = 20 * 1024 * 1024
LOG_KEEP = 5
# the runtime state files, set by _paths() (again after --config moves config.json)
PROFILES_PATH: str
PICTURES_DIR: str
PROFILE_GIFS_DIR: str
GIFS_DIR: str
TELEMETRY_PATH: str
LOG_PATH: str
HISTORY_PATH: str


def beside_config(name: str) -> str:
    """The path of a runtime state file, beside config.json.

    Runtime state lives beside config.json, not beside the code: an operator who moves config.json with
    --config expects its sibling state to follow. None of it is deployed.
    """
    return os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), name)


def _paths() -> None:
    global PROFILES_PATH, PICTURES_DIR, PROFILE_GIFS_DIR, GIFS_DIR, TELEMETRY_PATH, LOG_PATH, HISTORY_PATH
    PROFILES_PATH = beside_config("profiles.json")  # per-user nick + color + picture id + own GIFs
    PICTURES_DIR = beside_config("pictures")  # the account pictures themselves
    PROFILE_GIFS_DIR = beside_config("profile-gifs")  # people's own GIFs (profiles.json lists them)
    GIFS_DIR = beside_config("gifs")  # the rooms' own GIFs (history.json lists them)
    TELEMETRY_PATH = beside_config("telemetry.jsonl")  # playback telemetry rows
    # The server's own log, so a deploy (which recreates the container and with it `docker logs`) keeps
    # what happened before it (2026-11-09: a night's copy failures went with one). Rotated
    # (LOG_MAX_BYTES x LOG_KEEP).
    LOG_PATH = beside_config("watchparty.log")
    # Chat history, so a restart (every deploy recreates the container) keeps the conversation.
    # A party room's chat and timeline are wiped once it has been empty for config roomGraceMin, not by
    # a lone reload or a restart (a room that is kept stays).
    HISTORY_PATH = beside_config("history.json")


_paths()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """The command line: where config.json is (its folder holds the rest of the state) and where to listen.

    Sets this module's values.
    """
    global CONFIG_PATH, HOST, PORT
    p = argparse.ArgumentParser(prog="watchparty_server.py", description="Run the Watch Party server.")
    p.add_argument("--config", default=CONFIG_PATH, help="config.json; the server's other state goes beside it")
    p.add_argument("--host", default=HOST, help="address to listen on (default %(default)s)")
    p.add_argument("--port", type=int, default=PORT, help="port to listen on (default %(default)s)")
    a = p.parse_args(argv)
    CONFIG_PATH, HOST, PORT = a.config, a.host, a.port
    _paths()
    return a
