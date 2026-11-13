"""Where things are: the port, the web files, and the runtime state beside config.json (environment)."""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # the repo; /app in the image
PORT = int(os.environ.get("WATCHPARTY_PORT", "8770"))
HOST = os.environ.get("WATCHPARTY_HOST", "127.0.0.1")   # Docker sets 0.0.0.0
WEB_DIR = os.path.join(ROOT, "web")
CONFIG_PATH = os.environ.get("WATCHPARTY_CONFIG", os.path.join(ROOT, "config.json"))


def beside_config(name):
    """Runtime state lives beside config.json, not beside the code: an operator who moves config.json
    with WATCHPARTY_CONFIG expects its sibling state to follow. None of it is deployed."""
    return os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), name)


PROFILES_PATH = os.environ.get("WATCHPARTY_PROFILES", beside_config("profiles.json"))
ADMIN_PW = os.environ.get("WATCHPARTY_ADMIN_PASSWORD", "")
# Stall telemetry sink.
TELEMETRY_PATH = os.environ.get("WATCHPARTY_TELEMETRY", beside_config("telemetry.jsonl"))
# The server's own log, so a deploy (which recreates the container and with it `docker logs`) keeps
# what happened before it (2026-11-09: a night's copy failures went with one).
# Rotated (LOG_MAX_BYTES x LOG_KEEP); "" turns it off.
LOG_PATH = os.environ.get("WATCHPARTY_LOG", beside_config("watchparty.log"))
LOG_MAX_BYTES = 20 * 1024 * 1024
LOG_KEEP = 5
# Chat history, so a restart (every deploy recreates the container) keeps the conversation.
# A room is wiped once it has been empty for ROOM_EMPTY_GRACE_S -- the watch group ended -- not by
# a lone reload or a restart. A party room (`room:` id) waits config roomGraceMin instead, its
# timeline included.
HISTORY_PATH = os.environ.get("WATCHPARTY_HISTORY", beside_config("history.json"))
