"""Where things are: the port, the web files, and the runtime state beside config.json (environment)."""
import os

PORT = int(os.environ.get("WATCHPARTY_PORT", "8770"))
HOST = os.environ.get("WATCHPARTY_HOST", "127.0.0.1")   # Docker sets 0.0.0.0
WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
CONFIG_PATH = os.environ.get(
    "WATCHPARTY_CONFIG", os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json"))
# Derived from CONFIG_PATH, not from __file__: an operator who moves config.json with
# WATCHPARTY_CONFIG expects its sibling state to follow.
PROFILES_PATH = os.environ.get(
    "WATCHPARTY_PROFILES",
    os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), "profiles.json"))
ADMIN_PW = os.environ.get("WATCHPARTY_ADMIN_PASSWORD", "")
# Stall telemetry sink — runtime state beside config.json (like profiles.json), NOT deployed.
TELEMETRY_PATH = os.environ.get(
    "WATCHPARTY_TELEMETRY",
    os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), "telemetry.jsonl"))
# Chat history, so a restart (every deploy recreates the container) keeps the conversation.
# Runtime state beside config.json, NOT deployed. A room is wiped once it has been empty for
# ROOM_EMPTY_GRACE_S -- the watch group ended -- not by a lone reload or a restart. A party room
# (`room:` id) waits config roomGraceMin instead, its timeline included.
# The server's own log, beside config.json, so a deploy (which recreates the container and with it
# `docker logs`) keeps what happened before it (2026-11-09: a night's copy failures went with one).
# Rotated (LOG_MAX_BYTES x LOG_KEEP); "" turns it off.
LOG_PATH = os.environ.get(
    "WATCHPARTY_LOG",
    os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), "watchparty.log"))
LOG_MAX_BYTES = 20 * 1024 * 1024
LOG_KEEP = 5
HISTORY_PATH = os.environ.get(
    "WATCHPARTY_HISTORY",
    os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), "history.json"))
