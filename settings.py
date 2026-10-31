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
HISTORY_PATH = os.environ.get(
    "WATCHPARTY_HISTORY",
    os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), "history.json"))
