from __future__ import annotations

import argparse
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(ROOT, "web", "dist")
PORT = 8770
HOST = "127.0.0.1"
CONFIG_PATH = os.path.join(ROOT, "config.json")
LOG_MAX_BYTES = 20 * 1024 * 1024
LOG_KEEP = 5
PROFILES_PATH: str
PICTURES_DIR: str
PROFILE_GIFS_DIR: str
GIFS_DIR: str
TELEMETRY_PATH: str
LOG_PATH: str
HISTORY_PATH: str


def beside_config(name: str) -> str:
    return os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), name)


def _paths() -> None:
    global PROFILES_PATH, PICTURES_DIR, PROFILE_GIFS_DIR, GIFS_DIR, TELEMETRY_PATH, LOG_PATH, HISTORY_PATH
    PROFILES_PATH = beside_config("profiles.json")
    PICTURES_DIR = beside_config("pictures")
    PROFILE_GIFS_DIR = beside_config("profile-gifs")
    GIFS_DIR = beside_config("gifs")
    TELEMETRY_PATH = beside_config("telemetry.jsonl")
    LOG_PATH = beside_config("watchparty.log")
    HISTORY_PATH = beside_config("history.json")


_paths()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    global CONFIG_PATH, HOST, PORT
    p = argparse.ArgumentParser(prog="watchparty_server.py", description="Run the Watch Party server.")
    p.add_argument("--config", default=CONFIG_PATH, help="config.json; the server's other state goes beside it")
    p.add_argument("--host", default=HOST, help="address to listen on (default %(default)s)")
    p.add_argument("--port", type=int, default=PORT, help="port to listen on (default %(default)s)")
    a = p.parse_args(argv)
    CONFIG_PATH, HOST, PORT = a.config, a.host, a.port
    _paths()
    return a
