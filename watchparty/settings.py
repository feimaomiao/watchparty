"""Where things are: the port, the web files, and the runtime state beside config.json. Set from the
command line (watchparty_server.py --config / --host / --port, `parse_args`); everything else the
server is told is a setting in config.json, edited in /admin. No environment variable is read (an old
one still set is only named in the log at start: OLD_ENV)."""

import argparse
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the repo; /app in the image
WEB_DIR = os.path.join(ROOT, "web")
PORT = 8770
HOST = "127.0.0.1"  # the Docker image passes --host 0.0.0.0
CONFIG_PATH = os.path.join(ROOT, "config.json")
LOG_MAX_BYTES = 20 * 1024 * 1024
LOG_KEEP = 5
# the runtime state files, set by _paths() (again after --config moves config.json)
PROFILES_PATH: str
TELEMETRY_PATH: str
LOG_PATH: str
HISTORY_PATH: str


def beside_config(name):
    """Runtime state lives beside config.json, not beside the code: an operator who moves config.json
    with --config expects its sibling state to follow. None of it is deployed."""
    return os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), name)


def _paths():
    global PROFILES_PATH, TELEMETRY_PATH, LOG_PATH, HISTORY_PATH
    PROFILES_PATH = beside_config("profiles.json")  # per-user nick + color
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


# Environment variables the server read before 2026-12-11, each now a setting in /admin.
# Nothing reads them: one still set is only named in the log at start, so an upgrade that left it in a
# compose file or a service definition doesn't fail silently.
OLD_ENV = (
    "WATCHPARTY_PORT",
    "WATCHPARTY_HOST",
    "WATCHPARTY_CONFIG",
    "WATCHPARTY_PROFILES",
    "WATCHPARTY_HISTORY",
    "WATCHPARTY_TELEMETRY",
    "WATCHPARTY_LOG",
    "WATCHPARTY_ADMIN_PASSWORD",
    "WATCHPARTY_JELLYFIN_URL",
    "WATCHPARTY_JELLYFIN_AUTH",
    "WATCHPARTY_EMOTE_POLL_SEC",
    "WATCHPARTY_NTFY_URL",
    "WATCHPARTY_NTFY_TOKEN",
    "WATCHPARTY_NTFY_TOPIC",
    "WATCHPARTY_FFMPEG",
    "WATCHPARTY_COPY_CACHE_GB",
    "WATCHPARTY_COPY_CACHE_DAYS",
    "WATCHPARTY_TURN_KEY_ID",
    "WATCHPARTY_TURN_KEY_TOKEN",
    "WATCHPARTY_ICE_URLS",
    "WATCHPARTY_TURN_SECRET",
    "WATCHPARTY_TURN_TTL",
    "WATCHPARTY_CLIENT_IP_HEADER",
    "WATCHPARTY_NET_SAMPLER",
    "WATCHPARTY_TAILSCALE_BIN",
    "WATCHPARTY_TS_PROOF_GLOB",
    "WATCHPARTY_TS_LOCALAPI_HOST",
)


def old_env_set():
    """The OLD_ENV names that are set and not empty (their values are never looked at)."""
    return [k for k in OLD_ENV if os.environ.get(k)]


def parse_args(argv=None):
    """The command line: where config.json is (its folder holds the rest of the state) and where to
    listen. Sets this module's values."""
    global CONFIG_PATH, HOST, PORT
    p = argparse.ArgumentParser(prog="watchparty_server.py", description="Run the Watch Party server.")
    p.add_argument("--config", default=CONFIG_PATH, help="config.json; the server's other state goes beside it")
    p.add_argument("--host", default=HOST, help="address to listen on (default %(default)s)")
    p.add_argument("--port", type=int, default=PORT, help="port to listen on (default %(default)s)")
    a = p.parse_args(argv)
    CONFIG_PATH, HOST, PORT = a.config, a.host, a.port
    _paths()
    return a
