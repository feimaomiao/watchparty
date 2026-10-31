#!/usr/bin/env python3
"""Watch Party chat server (aiohttp): one port for overlay assets, WebSocket, and admin."""
import asyncio, base64, hashlib, hmac, json, logging, os, re, secrets, shutil, time
import urllib.parse
import glob as globmod
from collections import deque

import aiohttp
from aiohttp import web, WSMsgType
from aiohttp.web_log import AccessLogger

import config as cfgmod
import calltel
import emotes as emotesmod
import profiles as profilesmod
import timeline as tlmod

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
ROOM_EMPTY_GRACE_S = 120
HISTORY_SAVE_DELAY_S = 1.0             # a burst of messages/reactions is one write
TELEMETRY_MAX_BYTES = 5 * 1024 * 1024   # single rotation to .1 at this size
TELEMETRY_BODY_MAX = 8192
TELEMETRY_RATE_PER_MIN = 120            # global, all clients; excess -> 429

# Wire-truth delivery sampler: while any chat client is connected, snapshot tailscale's
# per-peer byte counters and append "net" records beside the client telemetry. Client
# "sample" rows say what the player ingested; these say what the wire actually carried —
# the two disagreeing localizes a stall to the client vs the path.
TAILSCALE_BIN = os.environ.get("WATCHPARTY_TAILSCALE_BIN",
                               "/Applications/Tailscale.app/Contents/MacOS/Tailscale")
# macOS GUI variant: the CLI is useless from launchd (it insists on finding/launching the
# GUI and prints "The Tailscale GUI failed to start" to STDOUT). The GUI publishes its
# LocalAPI as 127.0.0.1:<port> + basic-auth token in this "sameuserproof" file instead —
# re-globbed every pass because the GUI rewrites it (new port+token) on restart.
TS_PROOF_GLOB = os.environ.get("WATCHPARTY_TS_PROOF_GLOB") or os.path.expanduser(
    "~/Library/Group Containers/*.io.tailscale.ipn.macos/sameuserproof-*")
# Where that LocalAPI is reachable FROM THIS PROCESS: loopback natively; from a container
# on the Mac, the host alias (OrbStack/Docker Desktop: host.docker.internal).
TS_LOCALAPI_HOST = os.environ.get("WATCHPARTY_TS_LOCALAPI_HOST", "127.0.0.1")
# "off" skips the sampler entirely (no tailscale reachable, e.g. a container without the
# proof mounted); left on, an unreachable tailscale just warns once and emits no net rows.
NET_SAMPLER = os.environ.get("WATCHPARTY_NET_SAMPLER", "on").strip().lower() \
    not in ("0", "off", "false", "no")
NET_SAMPLE_S = 20
NET_FLOOR_BYTES = 65536                 # <64KB moved in a window = keepalive noise, skip
NET_BASELINE_MAX_S = NET_SAMPLE_S * 3   # older baseline (idle gap) -> re-baseline, no emit
# /live.json — the Jellyfin admin dashboard decoration (web/dash-live.js) reads a per-viewer
# live view folded from the same telemetry. Gated by the caller's OWN Jellyfin access
# token: the page sends it, we ask Jellyfin /Users/Me and require IsAdministrator, so
# there is no shared secret to deploy and nobody below admin can read viewer IPs.
JELLYFIN_URL = os.environ.get("WATCHPARTY_JELLYFIN_URL", "http://127.0.0.1:8096").rstrip("/")
# Who a chat socket is: the Jellyfin account its hello's access token belongs to (asked of Jellyfin
# /Users/Me, cached per token), never the name the hello asserts. "off" trusts the hello's user
# name instead -- the old soft-access model, for a server that can't reach Jellyfin's API.
JELLYFIN_AUTH = os.environ.get("WATCHPARTY_JELLYFIN_AUTH", "on").strip().lower() \
    not in ("0", "off", "false", "no")
_TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]{8,256}$")   # a Jellyfin access token's shape
IDENTITY_CACHE_OK_S = 60     # a verified token's account name is reused this long
IDENTITY_CACHE_BAD_S = 15
IDENTITY_CACHE_MAX = 256
GROUP_ID_MAX = 128           # a SyncPlay GroupId is a 36-char GUID
LIVE_CLIENT_TTL_S = 600      # a client with no telemetry for this long drops out of the view
LIVE_CLIENTS_MAX = 512       # rows kept in the live view; /telemetry is unauthenticated
LIVE_STALL_WINDOW_S = 600    # stalls are counted over this window
# Voice/video call signaling (media is peer-to-peer; the server only introduces peers).
RTC_MAX_BYTES = 32768        # one relayed signaling frame; SDP is a few KB
RTC_KINDS = ("offer", "answer", "ice", "restart")
CALL_GRACE_S = 15            # a member whose chat socket dropped keeps its slot this long
# Call ids are generated by the CLIENT on Join and kept for the life of the call: they are what
# survives a chat-socket reconnect AND a server restart (a server-assigned id would not). Always
# with a "-" (call.js newCallId: c<time>-<random>), so no id can be a JS built-in name like
# "hasOwnProperty", which other members' browsers key their maps by.
CALL_ID_RE = re.compile(r"^(?=.*-)[A-Za-z0-9-]{8,64}$")
# Call photos (spec 2026-10-10 §3): a request reaches its subject only when everyone in the call
# has photos on; the subject's still (base64 JPEG parts) is relayed to the requester alone. Kept
# nowhere: only a counter per open request.
PHOTO_RID_RE = re.compile(r"^[A-Za-z0-9-]{4,40}$")
PHOTO_B64_RE = re.compile(r"^[A-Za-z0-9+/=]*$")
PHOTO_PART_MAX = 262144      # base64 chars per relayed part
PHOTO_TOTAL_MAX = 12 << 20   # base64 chars per photo (a 4K JPEG is ~2-4 MB raw)
PHOTO_TTL_S = 30             # an open request with no progress for this long is dropped
PHOTO_EVERY_S = 2            # one request per photographer this often
PHOTO_OPEN_MAX = 2           # open requests per photographer
PHOTO_FRAMES = ("call-photo-req", "call-photo-part", "call-photo-end", "call-photo-no")
# Each chat socket's frames go out through its own queue (Outbox), so a receiver that reads slowly
# or not at all delays only itself. Sizes are in characters, about bytes: every frame is ASCII
# JSON. The cap holds every photo a viewer may have open at once, plus everything else.
OUTBOX_MAX_BYTES = PHOTO_OPEN_MAX * PHOTO_TOTAL_MAX + (8 << 20)
OUTBOX_SEND_TIMEOUT_S = 30   # one frame not taken this long: the receiver is gone
PROFILE_SAVE_DELAY_S = 1.0   # a burst of /nick and /color is one profiles.json write
# Call routing through LiveKit (an SFU) on the host: signaling via this server's /sfu/* proxy,
# media straight to the host's tailnet address. Off unless the admin switch `callSfu` is on AND
# the key/secret are set; any trouble falls back to the peer-to-peer mesh.
LIVEKIT_URL = os.environ.get("WATCHPARTY_LIVEKIT_URL", "http://127.0.0.1:7880").rstrip("/")
LIVEKIT_KEY = os.environ.get("WATCHPARTY_LIVEKIT_KEY", "")
LIVEKIT_SECRET = os.environ.get("WATCHPARTY_LIVEKIT_SECRET", "")
SFU_PATH = "/sfu"
# Join/reconnect only: LiveKit refreshes a connected client's token itself. Short, because in
# SFU mode the token is the only gate -- someone who left keeps theirs until it expires.
SFU_TOKEN_TTL_S = int(os.environ.get("WATCHPARTY_SFU_TOKEN_TTL", "600"))
SFU_HEALTH_TIMEOUT_S = 1.0
SFU_HANDSHAKE_TIMEOUT_S = 10   # LiveKit's signaling handshake, before the browser is upgraded
LIVE_ACTIVE_S = 60           # telemetry this fresh keeps the wire sampler running (solo viewers
                             # never open a chat WebSocket, the sampler's original trigger)
ADMIN_CACHE_OK_S = 60        # verified-admin verdicts are cached this long per token
ADMIN_CACHE_BAD_S = 15
ADMIN_CACHE_MAX = 64
# Chat-socket round trip: the server pings each chat WebSocket and times the browser's
# protocol-level pong (automatic in every browser, so cached overlays need no change).
# It rides the same path as the media (tailscale serve -> this port), with no tailscale API.
WS_RTT_PING_S = 10
WS_RTT_KEEP = 6              # rolling window the median / jitter are taken over
WS_RTT_PENDING_MAX_S = 30    # an unanswered ping older than this is forgotten
# Stickers: emotes dropped onto the movie by drag and drop (web/chat-overlay.js "stickers").
# Ephemeral -- in Room.stickers only, never in history.json. Sizes are relative to the movie
# (1x = 10% of its height), so cost = scale^2 is the area in "normal stickers".
STICKER_TTL_S = 15.0
STICKER_BUDGET = 5.0         # per room, in area units
STICKER_FLOOR = 1.0          # each person's newest stickers up to this much can't be evicted by others
STICKER_S_MIN, STICKER_S_MAX, STICKER_S_STEP = 0.5, 2.0, 0.25
STICKER_RATE_N = 3           # drops allowed in any STICKER_RATE_WIN_S ...
STICKER_RATE_WIN_S = 10.0
STICKER_COOLDOWN_S = 10.0    # ... and the next one starts this long a cooldown (per user)
# The emoticon glyphs the picker can send. Copied from EMOTICONS in web/chat-overlay.js:
# EDIT BOTH. The client sends the glyph, never the ASCII emoticon.
EMOTICON_GLYPHS = frozenset(["🙂", "🙁", "😄", "😆", "😉", "😛", "😜", "😮", "😕", "😐",
                             "😢", "😧", "😠", "😎", "😳", "❤️", "💔"])
EMOTE_POLL_SEC = int(os.environ.get("WATCHPARTY_EMOTE_POLL_SEC", "1200"))   # 20 min
EMOTE_RETRY_SEC = 60   # retry interval after a failed/partial refresh cycle -- a transient
                       # 7TV outage at startup would otherwise leave every viewer without
                       # emotes for up to EMOTE_POLL_SEC, a regression from the old
                       # per-browser fetch (which retried on every page load)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")

# LiveKit join tokens ride the /sfu signaling URL (?access_token=...), and aiohttp's access log
# prints every request line: each was a live grant to join the call (SFU_TOKEN_TTL_S).
_SECRET_QS = re.compile(r"((?:access_token|api_key)=)[^&\s\"']+", re.I)


class _RedactSecrets(logging.Filter):
    def filter(self, record):
        try:
            msg = record.getMessage()
        except Exception:
            return True
        if "=" in msg:
            red = _SECRET_QS.sub(r"\1[redacted]", msg)
            if red != msg:
                record.msg, record.args = red, None
        line = getattr(record, "first_request_line", None)   # the access log's structured copy
        if isinstance(line, str):
            record.first_request_line = _SECRET_QS.sub(r"\1[redacted]", line)
        return True


for _name in ("aiohttp.access", "aiohttp.server", "aiohttp.web", "watchparty"):
    logging.getLogger(_name).addFilter(_RedactSecrets())

# Control chars (incl. newlines) in a client-supplied username would let it forge log lines.
_CTRL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
# Half of a surrogate pair: JSON can carry "\ud83d" on its own (a JS .slice() through an emoji
# makes one), and it can't be written as UTF-8 -- profiles.json and history.json saves raised on it.
_LONE_SURROGATES = re.compile("[%s-%s]" % (chr(0xD800), chr(0xDFFF)))


def _clean_text(value):
    """Client text -> str with no lone surrogates."""
    return _LONE_SURROGATES.sub("", str(value))


def _clean_field(value, cap):
    """Client-supplied display string -> ctrl chars removed, trimmed, capped ('' if absent)."""
    return _CTRL_CHARS.sub("", _clean_text(value or "")).strip()[:cap]


def _coerce_pos(value):
    """Client playback position (seconds) -> clamped int in [0, 360000], or None if absent/invalid."""
    if value is None:
        return None
    try:
        n = int(float(value))
    except (TypeError, ValueError, OverflowError):
        return None
    if n < 0 or n > 360000:
        return None
    return n


def _normalize_color(value):
    """Validate a client-supplied #rrggbb color and lift dark colors toward white so they
    stay legible on the dark panel. Returns a #rrggbb hex, or '' if absent/invalid.
    Legibility math lives here (authoritative); the named-color table lives on the client."""
    s = str(value or "").strip().lower()
    if not re.match(r"^#[0-9a-f]{6}$", s):
        return ""
    r, g, b = int(s[1:3], 16), int(s[3:5], 16), int(s[5:7], 16)
    lum = 0.299 * r + 0.587 * g + 0.114 * b   # perceived luminance, 0..255
    floor = 115                                # ~0.45 of 255
    if lum < floor:
        # blend toward white by t so luminance reaches the floor: lum + t*(255-lum) = floor
        t = (floor - lum) / (255 - lum) if lum < 255 else 0
        r = round(r + t * (255 - r)); g = round(g + t * (255 - g)); b = round(b + t * (255 - b))
    return "#%02x%02x%02x" % (max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)))


REPLY_EXCERPT_MAX = 120     # characters (code points), ellipsis included
_WS_RUN = re.compile(r"\s+")


def reply_excerpt(text):
    """Message text -> the one-line quote a reply carries. Control chars (newlines
    included) become spaces and runs collapse, so a quote can never be more than one line
    tall no matter what was typed. The JS mirror is replyExcerpt() in chat-overlay.js;
    both count code points so an emoji is never cut in half."""
    s = _WS_RUN.sub(" ", _CTRL_CHARS.sub(" ", str(text if text is not None else ""))).strip()
    if len(s) <= REPLY_EXCERPT_MAX:
        return s
    return s[:REPLY_EXCERPT_MAX - 1].rstrip() + "…"


def reply_wire(room, mid):
    """Parent id -> the frozen quote stamped onto the replying message, or None when the
    id is unusable or its message has already aged out of the room buffer.

    The quote is denormalized on purpose: history is a bounded deque, clients trim rows at
    400, and Room.next_id() restarts at 1 once an empty room is wiped -- so an id reference would
    dangle in normal use and could even resolve to the WRONG message in a later sitting."""
    if not isinstance(mid, str):
        return None
    mid = mid.strip()[:64]
    if not mid:
        return None
    entry = room.find(mid)
    if entry is None:
        return None
    return {"id": entry["id"], "user": entry["user"], "nick": entry.get("nick", ""),
            "color": entry.get("color", ""), "text": reply_excerpt(entry["text"])}


# Telemetry field contract. Anything not listed here is dropped; every string is
# ctrl-stripped and truncated; every number is clamped. The client is untrusted by
# construction (the endpoint is as soft-access as the chat WS).
_TEL_TYPES = {"stall", "error", "sample", "abr", "startup",   # "net" is server-generated, never accepted here
              "syncplay",    # chat-overlay.js: how a page that dropped out of its SyncPlay group got back
              "copyshare"}   # local-copy.js: a party copy downloading alongside a stream started/stopped
_TEL_STR = {"ts": 40, "user": 64, "item": 120, "src": 200, "srcKind": 16,
            "hint": 24, "effectiveType": 8,
            # Jellyfin DeviceId (base64 UA + timestamp, ~170 chars on Chrome): the join key
            # between a telemetry row and a dashboard session card.
            "deviceId": 256,
            # abr-lite (web/abr-lite.js): what the client-side bitrate controller did and why;
            # syncplay: the rejoin's outcome and "how it started/what the queue needed"
            "action": 12, "reason": 16,
            # startup trace (stall-telemetry.js): what started the clock, and the requests seen
            # during it as "name@startMs+durMs;..." (paths are id-stripped, never carry a query)
            "trigger": 16, "res": 2000,
            # copyshare: which window the download used ("tail": the stream holds the rest of the
            # item; "mid": paced, under a deep bank)
            "mode": 8}
_TEL_NUM = {"pos", "aheadAtStall", "ingestRate", "durationMs", "sinceSeekMs", "sinceLoadMs",
            "downlink", "rtt", "errorCode",
            "ahead", "rate", "sinceLastMs", "playbackRate", "readyState",
            "droppedFrames", "totalFrames",
            "probeMs",   # client-measured HTTP round trip to this server (min of last 3)
            # abr-lite: bitrates travel as kbps so 120 Mbps (120000) stays inside the 1e7 bound
            "fromKbps", "toKbps", "pipeKbps", "contentKbps", "headroom", "tte", "holdS", "frags",
            # copyshare: the pace (0: unpaced) and what the spell brought down
            "rateKbps", "mb"}
_TEL_BOOL = ("recovered", "paused", "seeked", "syncplay", "restoreAuto")
# startup trace: {mark name: ms since the trigger}; names are client-chosen, so shape-checked
_MARK_KEY = re.compile(r"^[a-z0-9_]{1,24}$")
_MARKS_MAX = 48
_MARK_MS_MAX = 600000


def sanitize_telemetry(data):
    """Client telemetry payload -> (clean record, None) or (None, error string)."""
    if not isinstance(data, dict):
        return None, "not an object"
    if data.get("type") not in _TEL_TYPES:
        return None, "bad type"
    rec = {"type": data["type"]}
    for key, cap in _TEL_STR.items():
        val = data.get(key)
        if val is None:
            continue
        s = _CTRL_CHARS.sub("", str(val))[:cap]
        # Defence in depth: the client strips query strings (stream URLs carry api_key)
        # before sending; a src that still has one is either a bug or not our client.
        if key == "src" and "?" in s:
            return None, "src carries a query string"
        rec[key] = s
    for key in _TEL_NUM:
        val = data.get(key)
        if val is None:
            continue
        try:
            n = float(val)
        except (TypeError, ValueError, OverflowError):   # Overflow: a 400-digit JSON integer
            continue
        if n != n or n < -1e7 or n > 1e7:   # NaN or absurd
            continue
        rec[key] = int(n) if n == int(n) else round(n, 2)
    for key in _TEL_BOOL:
        if key in data:
            rec[key] = bool(data[key])
    marks = data.get("marks")
    if rec["type"] == "startup" and isinstance(marks, dict):
        clean = {}
        for k, v in marks.items():
            if len(clean) >= _MARKS_MAX:
                break
            if not isinstance(k, str) or not _MARK_KEY.match(k) or isinstance(v, bool):
                continue
            try:
                n = float(v)
            except (TypeError, ValueError, OverflowError):
                continue
            if n == n and 0 <= n <= _MARK_MS_MAX:
                clean[k] = int(round(n))
        rec["marks"] = clean
    return rec, None


def append_telemetry(path, rec):
    """Append one JSONL row, rotating path -> path.1 once at TELEMETRY_MAX_BYTES. path None =
    no sink (an app built without one: tests). Raises OSError on an unwritable path (caller
    logs, warn-once)."""
    if not path:
        return
    try:
        if os.path.getsize(path) > TELEMETRY_MAX_BYTES:
            os.replace(path, path + ".1")
    except OSError:
        pass   # no file yet, or stat raced -- the append below settles it
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, separators=(",", ":")) + "\n")


# ---- chat-socket round trip ----

def rtt_new():
    return {"seq": 0, "pending": {}, "rtts": deque(maxlen=WS_RTT_KEEP)}


def rtt_next_ping(lat, now):
    """Payload for the next ping; remembers when it was sent."""
    lat["seq"] += 1
    payload = ("wp%d" % lat["seq"]).encode()
    for k in [k for k, t in lat["pending"].items() if now - t > WS_RTT_PENDING_MAX_S]:
        del lat["pending"][k]
    lat["pending"][payload] = now
    return payload


def rtt_note_pong(lat, payload, now):
    """Fold a pong in; returns the round trip in ms, or None for a pong that is not ours
    (aiohttp's own heartbeat pings carry an empty payload)."""
    sent = lat["pending"].pop(bytes(payload or b""), None)
    if sent is None:
        return None
    ms = round((now - sent) * 1000.0, 1)
    lat["rtts"].append(ms)
    return ms


def rtt_summary(rtts):
    """{rttMs: median, jitterMs: mean |consecutive delta|, n} or None when empty."""
    xs = list(rtts)
    if not xs:
        return None
    srt = sorted(xs)
    mid = len(srt) // 2
    med = srt[mid] if len(srt) % 2 else (srt[mid - 1] + srt[mid]) / 2.0
    jit = (sum(abs(b - a) for a, b in zip(xs, xs[1:])) / (len(xs) - 1)) if len(xs) > 1 else None
    return {"rttMs": round(med, 1), "jitterMs": None if jit is None else round(jit, 1),
            "lastMs": xs[-1], "n": len(xs)}


# ---- live view (what /live.json serves) ----
# app["live"] = {"clients": {key: {"last": sample, "lastStall": stall, "stalls": deque,
#                                   "seen": t}}, "peers": {tailnet_ip: {...}}}
# Folded from the telemetry stream as it arrives; nothing here is read back from the
# JSONL file, so a full or unwritable sink never blanks the dashboard.

def live_key(rec):
    """Row identity: the Jellyfin DeviceId when the client sent one (new telemetry
    clients), else user|ip — older cached clients keep posting without a deviceId and
    still deserve a row (dash-live.js joins those by user + RemoteEndPoint)."""
    dev = rec.get("deviceId")
    if dev:
        return "d:" + dev
    return "u:%s|%s" % (rec.get("user", ""), rec.get("ip", ""))


def live_note(live, rec, now=None):
    """Fold one accepted telemetry record into the live view."""
    now = time.time() if now is None else now
    if rec.get("type") not in ("sample", "stall", "error", "abr"):
        return
    key = live_key(rec)
    ent = live["clients"].get(key)
    if ent is None:
        if len(live["clients"]) >= LIVE_CLIENTS_MAX:
            _live_prune(live["clients"], now)
        ent = {"last": None, "lastStall": None, "stalls": deque(), "seen": now, "abr": None}
        live["clients"][key] = ent
    ent["seen"] = now
    if rec["type"] == "sample":
        ent["last"] = rec
    elif rec["type"] == "stall":
        ent["stalls"].append(now)
        ent["lastStall"] = rec
    elif rec["type"] == "abr" and rec.get("action") in ("down", "up", "recommend"):
        ent["abr"] = rec          # the widget shows the latest quality decision per viewer


def _live_prune(clients, now, ttl=LIVE_CLIENT_TTL_S):
    """Make room for one more row: drop the idle ones, then the least recently seen. Unbounded,
    the view grew with every new deviceId /telemetry was sent until an admin happened to look."""
    for key in [k for k, e in clients.items() if now - e["seen"] > ttl]:
        del clients[key]
    over = len(clients) - LIVE_CLIENTS_MAX + 1
    if over > 0:
        for key, _ in sorted(clients.items(), key=lambda kv: kv[1]["seen"])[:over]:
            del clients[key]


def live_active(live, now=None, within=LIVE_ACTIVE_S):
    """True while any player posted telemetry within `within` s."""
    now = time.time() if now is None else now
    return any(now - e["seen"] <= within for e in live["clients"].values())


_LIVE_SAMPLE_FIELDS = ("ahead", "rate", "pos", "paused", "seeked", "srcKind", "probeMs",
                       "readyState", "playbackRate", "droppedFrames", "totalFrames",
                       "rtt", "downlink", "effectiveType", "sinceLastMs")


def live_snapshot(live, now=None, ttl=LIVE_CLIENT_TTL_S, window=LIVE_STALL_WINDOW_S):
    """The /live.json body. Expires idle clients and old stalls as a side effect."""
    now = time.time() if now is None else now
    clients = []
    for key, ent in list(live["clients"].items()):
        if now - ent["seen"] > ttl:
            del live["clients"][key]
            continue
        st = ent["stalls"]
        while st and now - st[0] > window:
            st.popleft()
        last = ent["last"] or {}
        ls = ent["lastStall"] or {}
        row = {"key": key,
               "user": last.get("user") or ls.get("user", ""),
               "deviceId": last.get("deviceId") or ls.get("deviceId", ""),
               "ip": last.get("ip") or ls.get("ip", ""),
               "item": last.get("item") or ls.get("item", ""),
               "ageS": round(now - last["sv_ts"], 1) if last.get("sv_ts") is not None else None,
               "stalls": len(st)}
        for k in _LIVE_SAMPLE_FIELDS:
            if k in last:
                row[k] = last[k]
        ab = ent.get("abr")
        if ab:
            row["abr"] = {"ageS": round(now - ab.get("sv_ts", now), 1), "action": ab.get("action"),
                          "reason": ab.get("reason"), "fromKbps": ab.get("fromKbps"),
                          "toKbps": ab.get("toKbps"), "pipeKbps": ab.get("pipeKbps")}
        if ls:
            row["lastStall"] = {"ageS": round(now - ls.get("sv_ts", now), 1),
                                "hint": ls.get("hint"), "aheadAtStall": ls.get("aheadAtStall"),
                                "ingestRate": ls.get("ingestRate"),
                                "durationMs": ls.get("durationMs"),
                                "recovered": ls.get("recovered")}
        clients.append(row)
    clients.sort(key=lambda r: (r["user"], r["key"]))
    peers = {}
    for ip, p in live.get("peers", {}).items():
        q = dict(p)
        q["ageS"] = round(now - q.pop("ts", now), 1)
        peers[ip] = q
    return {"now": int(now), "clients": clients, "peers": peers}


def parse_proof_name(name):
    """sameuserproof-<port>-<token> basename -> (port, token) or None."""
    parts = str(name).split("-", 2)
    if len(parts) == 3 and parts[0] == "sameuserproof" and parts[1].isdigit() and parts[2]:
        return int(parts[1]), parts[2]
    return None


async def _zsh_proof_path():
    """First sameuserproof path or None — listed via zsh, NOT a python glob: on a Mac
    zsh (not python) holds the Full Disk Access grant, and a launchd agent
    globbing ~/Library/Group Containers directly wedges on a TCC prompt. That took the
    whole server down on 08-26 (startup blocked before serving).
    Absent zsh (Linux/Docker — no TCC in there; access to a bind-mounted proof dir is
    decided host-side) it falls back to a python glob; on timeout it returns None."""
    try:
        proc = await asyncio.create_subprocess_exec(
            "/bin/zsh", "-c", "print -l " + TS_PROOF_GLOB.replace(" ", "\\ ") + "(N)",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=5)
    except OSError:
        hits = sorted(globmod.glob(TS_PROOF_GLOB))
        return hits[0] if hits else None
    except asyncio.TimeoutError:
        return None
    lines = out.decode("utf-8", "replace").splitlines()
    return lines[0].strip() if lines and lines[0].strip() else None


def net_deltas(prev, cur, dt_s, floor_bytes=NET_FLOOR_BYTES):
    """Per-peer byte deltas between two parse_ts_peers snapshots -> "net" records. Skips
    peers with no baseline, below-floor movement, or a negative delta (tailscaled restart).
    tx is bytes sent TO the peer from this node — for a media server, that IS delivery."""
    recs = []
    if dt_s <= 0:
        return recs
    for name, p in sorted(cur.items()):
        q = prev.get(name)
        if q is None:
            continue
        dtx, drx = p["tx"] - q["tx"], p["rx"] - q["rx"]
        if dtx < 0 or drx < 0:
            continue
        if dtx < floor_bytes and drx < floor_bytes:
            continue
        recs.append({"type": "net", "peer": name[:64], "txB": dtx, "rxB": drx,
                     "txBps": round(dtx / dt_s, 1), "rxBps": round(drx / dt_s, 1),
                     "dtS": round(dt_s, 1)})
    return recs


def parse_ts_peers(text):
    """`tailscale status --json` -> {hostname: {ips, tx, rx, direct, curAddr, relay,
    online, active}}. CurAddr non-empty = a direct WireGuard path is in use; empty while
    Active = traffic is riding the DERP relay named in Relay."""
    peers = json.loads(text).get("Peer") or {}
    out = {}
    for p in peers.values():
        name = str(p.get("HostName") or "?")
        cur = str(p.get("CurAddr") or "")
        out[name] = {"ips": [str(x) for x in (p.get("TailscaleIPs") or [])],
                     "tx": int(p.get("TxBytes") or 0), "rx": int(p.get("RxBytes") or 0),
                     "direct": bool(cur), "curAddr": cur,
                     "relay": str(p.get("Relay") or ""),
                     "online": bool(p.get("Online")), "active": bool(p.get("Active"))}
    return out


def peer_rates(prev, cur, dt_s, now):
    """Per-tailnet-IP delivery view for /live.json: {ip: {host, txBps, rxBps, direct,
    curAddr, relay, online, active, ts}}. Unlike net_deltas there is no byte floor —
    every peer with a baseline is listed, zero rates included, because the dashboard
    wants the PATH (direct vs relay) even while nothing is flowing. A counter that went
    backwards (tailscaled restart) skips this pass."""
    out = {}
    if dt_s <= 0:
        return out
    for name, p in cur.items():
        q = prev.get(name)
        if q is None:
            continue
        dtx, drx = p["tx"] - q["tx"], p["rx"] - q["rx"]
        if dtx < 0 or drx < 0:
            continue
        row = {"host": name[:64], "txBps": round(dtx / dt_s, 1), "rxBps": round(drx / dt_s, 1),
               "direct": p["direct"], "curAddr": p["curAddr"], "relay": p["relay"],
               "online": p["online"], "active": p["active"], "ts": now}
        for ip in p["ips"]:
            out[ip] = row
    return out


async def net_sample_once(state, run_status, path, now=None, live=None):
    """One sampler pass: snapshot counters via run_status (injected for tests), emit
    deltas against the baseline in `state`, roll the baseline. Returns rows written.
    Given `live` (the /live.json state) it also refreshes live["peers"] — per-tailnet-IP
    rates + path for the dashboard decoration."""
    now = time.time() if now is None else now
    cur = parse_ts_peers(await run_status())
    prev, prev_t = state.get("prev"), state.get("prev_t", 0.0)
    written = 0
    if prev is not None and now - prev_t <= NET_BASELINE_MAX_S:
        for rec in net_deltas(prev, cur, now - prev_t):
            rec["sv_ts"] = int(now)
            append_telemetry(path, rec)
            written += 1
        if live is not None:
            live["peers"] = peer_rates(prev, cur, now - prev_t, now)
    state["prev"], state["prev_t"] = cur, now
    return written


def sticker_ok(e, emote_names=(), reaction_set=()):
    """Only what the sticker tray can produce: a 7TV name, a reactionSet entry, an emoticon
    glyph. A looser "looks like emoji" test let free text be pinned over everyone's movie.
    No length cap: those lists already bound it, and 7TV names run to 100 characters (a cap
    of 64 refused the live set's two campfire emotes as "Can't stick that")."""
    if not isinstance(e, str) or not e:
        return False
    return e in EMOTICON_GLYPHS or e in reaction_set or e in emote_names


def snap_scale(s):
    """Client scale -> the 0.25 grid in [STICKER_S_MIN, STICKER_S_MAX]; None if not a number."""
    try:
        v = float(s)
    except (TypeError, ValueError, OverflowError):
        return None
    if v != v or v in (float("inf"), float("-inf")):
        return None
    v = round(v / STICKER_S_STEP) * STICKER_S_STEP
    return min(STICKER_S_MAX, max(STICKER_S_MIN, v))


def clamp01(v):
    try:
        v = float(v)
    except (TypeError, ValueError, OverflowError):
        return 0.5
    if v != v:
        return 0.5
    return min(1.0, max(0.0, v))


def prune_stickers(board, now, ttl=STICKER_TTL_S):
    """Drops expired stickers in place; board is oldest first."""
    board[:] = [st for st in board if now - st["t"] < ttl]
    return board


def plan_sticker(board, user, cost, budget=STICKER_BUDGET, floor=STICKER_FLOOR):
    """Where a new sticker of `cost` fits on a live `board` (oldest first) -> (ok, evict_ids).

    Full board: the dropper's own stickers go first (oldest first), then other people's,
    oldest first -- except each other person's NEWEST stickers up to `floor` area, which are
    protected, so nobody can wipe everyone else. Nothing is evicted unless the drop fits."""
    eps = 1e-9
    used = sum(st["cost"] for st in board)
    need = used + cost - budget
    if need <= eps:
        return True, []
    protected, kept = set(), {}
    for st in reversed(board):                       # newest first
        u = st["user"]
        if u == user:
            continue
        if kept.get(u, 0.0) + st["cost"] <= floor + eps:
            kept[u] = kept.get(u, 0.0) + st["cost"]
            protected.add(st["id"])
    order = [st for st in board if st["user"] == user] + \
            [st for st in board if st["user"] != user and st["id"] not in protected]
    evict = []
    for st in order:
        if need <= eps:
            break
        evict.append(st["id"])
        need -= st["cost"]
    if need > eps:
        return False, []
    return True, evict


def sticker_gate(rate, now):
    """Per-user cooldown check -> 0 if a drop may go ahead, else ms until it may. `rate` is
    {"times": [drop times], "until": cooldown end}; a refused attempt past the limit starts
    the cooldown. Only sticker_note() records a drop (a "screen full" refusal is free)."""
    if now < rate["until"]:
        return int((rate["until"] - now) * 1000) + 1
    rate["times"] = [t for t in rate["times"] if now - t < STICKER_RATE_WIN_S]
    if len(rate["times"]) >= STICKER_RATE_N:
        rate["until"] = now + STICKER_COOLDOWN_S
        rate["times"] = []
        return int(STICKER_COOLDOWN_S * 1000)
    return 0


def sticker_note(rate, now):
    rate["times"].append(now)


def sticker_wire(st, now, ttl=STICKER_TTL_S):
    return {"id": st["id"], "e": st["e"], "x": st["x"], "y": st["y"], "s": st["s"],
            "user": st["user"], "nick": st["nick"], "color": st["color"],
            "ttl_ms": max(0, int((ttl - (now - st["t"])) * 1000))}


def toggle_reaction(reactions, emoji, user):
    """Toggle `user` in reactions[emoji] (dict[str, set]); empty sets are removed. Returns reactions."""
    users = reactions.setdefault(emoji, set())
    if user in users:
        users.discard(user)
        if not users:
            reactions.pop(emoji, None)
    else:
        users.add(user)
    return reactions


def hist_wire(entry):
    """History entry -> JSON-safe dict (reaction sets -> sorted lists)."""
    return {"id": entry["id"], "user": entry["user"], "text": entry["text"],
            "nick": entry.get("nick", ""), "pos": entry.get("pos"),
            "item": entry.get("item", ""), "color": entry.get("color", ""),
            "replyTo": entry.get("replyTo"),
            "ts": entry["ts"],
            "reactions": {e: sorted(u) for e, u in entry["reactions"].items()}}


SUB_OFFSET_MAX_S = 300          # jellyfin-web's slider as the overlay widens it (chat-overlay.js SUB_OFFSET_MAX)
SUB_OFFSETS_MAX = 32            # items a room remembers an offset for
TIMELINE_FRAMES = ("tl-load", "tl-cmd", "tl-ready", "tl-wait", "tl-ended", "tl-player", "tl-shows")


def now_ms():
    """Wall-clock ms: the timeline's `at`/`now` and the `clock` frame's `s` (one clock for all)."""
    return int(time.time() * 1000)


def sub_offset(x):
    """A subtitle offset from a frame -> seconds within ±SUB_OFFSET_MAX_S to 0.01 s, or None."""
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return None
    try:
        v = float(x)
    except OverflowError:                     # an int past float's range
        return None
    if v != v or v in (float("inf"), float("-inf")):
        return None
    return round(max(-SUB_OFFSET_MAX_S, min(SUB_OFFSET_MAX_S, v)), 2) + 0.0   # (+ 0.0: never -0.0)


def _display_name(rec):
    """Per-client record -> shown name (nickname if set, else pinned username)."""
    return (rec.get("nick") or "").strip() or rec.get("user")


class Room:
    def __init__(self, history):
        self.clients = {}              # ws -> {"user": str, "nick": str}
        self.history = deque(maxlen=int(history))
        self.typing = set()            # ws currently composing
        self._seq = 0
        # call id -> {ws, user, nick, cam, mic, grace, timer}. One entry per tab (a user with
        # two tabs is two peers); ws is None while the member is in grace.
        self.call = {}
        self.call_mode = None      # None (no call) | 'mesh' | 'sfu', decided by the first join
        self.photos = {}           # open photo request id -> {from, to, t, seq, bytes} (_photo_frame)
        # pure call (spec 2026-10-10 §2): the WHOLE call's screen mode -- anyone in the call turns it
        # on or off for everyone; who did it last and whether that paused the movie, for the notice
        self.call_pure = False
        self.call_pure_by = ""
        self.call_pure_paused = False
        self.group = ""                # set by Hub.room(); call telemetry is keyed by it
        self.expire = None             # TimerHandle while empty: wipes the room (Hub._arm_expire)
        self.stickers = []             # live stickers, oldest first (see plan_sticker)
        self.suboffsets = {}           # item id -> subtitle offset (s), one for the room; oldest first
        self.timeline = None           # timeline.Timeline for a party room (`room:` id), else None
        # a party room's name ({name, by, created}): a NAMED room is kept until someone deletes it (the
        # homepage lists it); an unnamed one (Watch together's) goes after roomGraceMin empty
        self.meta = {}
        self.active_at = time.time()   # last join/leave/play/chat: the homepage sorts by it
        self._sticker_seq = 0
        # call-joins one at a time: a first join awaits LiveKit's health check, and joins racing
        # through that await all passed the member limit
        self.join_lock = asyncio.Lock()

    def end_call(self):
        """The last member left: the next call starts fresh (mode decided again, not pure)."""
        self.call_mode = None
        self.call_pure, self.call_pure_by, self.call_pure_paused = False, "", False

    def next_id(self):
        self._seq += 1
        return str(self._seq)

    def find(self, mid):
        """History entry with this id, or None once it has aged out of the buffer."""
        return next((e for e in self.history if e["id"] == mid), None)


def _restore_entry(e):
    """history.json entry -> in-memory entry (reaction lists -> sets), or None if malformed."""
    if not isinstance(e, dict) or not isinstance(e.get("id"), str) or not isinstance(e.get("text"), str):
        return None
    reacts = e.get("reactions") if isinstance(e.get("reactions"), dict) else {}
    return {"id": e["id"], "user": str(e.get("user") or "guest"), "text": e["text"],
            "nick": str(e.get("nick") or ""), "pos": e.get("pos"), "item": str(e.get("item") or ""),
            "color": str(e.get("color") or ""),
            "replyTo": e.get("replyTo") if isinstance(e.get("replyTo"), dict) else None,
            "ts": int(e.get("ts") or 0),
            "reactions": {str(k): set(map(str, v)) for k, v in reacts.items() if isinstance(v, list) and v}}


class HistoryStore:
    """history.json = {group: {"seq": n, "entries": [hist_wire(e), ...]}}; path None = memory only.
    seq is kept so ids keep counting up: a reply quote or reaction held by a client never
    points at a different message after a restart."""
    def __init__(self, path):
        self.path = path
        self._warned = False

    def load(self):
        if not self.path:
            return {}
        try:
            with open(self.path, encoding="utf-8") as f:
                data = json.load(f)
        except FileNotFoundError:
            return {}
        except Exception as e:
            log.warning("history.json unreadable (%s); starting with empty chat", e)
            return {}
        return data if isinstance(data, dict) else {}

    def write(self, rooms):
        if not self.path:
            return
        data = {}
        for g, r in rooms.items():
            tl = getattr(r, "timeline", None)
            tl = tl.to_json(now_ms()) if tl is not None else None
            meta = getattr(r, "meta", None) or {}
            if r.history or tl or meta.get("name"):
                data[g] = {"seq": r._seq, "entries": [hist_wire(e) for e in r.history]}
                if tl:
                    data[g]["timeline"] = tl
                if meta.get("name"):
                    data[g]["meta"] = meta
                    data[g]["active"] = getattr(r, "active_at", 0)
        tmp = self.path + ".tmp"
        try:
            # backslashreplace: a lone surrogate (UTF-8 can't encode one) is written as its JSON
            # escape and loads back as the same string; it used to fail every write, all rooms'
            with open(tmp, "w", encoding="utf-8", errors="backslashreplace") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, self.path)
            self._warned = False
        except (OSError, ValueError) as e:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            if not self._warned:
                log.warning("cannot write %s (%s); chat history will not survive a restart", self.path, e)
                self._warned = True


class Outbox:
    """One chat socket's outgoing frames, sent in order by their own task. A receiver that reads
    slowly (a call photo on a thin link) or not at all (a frozen tab, a wedged proxy) used to park
    the SENDER's read loop inside send_str, and with it every broadcast to the rest of the room.
    Now only this queue waits. Past OUTBOX_MAX_BYTES queued, or a frame not taken in
    OUTBOX_SEND_TIMEOUT_S, the socket is aborted -- abort, not close: close() waits for a write
    buffer that will never drain -- and its handler cleans up as for any other disconnect."""

    def __init__(self, ws, abort, label=""):
        self.ws, self._abort, self.label = ws, abort, label
        self.q = deque()
        self.size = 0                  # chars queued (frames are ASCII JSON: about bytes)
        self.dead = False
        self._wake = asyncio.Event()
        self.task = asyncio.create_task(self._run())

    def put(self, data):
        if self.dead:
            return
        self.size += len(data)
        if self.size > OUTBOX_MAX_BYTES:
            self.kill("its send queue passed %d" % OUTBOX_MAX_BYTES)
            return
        self.q.append(data)
        self._wake.set()

    async def _run(self):
        while not self.dead:
            if not self.q:
                self._wake.clear()
                await self._wake.wait()
                continue
            data = self.q.popleft()
            try:
                await asyncio.wait_for(self.ws.send_str(data), OUTBOX_SEND_TIMEOUT_S)
            except asyncio.TimeoutError:
                self.kill("a frame waited %d s to be taken" % OUTBOX_SEND_TIMEOUT_S)
                return
            except Exception:
                self.kill("")              # already closing: its handler is on the way out
                return
            self.size -= len(data)

    def kill(self, why):
        if self.dead:
            return
        self.dead = True
        self.q.clear()
        self.size = 0
        if why:
            log.info("dropping a chat socket (%s): %s", self.label, why)
        try:
            self._abort()
        except Exception:
            pass

    def close(self):
        self.dead = True
        self.q.clear()
        self.task.cancel()

    async def flush(self, timeout):
        """Wait (up to timeout s) until everything queued has been sent (size counts a frame until
        its send returns)."""
        end = time.monotonic() + timeout
        while self.size > 0 and not self.dead and time.monotonic() < end:
            await asyncio.sleep(0.02)


def _b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def livekit_token(key, secret, identity, name, room, ttl=None, now=None):
    """A LiveKit access token (HS256 JWT): join `room` as `identity`, publish + subscribe."""
    ttl = SFU_TOKEN_TTL_S if ttl is None else ttl
    now = int(time.time() if now is None else now)
    head = _b64u(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    body = _b64u(json.dumps({"iss": key, "sub": identity, "name": name, "nbf": now - 10, "exp": now + ttl,
                             "video": {"room": room, "roomJoin": True, "canPublish": True,
                                       "canSubscribe": True}}, separators=(",", ":")).encode())
    signing = head + "." + body
    return signing + "." + _b64u(hmac.new(secret.encode(), signing.encode(), hashlib.sha256).digest())


class Sfu:
    """The LiveKit server on the host: is it usable, and join tokens for it."""
    def __init__(self, url=LIVEKIT_URL, key=LIVEKIT_KEY, secret=LIVEKIT_SECRET, health=None):
        self.url, self.key, self.secret = url.rstrip("/"), key, secret
        self._health = health            # tests inject an async () -> bool

    @property
    def configured(self):
        return bool(self.url and self.key and self.secret)

    async def healthy(self):
        if not self.configured:
            return False
        if self._health is not None:
            return await self._health()
        try:
            timeout = aiohttp.ClientTimeout(total=SFU_HEALTH_TIMEOUT_S)
            async with aiohttp.ClientSession(timeout=timeout) as s:
                async with s.get(self.url + "/") as r:
                    return r.status == 200
        except Exception:
            return False

    def token(self, identity, name, room):
        return livekit_token(self.key, self.secret, identity, name, room)


class Hub:
    """Transport-agnostic room routing. `config` is the live config dict (read each use)."""
    def __init__(self, config, profiles=None, calllog=None, sfu=None, history=None, identify=None):
        self.config = config
        self.rooms = {}
        self.history = history if history is not None else HistoryStore(None)
        self._save_timer = None
        self._profile_timer = None
        self.outboxes = {}               # ws -> Outbox, for every chat socket past its hello
        # async token -> the Jellyfin account's name ("" = not a user's token, None = Jellyfin
        # can't be asked now). None: the hello's own user name is trusted (tests; JELLYFIN_AUTH off).
        self.identify = identify
        self._id_cache = {}              # sha256(token) -> (name, expires)
        self._refused_logged = {}        # (ip, reason) -> when a refused hello was last logged
        self.sfu = sfu                   # Sfu, or None: calls are always the mesh
        # Call sessions/stats/events for the admin page (calltel.py); a throwaway in tests.
        self.calllog = calllog if calllog is not None else calltel.CallLog(None)
        # Nickname + color, persisted. Replaces the old process-lifetime `nicks` dict: a
        # deploy kickstarts the agent, and losing everyone's identity on every ship was the
        # whole reason this exists.
        self.profiles = profiles if profiles is not None else profilesmod.ProfileStore(None)
        self._profile_warned_unpersisted = False  # mirrors config_state.warned_unpersisted below
        self.emotes = None               # EmoteCache (set by make_app): sticker names are checked against it
        self.build = ""                  # web_build() of the files served (create_app): tabs on older code offer a reload
        self.sticker_rate = {}           # user -> sticker_gate state; per USER so extra tabs don't help
        self.deleted = {}                # party room group -> monotonic time its "deleted" stands until
        self._bg = set()                 # background tasks (let_go), held so they aren't collected

    def _note_profile_persist(self):
        """Warn once on the transition into a failing profiles.json -- not on every nick/color
        write, or an unwritable path floods the log. Mirrors refresh_emotes' use of
        config_state["warned_unpersisted"]. This failure is otherwise silent: each browser
        re-seeds nick/color from localStorage on every hello, so a single-device session looks
        and survives restarts fine either way -- the only real symptom is that cross-device
        sync, the entire point of profiles.json, never happens."""
        if self.profiles.last_error:
            if not self._profile_warned_unpersisted:
                log.warning("cannot persist profiles (%s); nickname/color changes will not "
                            "survive a restart or sync to other devices", self.profiles.last_error)
                self._profile_warned_unpersisted = True
        else:
            self._profile_warned_unpersisted = False

    def save_profiles(self):
        """profiles.json once a burst of /nick, /color and hello seeds has settled: each used to
        rewrite the whole file synchronously on the event loop, as fast as frames arrived."""
        if self._profile_timer is None:
            self._profile_timer = asyncio.get_running_loop().call_later(PROFILE_SAVE_DELAY_S,
                                                                        self.flush_profiles)

    def flush_profiles(self):
        if self._profile_timer is not None:
            self._profile_timer.cancel()
            self._profile_timer = None
        self.profiles.save()
        self._note_profile_persist()

    def _log_refusal(self, reason, group, ip):
        """Once a minute per address and reason: a tab still running an overlay from before
        identity checks retries every couple of seconds until it is reloaded."""
        now, key = time.monotonic(), (ip, reason)
        if now - self._refused_logged.get(key, -1e9) < 60:
            return
        if len(self._refused_logged) > 256:
            self._refused_logged.clear()
        self._refused_logged[key] = now
        log.info("hello refused (%s) group=%s ip=%s", reason, group, ip)

    async def _whoami(self, token):
        """The Jellyfin account a hello's token belongs to (cached per token hash): its name, ""
        to refuse, or None when Jellyfin can't be asked -- never cached, so the next try asks."""
        if not isinstance(token, str) or not _TOKEN_RE.match(token):
            return ""
        now = time.monotonic()
        key = hashlib.sha256(token.encode("utf-8")).hexdigest()
        hit = self._id_cache.get(key)
        if hit is not None and hit[1] > now:
            return hit[0]
        name = await self.identify(token)
        if name is None:
            return None
        name = _clean_field(name, 64)
        self._id_cache.pop(key, None)
        if len(self._id_cache) >= IDENTITY_CACHE_MAX:
            for k in [k for k, v in self._id_cache.items() if v[1] <= now]:
                del self._id_cache[k]
            while len(self._id_cache) >= IDENTITY_CACHE_MAX:
                del self._id_cache[next(iter(self._id_cache))]       # the oldest entry
        self._id_cache[key] = (name, now + (IDENTITY_CACHE_OK_S if name else IDENTITY_CACHE_BAD_S))
        return name

    async def _send_profile(self, room, user):
        """Push the authoritative profile to every connection of `user` in this room, and
        re-sync their per-connection records so the roster and later messages agree."""
        prof = self.profiles.get(user)
        data = json.dumps({"type": "profile", "nick": prof["nick"], "color": prof["color"]})
        for ws, rec in list(room.clients.items()):
            if rec["user"] != user:
                continue
            rec["nick"] = prof["nick"]
            rec["color"] = prof["color"]
            await self._send(ws, data)

    # ---- chat history on disk (HistoryStore) and the empty-room wipe ----
    def restore_history(self):
        """Rooms from history.json, each armed to be wiped if nobody comes back to it."""
        for group, d in self.history.load().items():
            if not isinstance(d, dict) or not isinstance(d.get("entries"), list):
                continue
            r = self.room(str(group))
            for e in d["entries"]:
                ent = _restore_entry(e)
                if ent is not None:
                    r.history.append(ent)
            try:
                r._seq = max(int(d.get("seq") or 0), r._seq)
            except (TypeError, ValueError):
                pass
            if r.timeline is not None and d.get("timeline"):
                r.timeline = tlmod.Timeline.from_json(d["timeline"])
            if tlmod.is_room(r.group):
                r.meta = room_meta(d.get("meta"))
                if isinstance(d.get("active"), (int, float)):
                    r.active_at = float(d["active"])
            self._arm_expire(r.group, r)         # (nobody's in a room just restored; a named one isn't armed)

    def save_history(self):
        if self._save_timer is None:
            self._save_timer = asyncio.get_running_loop().call_later(HISTORY_SAVE_DELAY_S, self.flush_history)

    def flush_history(self):
        if self._save_timer is not None:
            self._save_timer.cancel()
            self._save_timer = None
        self.history.write(self.rooms)

    def _arm_expire(self, group, room):
        if room.expire is not None:
            room.expire.cancel()
            room.expire = None
        if room.meta.get("name"):
            return                                   # a named party room stays until it's deleted
        def expire():
            room.expire = None
            if not room.clients and self.rooms.get(group) is room:
                self.rooms.pop(group, None)
                self.save_history()
        grace = ROOM_EMPTY_GRACE_S
        if tlmod.is_room(group):
            grace = 60 * self.config.get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])
        room.expire = asyncio.get_running_loop().call_later(grace, expire)

    async def _suboffset_frame(self, room, ws, user, m):
        """One subtitle offset per item for the whole room: kept (for a page that joins later) and sent
        to everyone, the sender too -- two people tuning at once both end on the server's last word."""
        item, s = m.get("item"), sub_offset(m.get("s"))
        if not (isinstance(item, str) and _ITEM_ID_RE.match(item)) or s is None:
            return
        room.suboffsets.pop(item, None)
        room.suboffsets[item] = s
        while len(room.suboffsets) > SUB_OFFSETS_MAX:
            room.suboffsets.pop(next(iter(room.suboffsets)))
        rec = room.clients.get(ws) or {}
        await self._broadcast(room, {"type": "suboffset", "item": item, "s": s, "user": user,
                                     "nick": _display_name(rec) if rec else user})

    async def _sticker_frame(self, room, ws, user, mtype, m):
        now = time.monotonic()
        prune_stickers(room.stickers, now)
        if mtype == "unsticker":
            sid = str(m.get("id") or "")
            st = next((x for x in room.stickers if x["id"] == sid), None)
            if st is not None and st["user"] == user:
                room.stickers.remove(st)
                await self._broadcast(room, {"type": "unsticker", "id": sid})
            return
        names = self.emotes.merged if self.emotes is not None else {}
        e = m.get("e")
        scale = snap_scale(m.get("s"))

        async def no(reason, retry_ms=0):
            await self._send(ws, json.dumps({"type": "sticker-no", "reason": reason,
                                                   "retry_ms": retry_ms}))
        if scale is None or not sticker_ok(e, names, self.config.get("reactionSet", [])):
            return await no("bad")
        rate = self.sticker_rate.setdefault(user, {"times": [], "until": 0.0})
        wait = sticker_gate(rate, now)
        if wait:
            return await no("cooldown", wait)
        ok, evict = plan_sticker(room.stickers, user, scale * scale)
        if not ok:
            return await no("full")
        sticker_note(rate, now)
        room.stickers = [x for x in room.stickers if x["id"] not in evict]
        room._sticker_seq += 1
        rec = room.clients.get(ws) or {}
        st = {"id": "s%d" % room._sticker_seq, "e": e, "x": clamp01(m.get("x")),
              "y": clamp01(m.get("y")), "s": scale, "cost": scale * scale, "user": user,
              "nick": rec.get("nick", ""), "color": rec.get("color", ""), "t": now}
        room.stickers.append(st)
        await self._broadcast(room, dict(sticker_wire(st, now), type="sticker", evicted=evict))

    def room(self, group):
        r = self.rooms.get(group)
        if r is None:
            r = self.rooms[group] = Room(self.config.get("historySize", 50))
            r.group = group
            if tlmod.is_room(group):
                r.timeline = tlmod.Timeline()
        return r

    # ---- party room timeline (timeline.py; spec 2026-10-30 §5) ----
    def _players(self, room):
        return {id(w) for w, rec in room.clients.items() if rec.get("player")}

    async def _send_timeline(self, room):
        room.active_at = time.time()
        self.save_history()          # a restart (deploy) mid-party keeps the place
        await self._broadcast(room, dict(room.timeline.wire(), type="timeline", now=now_ms()))

    async def _room_meta_frame(self, room, user, m):
        """room-meta: Edit room. Anyone in it renames it (a name keeps it until it's deleted; no name
        makes it a passing one again, wiped once empty for roomGraceMin, and open to anyone). Only its
        creator changes who may join (access, allowed); anyone no longer allowed is let go."""
        if room.timeline is None:
            return
        old = dict(room.meta)
        meta = dict(room.meta)
        if "name" in m:
            meta["name"] = room_name(m.get("name"))
        creator = meta.get("by") or user
        if "access" in m and user == creator:
            if m.get("access") == "list":
                meta["access"], meta["allowed"] = "list", room_allowed(m.get("allowed"))
            else:
                meta.pop("access", None)
                meta.pop("allowed", None)
        meta = room_meta(dict(meta, by=creator, created=meta.get("created") or int(time.time())))
        if meta == old:
            return
        room.meta = meta
        self.save_history()
        await self._broadcast(room, {"type": "room-meta", "meta": room.meta, "user": user})
        for ws, rec in list(room.clients.items()):
            if not room_lets_in(room, rec["user"]):
                self.let_go(ws, {"type": "error", "reason": "not-invited", "by": meta.get("by", ""), "name": meta.get("name", "")})

    def let_go(self, ws, frame):
        """Send one last frame, then close the socket: in a task of its own, so whoever caused it (an
        editor's read loop, an HTTP handler) isn't held while the frame drains (review R6)."""
        box = self.outboxes.get(ws)
        if box is not None:
            box.put(json.dumps(frame))
        async def close():
            if box is not None:
                await box.flush(1.0)
            try:
                await ws.close()
            except Exception:
                pass
        task = asyncio.create_task(close())
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    async def _timeline_frame(self, room, ws, user, mtype, m):
        tl = room.timeline
        rec = room.clients.get(ws)
        if tl is None or rec is None:
            return
        if mtype == "tl-player":
            # a page whose player gave up stops counting (like leaving), and counts again on Retry
            rec["player"] = m.get("on") is True
            if not rec["player"] and tl.leave(now_ms(), self._players(room), id(ws)):
                await self._send_timeline(room)
            return
        if mtype == "tl-shows":
            # the room's shows aren't playback: any member edits them, a page whose player failed too
            # (review R2: a non-player's edits were dropped, so Edit room half-saved)
            if tl.shows_edit(m.get("op"), m.get("series"), m.get("next"), m.get("index"), user, m.get("shows")):
                await self._send_timeline(room)
            return
        if not rec.get("player"):
            return
        now, players, who, rev = now_ms(), self._players(room), (user, _display_name(rec)), m.get("rev")
        if mtype == "tl-load":
            changed = tl.load(now, players, who, m.get("item"), m.get("pos"), m.get("audio"), m.get("sub"),
                              m.get("queue"), m.get("play", True) is not False)
        elif mtype == "tl-cmd":
            changed = tl.command(now, players, who, m.get("op"), m.get("pos"), rev)
        elif mtype == "tl-ready":
            changed = tl.mark_ready(now, players, id(ws), rev)
        elif mtype == "tl-wait":
            changed = tl.wait(now, players, id(ws), who, rev, m.get("on") is True)
        else:                                    # tl-ended
            changed = tl.ended(now, players, who, rev)
        if changed:
            await self._send_timeline(room)
        elif mtype in ("tl-load", "tl-cmd"):
            # dropped (stale seek, nothing to do): the sender gets the room's real state back
            await self._send(ws, json.dumps(dict(tl.wire(), type="timeline", now=now)))

    def _present(self, room):
        out, seen = [], set()
        for rec in room.clients.values():
            u = rec["user"]
            if u in seen:
                continue
            seen.add(u)
            out.append(_display_name(rec))
        return out

    # ---- voice/video call roster + signaling relay ----
    def _call_view(self, room):
        members = []
        for cid, m in room.call.items():
            rec = room.clients.get(m["ws"]) if m["ws"] is not None else None
            nick = rec["nick"] if rec is not None else m["nick"]
            members.append({"id": cid, "user": m["user"], "nick": nick,
                            "cam": m["cam"], "mic": m["mic"], "grace": m["grace"],
                            "photos": bool(m.get("photos"))})
        return {"members": members, "limit": self.config.get("callMaxMembers"),
                "mode": room.call_mode or "mesh",
                "pure": room.call_pure, "pureBy": room.call_pure_by, "purePaused": room.call_pure_paused,
                # routing is on here: clients warm the SDK on Join only then
                "sfu": bool(self.config.get("callSfu") and self.sfu is not None and self.sfu.configured)}

    async def _call_state(self, room):
        await self._broadcast(room, dict({"type": "call-state"}, **self._call_view(room)))

    @staticmethod
    def _call_owned(room, ws):
        return next((cid for cid, m in room.call.items() if m["ws"] is ws), None)

    @staticmethod
    def _call_peers(room, cid):
        return [c for c, x in room.call.items() if c != cid and not x["grace"]]

    async def _call_frame(self, room, ws, mtype, m, raw):
        rec = room.clients.get(ws)
        if rec is None:
            return
        mine = self._call_owned(room, ws)
        if mtype == "rtc":
            if len(raw.encode("utf-8")) > RTC_MAX_BYTES or m.get("kind") not in RTC_KINDS:
                return
            to = room.call.get(m.get("to")) if isinstance(m.get("to"), str) else None
            if mine is None or to is None or to["grace"] or m.get("to") == mine:
                return
            await self._send(to["ws"], json.dumps(
                {"type": "rtc", "from": mine, "kind": m["kind"], "data": m.get("data")}))
            return
        if mtype == "call-leave":
            if mine is not None:
                gone = room.call.pop(mine, None)
                if not room.call:
                    room.end_call()
                self.calllog.left(room.group, gone["user"] if gone else rec["user"], len(room.call))
                await self._call_state(room)
            return
        if mtype == "call-sfu-fail":
            # A member can't use the SFU (media unreachable, SDK failed, LiveKit gone): the whole
            # room moves to the mesh -- one person who can't reach it is enough, it's their path.
            if mine is not None and room.call_mode == "sfu":
                await self._call_fallback(room, rec["user"], m.get("reason"))
            return
        if mtype == "call-pure":
            # pure call on/off for everyone in the call (only a member may switch it); paused =
            # whether the switcher's page paused the group's playback (said in everyone's notice)
            on = bool(m.get("on"))
            if mine is not None and on != room.call_pure:
                room.call_pure, room.call_pure_by = on, _display_name(rec)
                room.call_pure_paused = on and bool(m.get("paused"))
                await self._call_state(room)
            return
        if mtype == "call-media":
            if mine is not None:
                room.call[mine]["cam"], room.call[mine]["mic"] = bool(m.get("cam")), bool(m.get("mic"))
                if "photos" in m:                    # older clients never send it: they stay off
                    room.call[mine]["photos"] = bool(m.get("photos"))
                self.calllog.media(room.group, room.call[mine]["user"], room.call[mine]["cam"], room.call[mine]["mic"])
                await self._call_state(room)
            return
        if mtype == "call-join":
            async with room.join_lock:
                await self._call_join(room, ws, m)

    async def _call_join(self, room, ws, m):
        """call-join {id, cam?, mic?}, under room.join_lock."""
        rec = room.clients.get(ws)
        if rec is None:
            return
        mine = self._call_owned(room, ws)
        cid = m.get("id")
        if not isinstance(cid, str) or not CALL_ID_RE.match(cid):
            await self._send(ws, json.dumps({"type": "call-error", "reason": "bad-id"}))
            return
        if mine == cid:                                      # already in with this id
            # A routed member asking again (its LiveKit connection was lost): if LiveKit itself is
            # gone, move the room to the mesh now instead of letting everyone time out.
            if room.call_mode == "sfu" and m.get("mode") == "sfu" and not await self.sfu.healthy():
                await self._call_fallback(room, rec["user"], "LiveKit unreachable")
            await self._send(ws, json.dumps(self._call_ok(room, cid, rec)))
            return
        existing = room.call.get(cid)
        if existing is not None and existing["user"] != rec["user"]:
            await self._send(ws, json.dumps({"type": "call-error", "reason": "id-taken"}))
            return
        if existing is None:
            limit = self.config.get("callMaxMembers")
            # grace members still count: their media may be flowing, the slot is theirs
            if limit is not None and len(room.call) - (1 if mine is not None else 0) >= limit:
                await self._send(ws, json.dumps({"type": "call-full", "limit": limit}))
                return
        switched = mine is not None
        # a resume into an empty call (the server restarted) brings the call's pure mode back
        if not room.call and m.get("mode") is not None and m.get("pure") is True:
            room.call_pure, room.call_pure_by, room.call_pure_paused = True, "", False
        if switched:                                         # this tab switched ids: one entry per tab
            room.call.pop(mine, None)
        fell_back = await self._call_pick_mode(room, m, rec["user"], existing is not None)
        cam, mic, photos = bool(m.get("cam")), bool(m.get("mic", True)), bool(m.get("photos"))
        if existing is not None:
            # Takeover by the same user (reconnect, in grace or with the old socket not yet
            # noticed dead): repoint in place, so roster order and the slot are kept.
            if existing["timer"] is not None:
                existing["timer"].cancel()
            existing.update(ws=ws, nick=rec["nick"], cam=cam, mic=mic, photos=photos, grace=False, timer=None)
            self.calllog.reconnected(room.group, rec["user"])      # a reconnect, not a join
        else:
            room.call[cid] = {"ws": ws, "user": rec["user"], "nick": rec["nick"], "cam": cam,
                              "mic": mic, "photos": photos, "grace": False, "timer": None}
            if switched:
                self.calllog.reconnected(room.group, rec["user"])
            else:
                self.calllog.joined(room.group, rec["user"], cam, mic, len(room.call))
        await self._send(ws, json.dumps(self._call_ok(room, cid, rec)))
        await self._call_state(room)
        if fell_back:
            self.calllog.client_event(None, room.group, rec["user"],
                                      {"ev": "sfu-fallback", "detail": "joined without SFU support"})

    @staticmethod
    def _photos_all_on(room):
        return len(room.call) >= 2 and all(e.get("photos") for e in room.call.values())

    async def _photo_frame(self, room, ws, mtype, m):
        """Call photos. call-photo-req {to, rid} from the photographer: forwarded to the subject
        (with the photographer's server-stamped name) only when both are in the call, the subject
        isn't in grace and EVERYONE in the call has photos on, within a per-photographer rate;
        else call-photo-no back. The subject answers with call-photo-part {rid, seq, data}... and
        call-photo-end {rid, w, h}, or call-photo-no {rid, reason}: relayed only for a request
        this server forwarded, from its subject, in sequence and size-capped, to the requester.
        p2p (both on current code, mesh): the requester's req says it takes the bytes on the pair's
        own data channel; the subject then sends them there and only call-photo-end {p2p} here."""
        mine = self._call_owned(room, ws)
        rid = m.get("rid")
        if mine is None or not isinstance(rid, str) or not PHOTO_RID_RE.match(rid):
            return
        now = time.monotonic()
        for old in [r for r, p in room.photos.items() if now - p["t"] > PHOTO_TTL_S]:
            room.photos.pop(old, None)
        if mtype == "call-photo-req":
            to = m.get("to") if isinstance(m.get("to"), str) else ""
            me, target = room.call[mine], room.call.get(to)
            reason = None
            if target is None or to == mine or target["grace"]:
                reason = "gone"
            elif not self._photos_all_on(room):
                reason = "not-everyone"
            elif (rid in room.photos or now - me.get("photo_t", -1e9) < PHOTO_EVERY_S
                  or sum(1 for p in room.photos.values() if p["from"] == mine) >= PHOTO_OPEN_MAX):
                reason = "slow-down"
            if reason is not None:
                await self._send(ws, json.dumps({"type": "call-photo-no", "from": to, "rid": rid, "reason": reason}))
                return
            me["photo_t"] = now
            room.photos[rid] = {"from": mine, "to": to, "t": now, "seq": 0, "bytes": 0}
            rec = room.clients.get(ws) or {}
            fwd = {"type": "call-photo-req", "from": mine, "rid": rid, "user": me["user"],
                   "nick": rec.get("nick") or me.get("nick") or ""}
            if m.get("p2p") is True:          # the requester takes the bytes on the pair's photo channel
                fwd["p2p"] = True
            await self._send(target["ws"], json.dumps(fwd))
            return
        p = room.photos.get(rid)
        if p is None or p["to"] != mine:
            return
        req = room.call.get(p["from"])
        if req is None or req["ws"] is None:              # the photographer left or dropped
            room.photos.pop(rid, None)
            return
        if mtype == "call-photo-part":
            data, seq = m.get("data"), m.get("seq")
            if (type(seq) is not int or seq != p["seq"] or not isinstance(data, str)
                    or len(data) > PHOTO_PART_MAX or p["bytes"] + len(data) > PHOTO_TOTAL_MAX
                    or not PHOTO_B64_RE.match(data)):
                room.photos.pop(rid, None)
                await self._send(req["ws"], json.dumps({"type": "call-photo-no", "from": mine, "rid": rid, "reason": "garbled"}))
                return
            p["seq"] += 1
            p["bytes"] += len(data)
            p["t"] = now                                  # a slow uplink keeps it open while it moves
            await self._send(req["ws"], json.dumps({"type": "call-photo-part", "from": mine, "rid": rid,
                                                          "seq": seq, "data": data}))
            return
        room.photos.pop(rid, None)
        if mtype == "call-photo-end":
            dim = lambda v: v if type(v) is int and 0 < v <= 20000 else 0
            out = {"type": "call-photo-end", "from": mine, "rid": rid, "w": dim(m.get("w")), "h": dim(m.get("h"))}
            if m.get("p2p") is True:          # the bytes went peer to peer: this only closes the request
                out["p2p"] = True
        else:
            out = {"type": "call-photo-no", "from": mine, "rid": rid, "reason": _clean_field(m.get("reason"), 40) or "declined"}
        await self._send(req["ws"], json.dumps(out))

    def _call_ok(self, room, cid, rec):
        ok = {"type": "call-ok", "id": cid, "peers": self._call_peers(room, cid),
              "mode": room.call_mode or "mesh"}
        if room.call_mode == "sfu":
            ok["sfu"] = {"path": SFU_PATH,
                         "token": self.sfu.token(cid, _display_name(rec), "wp-" + str(room.group))}
        return ok

    async def _call_pick_mode(self, room, m, user, takeover):
        """Set room.call_mode for a join. The FIRST member decides (SFU when switched on, set up,
        healthy and the client can do it; after a server restart the rejoining client's own
        mode is kept, so a room that already fell back stays on the mesh). A later member who
        can't do SFU moves the room to the mesh. Returns True when this join caused that."""
        can = m.get("sfu") is True
        if not room.call or room.call_mode is None:
            hint = m.get("mode")
            use = (can and hint != "mesh" and self.sfu is not None and bool(self.config.get("callSfu"))
                   and await self.sfu.healthy())
            # several first joins can race through the health check (everyone resuming after a
            # restart): the first to finish decides, the others follow it
            if room.call_mode is None:
                room.call_mode = "sfu" if use else "mesh"
            if room.call_mode == "sfu" and not can:
                room.call_mode = "mesh"
                return True
            return False
        if room.call_mode == "sfu" and not can and not takeover:
            room.call_mode = "mesh"
            return True
        return False

    async def _call_fallback(self, room, user, reason):
        room.call_mode = "mesh"
        self.calllog.client_event(None, room.group, user,
                                  {"ev": "sfu-fallback", "detail": str(reason or "client report")[:200]})
        await self._call_state(room)

    async def _call_disconnect(self, room, ws):
        """The chat socket went away. Media may still be flowing peer-to-peer, so the member
        keeps its slot (and counts toward the limit) for CALL_GRACE_S, awaiting a rejoin with
        the same id. A socket whose entry was already taken over owns nothing: no-op."""
        cid = self._call_owned(room, ws)
        if cid is None:
            return
        entry = room.call[cid]
        entry["ws"], entry["grace"] = None, True

        def expire():
            asyncio.ensure_future(self._call_expire(room, cid, entry))
        entry["timer"] = asyncio.get_running_loop().call_later(CALL_GRACE_S, expire)
        await self._call_state(room)

    async def _call_expire(self, room, cid, entry):
        if room.call.get(cid) is entry and entry["grace"]:
            room.call.pop(cid, None)
            if not room.call:
                room.end_call()
            self.calllog.left(room.group, entry["user"], len(room.call), dropped=True)
            await self._call_state(room)

    def _typing_payload(self, room):
        users = []
        for ws in room.typing:
            rec = room.clients.get(ws)
            if rec is not None:
                users.append({"user": rec["user"], "name": _display_name(rec)})
        return {"type": "typing", "users": users}

    async def _send(self, ws, data):
        """Queue one frame for `ws` on its Outbox: never waits for the receiver. A socket that
        can't take its frames is aborted there, and its own handler removes it from the room."""
        box = self.outboxes.get(ws)
        if box is not None:
            box.put(data)

    async def _broadcast(self, room, obj, exclude=None):
        data = json.dumps(obj)
        for ws in list(room.clients):
            if ws is not exclude:
                await self._send(ws, data)

    async def broadcast_all(self, obj):
        """Send to every client in every room. Used for emote-map invalidation, which is
        room-independent — unlike chat, which is always scoped to one room."""
        for room in list(self.rooms.values()):
            await self._broadcast(room, obj)

    def call_rosters(self):
        """{group: [{user, nick, cam, mic, grace}]} for rooms with a call (admin Calls section)."""
        out = {}
        for g, room in self.rooms.items():
            if room.call:
                out[g] = [{"user": m["user"], "nick": m["nick"], "cam": m["cam"], "mic": m["mic"],
                           "grace": m["grace"]} for m in room.call.values()]
        return out

    def latency_rows(self):
        """Per chat connection: {user, ip, rttMs, jitterMs, lastMs, n} (for /live.json)."""
        rows = []
        for room in self.rooms.values():
            for rec in room.clients.values():
                summ = rtt_summary(rec.get("lat", {}).get("rtts", ()))
                if summ:
                    rows.append(dict(summ, user=rec.get("user", ""), ip=rec.get("ip", "")))
        rows.sort(key=lambda r: (r["user"], r["ip"]))
        return rows

    async def _rtt_ping_loop(self, ws, lat):
        await asyncio.sleep(1)          # first number quickly, then every WS_RTT_PING_S
        while not ws.closed:
            try:
                await ws.ping(rtt_next_ping(lat, time.monotonic()))
            except Exception:           # socket went away between the check and the send
                return
            await asyncio.sleep(WS_RTT_PING_S)

    async def handle(self, ws, ip="", abort=None):
        """One chat socket, hello to goodbye. abort: drops the connection at once (the Outbox's
        last resort for a socket that stopped reading)."""
        group = user = None
        room = None
        lat = rtt_new()
        pinger = None
        try:
            first = await ws.receive()
            while first.type in (WSMsgType.PING, WSMsgType.PONG):   # autoping is off
                if first.type == WSMsgType.PING:
                    await ws.pong(first.data)
                first = await ws.receive()
            if first.type != WSMsgType.TEXT:
                return
            hello = json.loads(first.data)
            if isinstance(hello, dict):
                group = _clean_field(hello.get("groupId"), GROUP_ID_MAX)
            if not isinstance(hello, dict) or hello.get("type") != "hello" or not group:
                await ws.send_str(json.dumps({"type": "error", "reason": "bad-hello"}))
                return
            if self.identify is not None:
                # The page's own Jellyfin sign-in decides who this is; the hello's `user` is
                # only what the page believes (and anyone can type any name there).
                user = await self._whoami(hello.get("token"))
                if not user:
                    reason = "auth" if user == "" else "auth-unavailable"
                    self._log_refusal(reason, group, ip)
                    await ws.send_str(json.dumps({"type": "error", "reason": reason}))
                    return
            else:
                user = _clean_field(hello.get("user"), 64) or "guest"
            if tlmod.is_room(group):
                rid = group[len(tlmod.ROOM_PREFIX):]
                if not _ROOM_ID_RE.match(rid):              # (review R4: only ids the rest of the server takes)
                    await ws.send_str(json.dumps({"type": "error", "reason": "bad-hello"}))
                    return
                gone = self.deleted.get(group)
                if gone is not None and gone > time.monotonic():   # (review R5: a late reconnect brought it back)
                    await ws.send_str(json.dumps({"type": "error", "reason": "room-deleted"}))
                    return
            existing = self.rooms.get(group)
            if existing is not None and not room_lets_in(existing, user):
                self._log_refusal("not-invited", group, ip)
                await ws.send_str(json.dumps({"type": "error", "reason": "not-invited",
                                              "by": existing.meta.get("by", ""), "name": existing.meta.get("name", "")}))
                return
            prof = self.profiles.get(user)
            nick, color = prof["nick"], prof["color"]
            seed_nick = _clean_field(hello.get("nick"), 64)
            seed_color = _normalize_color(hello.get("color"))
            # One-time migration: a browser that still holds the old localStorage identity
            # hands it over the first time the server has nothing for this user. Decided
            # per FIELD via has(), not on whether nick/color is currently empty -- a
            # deliberate reset to "" must not look like "never set" and get re-adopted from
            # a stale seed (see profiles.has docstring).
            if not self.profiles.has(user, "nick") and seed_nick:
                nick = seed_nick
                self.profiles.set_nick(user, nick, save=False)
                self.save_profiles()
            if not self.profiles.has(user, "color") and seed_color:
                color = seed_color
                self.profiles.set_color(user, color, save=False)
                self.save_profiles()
            self.profiles.touch(user)
            room = self.room(group)
            if room.expire is not None:          # someone came back before the wipe
                room.expire.cancel()
                room.expire = None
            box = self.outboxes[ws] = Outbox(ws, abort or (lambda: None), "user=%s group=%s" % (user, group))
            # joined goes first on the queue: nothing may be sent to this socket before it
            # player: a party room page with a player (only those count for the timeline's waits)
            room.active_at = time.time()
            room.clients[ws] = {"user": user, "nick": nick, "color": color, "ip": ip, "lat": lat,
                                "player": hello.get("player") is True}
            box.put(json.dumps({
                "type": "joined", "room": group, "you": user,
                "nick": nick,
                "color": color,
                "history": [hist_wire(e) for e in room.history],
                "present": self._present(room),
                "reactionSet": list(self.config.get("reactionSet", [])),
                "emoteRev": self.config.get("emoteRev", 0),
                "build": self.build,
                "call": self._call_view(room),
                "stickers": [sticker_wire(st, time.monotonic())
                             for st in prune_stickers(room.stickers, time.monotonic())],
                "suboffsets": dict(room.suboffsets),
                "timeline": room.timeline.wire() if room.timeline is not None else None,
                "meta": dict(room.meta) if room.timeline is not None else None,
                "now": now_ms(),
            }))
            await self._broadcast(room, {"type": "present", "users": self._present(room)}, exclude=ws)
            log.info("join group=%s user=%s clients=%d", group, user, len(room.clients))
            pinger = asyncio.create_task(self._rtt_ping_loop(ws, lat))
            async for msg in ws:
                if msg.type == WSMsgType.PONG:
                    rtt_note_pong(lat, msg.data, time.monotonic())
                    continue
                if msg.type == WSMsgType.PING:
                    await ws.pong(msg.data)
                    continue
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    m = json.loads(msg.data)
                except Exception:
                    continue
                mtype = m.get("type")
                if mtype in ("sticker", "unsticker"):
                    await self._sticker_frame(room, ws, user, mtype, m)
                    continue
                if mtype == "react":
                    emoji = m.get("emoji")
                    mid = str(m.get("id") or "")
                    if emoji not in self.config.get("reactionSet", []):
                        continue
                    entry = room.find(mid)
                    if entry is None:
                        continue
                    toggle_reaction(entry["reactions"], emoji, user)
                    self.save_history()
                    await self._broadcast(room, {
                        "type": "react", "id": mid, "emoji": emoji,
                        "users": sorted(entry["reactions"].get(emoji, set())),
                    })
                    continue
                if mtype == "nick":
                    rec = room.clients.get(ws)
                    if rec is not None:
                        self.profiles.set_nick(user, _clean_field(m.get("nick"), 64), save=False)
                        self.save_profiles()
                        await self._send_profile(room, user)
                        await self._broadcast(room, {"type": "present", "users": self._present(room)})
                    continue
                if mtype == "color":
                    rec = room.clients.get(ws)
                    if rec is not None:
                        self.profiles.set_color(user, _normalize_color(m.get("color")), save=False)
                        self.save_profiles()
                        await self._send_profile(room, user)
                    continue
                if mtype == "typing":
                    if m.get("state"):
                        room.typing.add(ws)
                    else:
                        room.typing.discard(ws)
                    await self._broadcast(room, self._typing_payload(room))
                    continue
                if mtype in ("call-join", "call-leave", "call-media", "call-pure", "rtc", "call-sfu-fail"):
                    await self._call_frame(room, ws, mtype, m, msg.data)
                    continue
                if mtype in PHOTO_FRAMES:
                    await self._photo_frame(room, ws, mtype, m)
                    continue
                # Call telemetry: stored for the admin page, never relayed to anyone. Stats need
                # call membership; events don't (a join can fail before there is any).
                if mtype == "call-stats":
                    if self._call_owned(room, ws) is not None:
                        self.calllog.client_stats(id(ws), room.group, user, m.get("data"),
                                                  chat_rtt=rtt_summary(lat["rtts"]))
                    continue
                if mtype == "call-event":
                    self.calllog.client_event(id(ws), room.group, user, m.get("data"))
                    continue
                if mtype == "suboffset":
                    await self._suboffset_frame(room, ws, user, m)
                    continue
                if mtype == "clock":
                    c = m.get("c")
                    if isinstance(c, (int, float)) and not isinstance(c, bool):
                        await self._send(ws, json.dumps({"type": "clock", "c": c, "s": now_ms()}))
                    continue
                if mtype == "room-meta":
                    await self._room_meta_frame(room, user, m)
                    continue
                if mtype in TIMELINE_FRAMES:
                    await self._timeline_frame(room, ws, user, mtype, m)
                    continue
                if mtype != "msg":
                    continue
                text = _clean_text(m.get("text", "")).strip()[:2000]
                if not text:
                    continue
                # item is display-only and sanitized; pos is clamped. user, nick and color
                # are NEVER read from the payload -- identity stays pinned to the profile.
                item = _clean_field(m.get("item"), 120)
                rec = room.clients.get(ws) or {}
                entry = {"id": room.next_id(), "user": user, "text": text,
                         "nick": rec.get("nick", ""), "pos": _coerce_pos(m.get("pos")),
                         "item": item, "color": rec.get("color", ""),
                         "replyTo": reply_wire(room, m.get("replyTo")),
                         "ts": int(time.time()), "reactions": {}}
                room.history.append(entry)
                room.active_at = time.time()
                self.save_history()
                await self._broadcast(room, {"type": "msg", **hist_wire(entry)})
        except Exception as e:
            log.info("conn closed/err: %s", e)
        finally:
            if pinger is not None:
                pinger.cancel()
            box = self.outboxes.pop(ws, None)
            if box is not None:
                box.close()
            if room is not None and ws in room.clients:
                room.clients.pop(ws, None)
                room.active_at = time.time()
                room.typing.discard(ws)
                await self._broadcast(room, {"type": "present", "users": self._present(room)})
                await self._broadcast(room, self._typing_payload(room))
                log.info("leave group=%s user=%s clients=%d", group, user, len(room.clients))
            # After the socket has left room.clients, so the grace broadcast doesn't try it.
            if room is not None:
                await self._call_disconnect(room, ws)
            self.calllog.forget_socket(id(ws))
            if room is not None and room.timeline is not None and \
                    room.timeline.leave(now_ms(), self._players(room), id(ws)):
                await self._send_timeline(room)
            # The last one out: the room (and its chat) goes once it has stayed empty for
            # ROOM_EMPTY_GRACE_S. A reload, a reconnect or a restart comes back well inside it.
            if room is not None and not room.clients and self.rooms.get(group) is room:
                self._arm_expire(group, room)


# ---- HTTP routes ----
async def ws_handler(request):
    # autoping off so Hub.handle sees the pongs it times; it answers pings itself.
    ws = web.WebSocketResponse(heartbeat=20, autoping=False)
    await ws.prepare(request)
    # Same client-IP rule as /telemetry: tailscale serve puts the tailnet IP in XFF.
    ip = _CTRL_CHARS.sub("", str(request.headers.get("X-Forwarded-For")
                                 or request.remote or ""))[:64]

    def abort():
        t = request.transport
        if t is not None:
            t.abort()
    await request.app["hub"].handle(ws, ip=ip, abort=abort)
    return ws


async def _close_sockets(app):
    """Shutdown: close every open WebSocket now (1001 going away). Left open, each held the
    shutdown until its heartbeat gave up (~30 s); Docker SIGKILLs after 10 s, before the
    history/profile flushes in the cleanup contexts ran."""
    async def close(ws):
        try:
            await asyncio.wait_for(ws.close(code=aiohttp.WSCloseCode.GOING_AWAY,
                                            message=b"server shutdown"), 2)
        except Exception:
            pass
    socks = list(app["hub"].outboxes) + list(app["sfu_socks"])
    await asyncio.gather(*(close(ws) for ws in socks))


async def config_json(request):
    # no-cache: the overlay must always read the CURRENT config (set id, emoteRev, etc.).
    # CORS: the overlay runs on the Jellyfin origin and fetch()es this cross-origin — unlike
    # <script>/<img>/WebSocket, fetch() requires Access-Control-Allow-Origin. The endpoint is
    # public + cookie-less, so "*" is safe.
    pub = cfgmod.public_subset(request.app["config"])
    pub["liveAudio"] = bool(request.app["audio_cmd"])     # this server can play another track beside a copy
    pub["build"] = request.app["hub"].build
    return web.json_response(pub, headers={"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"})


async def emotes_json(request):
    """The resolved 7TV emote map. ETagged on the map hash so repeat page loads are a
    cheap 304 — the global set is ~1500 emotes. CORS "*" for the same reason as
    /config.json: the overlay fetch()es this from the Jellyfin origin."""
    cache = request.app["emotes"]
    # rev too: a restart bumps it with the map unchanged, and a hash-only ETag answered 304 --
    # the browser kept the old rev and refetched on every reconnect
    etag = '"%s-%d"' % (cache.hash, cache.rev)
    headers = {"ETag": etag, "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers=headers)
    resp = web.json_response(cache.snapshot(), headers=headers)
    resp.enable_compression()
    return resp


async def healthz(request):
    return web.Response(text="ok")


class AccessLog(AccessLogger):
    """aiohttp's access log minus the health checks that pass: the container's HEALTHCHECK and the
    ops probes were 92% of its lines (2026-10-21..28, 24k of 26k). A failing one is still logged."""

    def log(self, request, response, time):
        if request.path == "/healthz" and response.status == 200:
            return
        super().log(request, response, time)


# no-cache: the browser keeps a copy but revalidates each load (304 when unchanged), so a deploy
# reaches a viewer at their next load. ACAO: public files, fetch()able from the Jellyfin origin.
_OVERLAY_HEADERS = {"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}


# Everything the Jellyfin page loads from us, served from web/ at the same basename.
_WEB_ASSETS = ("chat-overlay.js", "chat-overlay.css", "stall-telemetry.js", "dash-live.js",
               "abr-lite.js", "call.js", "local-copy.js",
               # voice isolation (RNNoise; vendored, see web/rnnoise-NOTICE.txt)
               "rnnoise-worklet.js", "rnnoise.wasm", "rnnoise_simd.wasm",
               # calls routed through LiveKit (vendored SDK, loaded on Join; see web/livekit-NOTICE.txt)
               "livekit-client.umd.js", "livekit-NOTICE.txt",
               # the party room page (spec 2026-10-30); also served at /room/<id> (room_page)
               "room.html", "room.js", "room.css",
               # its player and subtitle renderers (vendored; see each *-NOTICE.txt)
               "hls.min.js", "hls-NOTICE.txt",
               "subtitles-octopus.js", "subtitles-octopus-worker.js", "subtitles-octopus-worker.wasm",
               "libass-default.woff2", "libass-wasm-NOTICE.txt",
               "libpgs.js", "libpgs.worker.js", "libpgs-NOTICE.txt",
               # the overlay's icon font, which jellyfin-web provides and the room page doesn't
               "material-icons.woff2", "material-icons-NOTICE.txt")
_ROOM_ID_RE = re.compile(r"^[a-z0-9]{6,32}$")


def room_name(v):
    return _clean_field(v, 60).strip() if isinstance(v, str) else ""


ROOM_ALLOWED_MAX = 50


def room_allowed(v):
    """Who may join an invite-only room: Jellyfin user names, cleaned, no repeats."""
    out = []
    for n in v if isinstance(v, list) else []:
        n = _clean_field(n, 64).strip() if isinstance(n, str) else ""
        if n and n not in out:
            out.append(n)
    return out[:ROOM_ALLOWED_MAX]


def room_meta(d):
    """A party room's {name, by, created, access, allowed}, each only when set. A name keeps the room
    until it's deleted; `by` (its creator) and who may join don't depend on it (review R1: clearing the
    name once dropped the creator and the guest list, so any guest could take an invite-only room).
    access "list": only `by` and the names in `allowed` may join (user 10-31); else anyone signed in."""
    if not isinstance(d, dict):
        return {}
    m, name, by, c = {}, room_name(d.get("name")), _clean_field(d.get("by"), 64), d.get("created")
    if name:
        m["name"] = name
    if by:
        m["by"] = by
        m["created"] = int(c) if isinstance(c, (int, float)) and not isinstance(c, bool) else 0
    if d.get("access") == "list":
        m["access"], m["allowed"] = "list", room_allowed(d.get("allowed"))
    return m


def room_lets_in(room, user):
    """Whether `user` may join this room: anyone, unless it's a named invite-only room (its creator
    and the names on its list)."""
    m = getattr(room, "meta", None) or {}
    return m.get("access") != "list" or user == m.get("by") or user in m.get("allowed", [])


_ROOM_ID_CHARS = "abcdefghijkmnpqrstuvwxyz23456789"      # room.js newRoomId's alphabet
ROOMS_MAX = 100                  # named (kept) rooms: history.json is rewritten whole at every save
ROOM_DELETED_HOLD_S = 600        # a deleted room's id is refused this long (a late reconnect would re-make it)


async def _rooms_user(request):
    """Who's asking the room list (X-Jellyfin-Token, the room page's own sign-in): their name, or an
    HTTP error. With Jellyfin sign-in checks off (tests), X-Watchparty-User is believed."""
    hub = request.app["hub"]
    if hub.identify is None:
        return _clean_field(request.headers.get("X-Watchparty-User"), 64) or "guest"
    name = await hub._whoami(request.headers.get("X-Jellyfin-Token", ""))
    if name is None:
        raise web.HTTPServiceUnavailable(text="can't reach Jellyfin to check the sign-in")
    if not name:
        raise web.HTTPUnauthorized(text="sign in")
    return name


def _room_card(rid, room):
    tl = room.timeline
    seen, people = set(), []
    for rec in room.clients.values():
        if rec["user"] not in seen:
            seen.add(rec["user"])
            people.append(_display_name(rec))
    return {"id": rid, "name": room.meta.get("name", ""), "by": room.meta.get("by", ""), "kept": bool(room.meta.get("name")),
            "access": room.meta.get("access", "anyone"), "allowed": list(room.meta.get("allowed", [])),
            "people": people, "item": tl.item, "phase": tl.phase, "pos": tl.position(now_ms()),
            "shows": [dict(x) for x in tl.shows], "chat": len(room.history), "active": int(room.active_at)}


async def rooms_json(request):
    """The homepage's room list: every party room on the server, people-in-it first, then the
    most recently used (user 10-31: all rooms, to anyone signed in)."""
    user = await _rooms_user(request)
    hub = request.app["hub"]
    cards = [_room_card(g[len(tlmod.ROOM_PREFIX):], r) for g, r in hub.rooms.items()
             if tlmod.is_room(g) and r.timeline is not None and room_lets_in(r, user)]
    cards.sort(key=lambda c: (-len(c["people"]), -c["active"]))
    return web.json_response({"rooms": cards}, headers={"Cache-Control": "no-store"})


async def rooms_create(request):
    """Create a named party room (the homepage): {name, shows: [{series, next}]} -> {id}. Named, so it
    stays until someone deletes it."""
    user = await _rooms_user(request)
    try:
        body = await request.json()
    except Exception:
        raise web.HTTPBadRequest(text="JSON body")
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(text="JSON object")
    hub = request.app["hub"]
    if sum(1 for r in hub.rooms.values() if r.meta.get("name")) >= ROOMS_MAX:
        raise web.HTTPConflict(text="this server has %d rooms already: delete one first" % ROOMS_MAX)
    name = room_name(body.get("name")) or (user + "'s room")[:60]
    for _ in range(20):
        rid = "".join(secrets.choice(_ROOM_ID_CHARS) for _ in range(10))
        if tlmod.ROOM_PREFIX + rid not in hub.rooms:
            break
    room = hub.room(tlmod.ROOM_PREFIX + rid)
    room.meta = room_meta({"name": name, "by": user, "created": int(time.time()),
                           "access": body.get("access"), "allowed": body.get("allowed")})
    room.timeline.shows_edit("set", who=user, shows=body.get("shows") if isinstance(body.get("shows"), list) else [])
    room.active_at = time.time()
    hub._arm_expire(room.group, room)                # (named: nothing to arm; clears any old timer)
    hub.save_history()
    log.info("room created id=%s by=%s shows=%d", rid, user, len(room.timeline.shows))
    return web.json_response({"id": rid, "name": name})


async def rooms_delete(request):
    """Delete a party room (Edit room): everyone in it is told and let go; its chat, shows and place go."""
    user = await _rooms_user(request)
    rid = request.match_info["rid"]
    hub = request.app["hub"]
    group = tlmod.ROOM_PREFIX + rid
    room = hub.rooms.get(group) if _ROOM_ID_RE.match(rid) else None
    if room is None:
        raise web.HTTPNotFound()
    if room.meta.get("by") and user != room.meta["by"]:
        raise web.HTTPForbidden(text="only the room's creator can delete it")
    hub.rooms.pop(group, None)
    if room.expire is not None:
        room.expire.cancel()
    now = time.monotonic()
    hub.deleted = {g: t for g, t in hub.deleted.items() if t > now}
    hub.deleted[group] = now + ROOM_DELETED_HOLD_S       # a tab reconnecting late can't bring it back
    for ws in list(room.clients):
        hub.let_go(ws, {"type": "room-deleted", "user": user})
    hub.save_history()
    log.info("room deleted id=%s by=%s", rid, user)
    return web.Response(status=204)


async def room_page(request):
    """The party room (web/room.html) at /room and /room/<id>, and the homepage at / (the same page:
    it reads the id from the URL, and with none shows the rooms)."""
    rid = request.match_info.get("rid")
    if rid is not None and not _ROOM_ID_RE.match(rid):
        raise web.HTTPNotFound()
    return web.FileResponse(os.path.join(WEB_DIR, "room.html"), headers={"Cache-Control": "no-cache"})


_SFU_CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization",
             "Access-Control-Allow-Methods": "GET, OPTIONS"}
_SFU_TAIL_RE = re.compile(r"^rtc(/[A-Za-z0-9/_.-]{0,120})?$")   # livekit-client only uses rtc, rtc/v1, .../validate


async def sfu_options(request):
    return web.Response(status=204, headers=_SFU_CORS)


async def sfu_root(request):
    """GET/HEAD /sfu: livekit-client HEADs its signaling URL's http form to decide it is back
    online before a fast reconnect; a 404 here meant it never tried one."""
    return web.Response(status=200 if request.app["sfu"].configured else 404, headers=_SFU_CORS)


async def sfu_proxy(request):
    """/sfu/* -> the LiveKit server on the host: its signaling WebSocket (/rtc, /rtc/v1) and
    the plain GETs next to it (validate). The page is HTTPS and LiveKit is plain HTTP on the
    host's loopback, so the browser can only reach it through here. Media never comes this way
    (it goes straight to the host's tailnet address). Anyone reaching this still needs a token
    that only a call-join here hands out."""
    sfu = request.app["sfu"]
    tail = request.match_info.get("tail", "")
    if not sfu.configured or not _SFU_TAIL_RE.match(tail) or ".." in tail:
        return web.Response(status=404, headers=_SFU_CORS)
    target = sfu.url + "/" + tail + ("?" + request.query_string if request.query_string else "")
    if request.headers.get("Upgrade", "").lower() != "websocket":
        try:
            timeout = aiohttp.ClientTimeout(total=10)
            async with aiohttp.ClientSession(timeout=timeout) as s:
                hdrs = {k: v for k, v in request.headers.items() if k.lower() == "authorization"}
                async with s.get(target, headers=hdrs) as r:
                    body = await r.read()
                    return web.Response(status=r.status, body=body, headers=dict(_SFU_CORS, **{
                        "Content-Type": r.headers.get("Content-Type", "text/plain")}))
        except Exception:
            return web.Response(status=502, text="sfu unreachable", headers=_SFU_CORS)
    # LiveKit first, the browser's upgrade second: LiveKit refuses a join with an HTTP error (401
    # bad token, 404 an older path) that the SDK acts on (NotAllowed, the /rtc fallback), and an
    # upgraded-then-closed socket turned every one of those into a clean close 1000.
    session = aiohttp.ClientSession()
    try:
        up = await asyncio.wait_for(session.ws_connect("ws" + target[4:], max_msg_size=4 * 1024 * 1024,
                                                       autoping=True), SFU_HANDSHAKE_TIMEOUT_S)
    except Exception as e:
        await session.close()
        if isinstance(e, aiohttp.WSServerHandshakeError) and 400 <= (e.status or 0) < 600:
            status, why = e.status, "LiveKit refused the join (%s)" % e.status
        elif isinstance(e, asyncio.TimeoutError):
            status, why = 504, "LiveKit did not answer in %s s" % SFU_HANDSHAKE_TIMEOUT_S
        else:
            status, why = 502, "cannot reach LiveKit (%s)" % type(e).__name__
        log.info("sfu proxy: %s", why)          # never the URL: it carries the join token
        return web.Response(status=status, text=why, headers=_SFU_CORS)
    down = web.WebSocketResponse(max_msg_size=4 * 1024 * 1024, autoping=True, heartbeat=None)
    try:
        await down.prepare(request)
    except Exception:
        await up.close()
        await session.close()
        raise
    socks = request.app["sfu_socks"]
    socks.add(down)
    try:
        async def pump(src, dst):
            async for msg in src:
                if msg.type == WSMsgType.BINARY:
                    await dst.send_bytes(msg.data)
                elif msg.type == WSMsgType.TEXT:
                    await dst.send_str(msg.data)
                else:
                    break
        tasks = [asyncio.ensure_future(pump(down, up)), asyncio.ensure_future(pump(up, down))]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in tasks:
            t.cancel()
    except Exception as e:
        log.info("sfu proxy: %s", type(e).__name__)
    finally:
        socks.discard(down)
        await up.close()
        await session.close()
        if not down.closed:
            await down.close()
    return down


def web_build(names=_WEB_ASSETS, web_dir=None):
    """A short hash of every served web file. jellyfin-web is a single-page app, so a tab open
    across a deploy keeps running the old overlay (and the modules it already loaded); the overlay
    compares this (config.json, joined) with the one it started on and offers a reload."""
    h = hashlib.sha256()
    for name in sorted(names):
        h.update(name.encode() + b"\0")
        try:
            with open(os.path.join(web_dir or WEB_DIR, name), "rb") as f:
                h.update(f.read())
        except OSError:
            h.update(b"-")
    return h.hexdigest()[:12]


def _web_asset(name):
    path = os.path.join(WEB_DIR, name)

    async def handler(request):
        return web.FileResponse(path, headers=_OVERLAY_HEADERS)
    return handler


_TEL_CORS = {"Access-Control-Allow-Origin": "*",
             "Access-Control-Allow-Methods": "POST",
             "Access-Control-Allow-Headers": "Content-Type"}


async def telemetry_options(request):
    # For the client's fetch() fallback; sendBeacon (the normal path) never preflights.
    return web.Response(status=204, headers=_TEL_CORS)


async def telemetry_post(request):
    """Stall/error telemetry sink. Body is read as raw bytes and parsed as JSON whatever
    the Content-Type says -- navigator.sendBeacon sends text/plain, and that is the point
    (a text/plain POST is a "simple request", so beacons need no preflight). The CSRF
    posture that /admin needs does not apply here: this endpoint grants nothing and stores
    only what sanitize_telemetry lets through."""
    state = request.app["telemetry_state"]
    now = time.time()
    times = state["times"]
    while times and now - times[0] > 60:
        times.popleft()
    if len(times) >= TELEMETRY_RATE_PER_MIN:
        return web.Response(status=429, headers=_TEL_CORS)
    if request.content_length is not None and request.content_length > TELEMETRY_BODY_MAX:
        return web.Response(status=413, headers=_TEL_CORS)
    try:
        body = await request.read()
    except ConnectionError:            # a beacon from a closing tab, cut off mid-body: nothing to keep
        return web.Response(status=400, headers=_TEL_CORS)
    if len(body) > TELEMETRY_BODY_MAX:
        return web.Response(status=413, headers=_TEL_CORS)
    try:
        data = json.loads(body)
    except Exception:
        return web.Response(status=400, headers=_TEL_CORS)
    rec, err = sanitize_telemetry(data)
    if rec is None:
        return web.Response(status=400, text=err or "invalid", headers=_TEL_CORS)
    times.append(now)
    rec["sv_ts"] = int(now)
    # Behind tailscale serve every peer is 127.0.0.1; the proxy forwards the client's
    # tailnet IP in X-Forwarded-For (same trust as Jellyfin's KnownProxies setup).
    rec["ip"] = _CTRL_CHARS.sub("", str(request.headers.get("X-Forwarded-For")
                                        or request.remote or ""))[:64]
    live_note(request.app["live"], rec, now)   # before the file write: the view must not
                                               # depend on the sink being writable
    try:
        append_telemetry(request.app["telemetry_path"], rec)
        state["warned"] = False
    except OSError as e:
        if not state["warned"]:   # warn on the transition, not per event (profiles pattern)
            log.warning("cannot write telemetry to %s (%s); events are being dropped",
                        request.app["telemetry_path"], e)
            state["warned"] = True
    if rec["type"] == "abr":
        log.info("telemetry abr user=%s item=%s action=%s reason=%s %s->%s kbps pipe=%s ahead=%s",
                 rec.get("user", "?"), rec.get("item", "?"), rec.get("action"), rec.get("reason"),
                 rec.get("fromKbps"), rec.get("toKbps"), rec.get("pipeKbps"), rec.get("ahead"))
    if rec["type"] == "copyshare":
        log.info("telemetry copyshare user=%s item=%s action=%s reason=%s mode=%s ahead=%s rate=%skbps mb=%s",
                 rec.get("user", "?"), rec.get("item", "?"), rec.get("action"), rec.get("reason"),
                 rec.get("mode"), rec.get("ahead"), rec.get("rateKbps"), rec.get("mb"))
    if rec["type"] == "syncplay":
        log.info("telemetry syncplay user=%s action=%s reason=%s after=%sms",
                 rec.get("user", "?"), rec.get("action"), rec.get("reason"), rec.get("durationMs"))
    if rec["type"] == "stall":
        log.info("telemetry stall user=%s item=%s pos=%s ahead=%s rate=%s dur=%sms hint=%s",
                 rec.get("user", "?"), rec.get("item", "?"), rec.get("pos"),
                 rec.get("aheadAtStall"), rec.get("ingestRate"),
                 rec.get("durationMs"), rec.get("hint"))
    return web.Response(status=204, headers=_TEL_CORS)


# ---- /copies/slot: one party-copy conversion at a time (web/local-copy.js) ----
# A conversion makes Jellyfin write the whole converted movie into its transcode cache (ffmpeg runs
# ~80x ahead) and serve the viewer's download from there, so each one in progress holds about the
# movie's size on the server's disk (a 4K movie: 50-80 GB). The overlay books this one slot before
# it starts one and renews it while downloading; a closed tab stops renewing, the booking lapses
# after COPY_SLOT_TTL_S, and the server then stops that encoding itself -- with the holder's own
# Jellyfin token, kept in memory only while the booking lives -- which deletes Jellyfin's file.
# Originals (/Items/{id}/Download) never touch the cache and need no slot.
COPY_SLOT_TTL_S = 90          # the overlay renews every 30 s
COPY_SLOT_SWEEP_S = 15
COPY_SLOT_BODY_MAX = 12288    # (a conversion URL rides along: ~1-2 KB)
_ITEM_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_LEASE_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
_DL_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,160}$")


class CopySlot:
    """The one conversion slot. No I/O; times are passed in (monotonic seconds)."""

    def __init__(self, ttl=COPY_SLOT_TTL_S):
        self.ttl = ttl
        self.lease = None
        # bookings whose conversion this server already holds whole (CopyCache): the slot is free
        # for the next one, but the holder's tab still renews and frees its booking as usual
        self.retired = {}

    def view(self, now):
        """What anyone may see: who converts what, for how long."""
        lease = self.lease
        if lease is None:
            return {"busy": False}
        return {"busy": True, "user": lease["user"], "name": lease["name"], "item": lease["item"],
                "secs": max(0, int(now - lease["since"]))}

    def take(self, user, token, item, name, size, dl, now):
        """-> (True, lease, replaced) or (False, view, None). The same account booking the same item
        again (a reload, a retry) replaces its old booking, which the caller then cleans up."""
        old = self.lease
        if old is not None and not (old["user"] == user and old["item"] == item):
            return False, self.view(now), None
        self.lease = {"id": secrets.token_urlsafe(18), "user": user, "token": token, "item": item,
                      "name": name, "size": size, "dl": dl, "since": now, "expires": now + self.ttl}
        return True, self.lease, old

    def _mine(self, lease_id):
        lease = self.lease
        return lease is not None and isinstance(lease_id, str) and bool(_LEASE_RE.match(lease_id)) \
            and hmac.compare_digest(lease["id"], lease_id)

    def _find(self, lease_id):
        if self._mine(lease_id):
            return self.lease
        return self.retired.get(lease_id) if isinstance(lease_id, str) else None

    def renew(self, lease_id, now):
        lease = self._find(lease_id)
        if lease is None:
            return False
        lease["expires"] = now + self.ttl
        return True

    def free(self, lease_id):
        """-> the freed booking, or None when lease_id is no booking (current or retired)."""
        if self._mine(lease_id):
            lease, self.lease = self.lease, None
            return lease
        return self.retired.pop(lease_id, None) if isinstance(lease_id, str) else None

    def retire(self, lease_id):
        """The current booking's conversion is all here: the slot is free, the booking lives on."""
        if not self._mine(lease_id):
            return False
        self.retired[lease_id], self.lease = self.lease, None
        return True

    def expire_retired(self, now):
        """-> the retired bookings whose holders stopped renewing."""
        gone = [k for k, v in self.retired.items() if v["expires"] <= now]
        return [self.retired.pop(k) for k in gone]

    def expire(self, now):
        """-> the booking that lapsed (its holder stopped renewing), or None."""
        lease = self.lease
        if lease is not None and lease["expires"] <= now:
            self.lease = None
            return lease
        return None


async def jellyfin_stop_encoding(token, device, session):
    """Ask Jellyfin to stop (and delete) the encoding of one download: its own device + play session."""
    timeout = aiohttp.ClientTimeout(total=10)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.delete(JELLYFIN_URL + "/Videos/ActiveEncodings",
                                params={"deviceId": device, "playSessionId": session},
                                headers={"X-Emby-Token": token}) as r:
                return r.status
    except Exception:
        return None


# ---- party-copy notices (optional): one ntfy push per conversion milestone ----
# Started, ready, stopped, failed, or its tab stopped checking in -- so whoever runs the server sees
# party copies without reading logs. Off unless WATCHPARTY_NTFY_URL is set (an ntfy server's base
# URL; JSON publish, the topic in the body). Originals never book the slot, so they send nothing.
# Fire and forget: a slow or dead ntfy never touches a slot response.
NTFY_URL = os.environ.get("WATCHPARTY_NTFY_URL", "").rstrip("/")
NTFY_TOKEN = os.environ.get("WATCHPARTY_NTFY_TOKEN", "")
NTFY_TOPIC = os.environ.get("WATCHPARTY_NTFY_TOPIC", "watchparty")
COPY_AGAIN_S = 900            # a booking this soon after the same copy's last one ended is a restart
COPY_OUTCOMES = ("done", "stopped", "failed")   # what a current overlay says when it frees the slot


async def ntfy_publish(title, message, priority, tags):
    timeout = aiohttp.ClientTimeout(total=10)
    headers = {"Authorization": "Bearer " + NTFY_TOKEN} if NTFY_TOKEN else {}
    body = {"topic": NTFY_TOPIC, "title": title, "message": message, "priority": priority, "tags": tags}
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.post(NTFY_URL, json=body, headers=headers) as r:
                if r.status >= 300:
                    log.warning("ntfy publish refused: HTTP %d", r.status)
                return r.status
    except Exception as e:
        log.warning("ntfy publish failed: %s", e)
        return None


def _fmt_size(n):
    if not n:
        return ""
    return "%.1f GB" % (n / 1e9) if n >= 1e9 else "%d MB" % round(n / 1e6)


def _fmt_took(secs):
    secs = int(secs)
    return "%d min" % (secs // 60) if secs >= 60 else "%d s" % secs


def copy_notice(event, lease, secs, again=False, outcome=None, detail="", size=None):
    """-> (title, message, priority, tags) for one slot event, or None when it stays silent.
    `freed` without an outcome is an older overlay, which frees on success and failure alike."""
    who, name, took = lease["user"], lease["name"], _fmt_took(secs)
    size = _fmt_size(size or lease.get("size"))
    if event == "taken":
        if again:
            return who + " is converting a party copy again", name, 2, ["repeat"]
        about = " (about %s)" % size if size else ""
        if lease.get("auto"):
            return who + " is downloading the next episode", name + about, 2, ["arrow_down"]
        return who + " started a party copy", name + about, 2, ["arrow_down"]
    if event == "lapsed":
        return (who + "'s party copy stopped checking in",
                "%s: no word from the tab for %d s, after %s (closed, reloaded or asleep)." % (name, COPY_SLOT_TTL_S, took),
                3, ["warning"])
    if event != "freed":
        return None                           # replaced: the booking that replaces it says so
    if outcome == "done":
        return who + "'s party copy is ready", "%s (%s in %s)" % (name, size or "?", took), 3, ["white_check_mark"]
    if outcome == "stopped":
        return who + " stopped a party copy", "%s, after %s" % (name, took), 2, ["stop_button"]
    if outcome == "failed":
        return (who + "'s party copy failed", "%s%s, after %s" % (name, ": " + detail if detail else "", took),
                3, ["x"])
    return who + " finished or stopped a party copy", "%s, after %s" % (name, took), 3, ["arrow_down"]


def _copy_notify(app, event, lease, now, **kw):
    send = app["copy_notify"]
    note = send and copy_notice(event, lease, now - lease["since"], **kw)
    if not note:
        return
    task = asyncio.ensure_future(send(*note))
    tasks = app["copy_tasks"]
    tasks.add(task)
    task.add_done_callback(tasks.discard)


def _copy_size(v):
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < 1e13 else None


def _slot_cleanup(app, lease, why, outcome=None, detail="", size=None):
    now = time.monotonic()
    cache = app["copy_cache"]
    if cache is not None and lease.get("fill"):   # its conversion, if the server is still fetching it
        cache.lease_ended(lease)
    log.info("copy slot %s user=%s item=%s name=%s after=%ds%s", why, lease["user"], lease["item"],
             lease["name"], int(now - lease["since"]), " outcome=" + outcome if outcome else "")
    _copy_notify(app, why, lease, now, outcome=outcome, detail=detail, size=size)
    ended = app["copy_ended"]
    for k in [k for k, t in ended.items() if now - t > COPY_AGAIN_S]:
        del ended[k]
    ended[(lease["user"], lease["item"])] = now
    dl = lease.get("dl")
    if not (dl and lease.get("token")):
        return
    task = asyncio.ensure_future(app["copy_cleanup"](lease["token"], dl["device"], dl["session"]))
    tasks = app["copy_tasks"]
    tasks.add(task)
    task.add_done_callback(tasks.discard)


def _slot_lapse(app, now):
    lapsed = app["copy_slot"].expire(now)
    if lapsed is not None:
        _slot_cleanup(app, lapsed, "lapsed")
    for lease in app["copy_slot"].expire_retired(now):
        _slot_cleanup(app, lease, "lapsed")


_SLOT_CORS = {"Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "GET, POST",
              "Access-Control-Allow-Headers": "Content-Type",
              "Cache-Control": "no-store"}


def _slot_json(data, status=200):
    return web.json_response(data, status=status, headers=_SLOT_CORS)


async def copies_slot_options(request):
    return web.Response(status=204, headers=_SLOT_CORS)


async def copies_slot_get(request):
    """Who holds the slot. ?src=<a conversion URL>: also whether this server already has that one
    (or is fetching it): then it needs no slot (ready)."""
    now = time.monotonic()
    _slot_lapse(request.app, now)
    if not request.app["config"].get("partyCopies", True):
        return _slot_json({"busy": False, "off": True})
    view = request.app["copy_slot"].view(now)
    cache, src = request.app["copy_cache"], copy_src(request.query.get("src"))
    if cache is not None and src is not None and src[1] in cache.entries:
        view["ready"] = True
    return _slot_json(view)


async def copies_slot_post(request):
    """Book, renew or free the conversion slot. The body is JSON read whatever the Content-Type says
    (the overlay sends text/plain: a simple request, no preflight); booking needs the viewer's
    Jellyfin token, renew/free the booking id it was given."""
    app = request.app
    if not app["config"].get("partyCopies", True):
        return _slot_json({"ok": False, "error": "off"}, 403)
    if request.content_length is not None and request.content_length > COPY_SLOT_BODY_MAX:
        return _slot_json({"ok": False, "error": "size"}, 413)
    body = await request.read()
    try:
        data = json.loads(body) if len(body) <= COPY_SLOT_BODY_MAX else None
    except Exception:
        data = None
    if not isinstance(data, dict):
        return _slot_json({"ok": False, "error": "body"}, 400)
    now = time.monotonic()
    _slot_lapse(app, now)
    slot, op = app["copy_slot"], data.get("op")
    if op == "renew":
        ok = slot.renew(data.get("lease"), now)
        return _slot_json({"ok": ok}, 200 if ok else 404)
    if op == "free":
        lease = slot.free(data.get("lease"))
        if lease is not None:
            outcome = data.get("outcome")
            _slot_cleanup(app, lease, "freed", outcome=outcome if outcome in COPY_OUTCOMES else None,
                          detail=_clean_field(data.get("why"), 160), size=_copy_size(data.get("bytes")))
        return _slot_json({"ok": lease is not None})
    if op != "take":
        return _slot_json({"ok": False, "error": "op"}, 400)
    item = str(data.get("item") or "").lower()
    if not _ITEM_ID_RE.match(item):
        return _slot_json({"ok": False, "error": "item"}, 400)
    dl = data.get("dl")
    if not (isinstance(dl, dict) and all(isinstance(dl.get(k), str) and _DL_ID_RE.match(dl[k]) for k in ("device", "session"))):
        dl = None
    else:
        dl = {"device": dl["device"], "session": dl["session"]}
    size = _copy_size(data.get("size"))
    token = data.get("token")
    token = token if isinstance(token, str) and _TOKEN_RE.match(token) else None
    hub = app["hub"]
    if hub.identify is not None:                  # who books is who Jellyfin says the token is
        user = await hub._whoami(token) if token else ""
        if user is None:
            return _slot_json({"ok": False, "error": "jellyfin"}, 503)
        if not user:
            return _slot_json({"ok": False, "error": "auth"}, 403)
    else:                                         # WATCHPARTY_JELLYFIN_AUTH off: trust the name
        user = _clean_field(data.get("user"), 64) or "someone"
    name = _clean_field(data.get("name"), 120) or item
    cache = app["copy_cache"]
    src = copy_src(data.get("src"), item) if cache is not None else None
    ent = cache.entries.get(src[1]) if src is not None else None
    if ent is not None:
        # this server has the very same conversion, or is fetching it: no slot, no Jellyfin encoding
        # -- once the viewer's own token shows the item is theirs to see
        if hub.identify is not None:
            seen = await app["copy_access"](token, item)
            if seen is None:
                return _slot_json({"ok": False, "error": "jellyfin"}, 503)
            if not seen:
                return _slot_json({"ok": False, "error": "auth"}, 403)
        fill = ent.fill
        if fill is None or fill.owner != user:
            log.info("copy %s user=%s item=%s name=%s", "from the cache" if fill is None else "joins a fetch", user, item, name)
            return _slot_json({"ok": True, "file": cache.ticket(ent.key, user, now), "ver": ent.ver,
                               "source": "cache" if fill is None else "shared", "size": ent.size if fill is None else None})
        # the same account again while its fetch runs (a reload): its new booking takes the fetch over
        ok, got, replaced = slot.take(user, token, item, name, size, dl, now)
        if ok:
            if replaced is not None:
                replaced.pop("fill", None)
                _slot_cleanup(app, replaced, "replaced")
            got["fill"], fill.lease_id = ent.key, got["id"]
            got["auto"] = data.get("auto") is True
            log.info("copy slot taken over user=%s item=%s name=%s", user, item, name)
            return _slot_json({"ok": True, "lease": got["id"], "ttl": slot.ttl,
                               "file": cache.ticket(ent.key, user, now), "ver": ent.ver, "source": "shared"})
    ok, got, replaced = slot.take(user, token, item, name, size, dl, now)
    if replaced is not None:
        _slot_cleanup(app, replaced, "replaced")
    if not ok:
        return _slot_json({"ok": False, "busy": got}, 409)
    got["auto"] = data.get("auto") is True     # the overlay's next-episode download, not a click
    log.info("copy slot taken user=%s item=%s name=%s size=%s%s", user, item, got["name"], size,
             " auto" if got["auto"] else "")
    ended = app["copy_ended"].get((user, item))
    _copy_notify(app, "taken", got, now,
                 again=replaced is not None or (ended is not None and now - ended <= COPY_AGAIN_S))
    out = {"ok": True, "lease": got["id"], "ttl": slot.ttl}
    if src is not None:
        need = size or _copy_size(data.get("sourceSize")) or 0
        if cache.can_start(need) and token:
            fill = cache.start(src[0], src[1], item, name, user, token, got["id"], dl, need,
                               lambda f, done: _copy_fill_done(app, f, done))
            got["fill"] = fill.key
            out.update(file=cache.ticket(fill.key, user, now), ver=cache.entries[fill.key].ver, source="jellyfin")
        else:
            log.info("copy cache: no room for %s (%s) -- the tab fetches it from Jellyfin itself", name, _fmt_size(need) or "size unknown")
    return _slot_json(out)


async def _copy_slot_ctx(app):
    """Lapses a booking whose holder stopped renewing (a closed tab) even when nobody asks."""
    async def sweep():
        while True:
            await asyncio.sleep(COPY_SLOT_SWEEP_S)
            _slot_lapse(app, time.monotonic())
    task = asyncio.create_task(sweep())
    yield
    task.cancel()
    for t in [task] + list(app["copy_tasks"]):
        t.cancel()
        try:
            await t
        except (asyncio.CancelledError, Exception):
            pass


# ---- the copy cache: one conversion, every viewer (web/local-copy.js) ----
# Each viewer's conversion of a title used to be its own Jellyfin encoding, one at a time (the slot):
# five viewers preparing one movie waited about an hour in turn. With the cache, the server fetches
# a conversion from Jellyfin ONCE, at full speed, into the data volume, and every viewer whose
# browser asks for the very same conversion (the URL Jellyfin gave them, minus its per-viewer ids:
# same item, file, track, codecs, bitrate cap) downloads the file from here -- while it's still being
# fetched, too. Once it's all here, Jellyfin's encoding is stopped (its own copy deleted) and the slot
# is free for the next conversion. Kept up to WATCHPARTY_COPY_CACHE_GB (least recently used first,
# never one being read), and WATCHPARTY_COPY_CACHE_DAYS unread at most; 0 GB turns it off (then each
# tab fetches from Jellyfin as before). Bytes only: who may have them is asked per viewer, with their
# own Jellyfin token. Originals (/Items/{id}/Download) are never cached: they come down as they are.
COPY_CACHE_GB = float(os.environ.get("WATCHPARTY_COPY_CACHE_GB", "40") or 0)
COPY_CACHE_DAYS = float(os.environ.get("WATCHPARTY_COPY_CACHE_DAYS", "30") or 0)
COPY_CACHE_RESERVE = 20e9        # bytes the disk keeps free after Jellyfin's file AND ours
COPY_TICKET_TTL_S = 6 * 3600
COPY_TICKETS_MAX = 512
COPY_READ_CHUNK = 1 << 20
COPY_WRITE_BATCH = 4 << 20
COPY_FILL_READ_S = 300           # Jellyfin silent this long mid-conversion: the fetch has failed
# (Jellyfin writes the item id in the URL as a dashed GUID: /videos/85bf5a79-3047-af6a-.../stream.mp4)
_COPY_SRC_RE = re.compile(r"^/videos/([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})/stream(\.[a-z0-9]{1,8})?$", re.I)
_COPY_VER_RE = re.compile(r"^[0-9a-z]{1,32}$")
_COPY_SRC_IDS = {"deviceid", "playsessionid"}        # the viewer's own: not part of what it is
_COPY_SRC_AUTH = {"api_key", "apikey"}               # the token: sent as a header instead


def copy_src(src, item=None):
    """A party copy's conversion URL (Jellyfin's TranscodingUrl for one item) -> (the path + query
    to fetch, its cache key), or None for anything else -- only /videos/{item}/stream[.ext]."""
    if not isinstance(src, str) or len(src) > 8192:
        return None
    u = urllib.parse.urlsplit(src)
    m = _COPY_SRC_RE.match(u.path)
    if u.scheme or u.netloc or not m or (item is not None and m.group(1).replace("-", "").lower() != item):
        return None
    q = urllib.parse.parse_qsl(u.query, keep_blank_values=True)
    fetch = [(k, v) for k, v in q if k.lower() not in _COPY_SRC_AUTH]
    what = sorted((k.lower(), v) for k, v in fetch if k.lower() not in _COPY_SRC_IDS)
    path = "/videos/%s/stream%s" % (m.group(1).replace("-", "").lower(), (m.group(2) or "").lower())
    key = hashlib.sha256((path + "?" + urllib.parse.urlencode(what)).encode()).hexdigest()[:32]
    return u.path + "?" + urllib.parse.urlencode(fetch), key


class CopyFill:
    """The server's one fetch of a conversion from Jellyfin. Readers follow `size` (bytes on disk)
    and wait on `changed` until `done` or `error`."""

    def __init__(self, key, src, owner, token, lease_id, dl):
        self.key, self.src, self.owner, self.token, self.lease_id, self.dl = key, src, owner, token, lease_id, dl
        self.size, self.done, self.error, self.task = 0, False, None, None
        self.changed = asyncio.Event()

    def poke(self):
        ev, self.changed = self.changed, asyncio.Event()
        ev.set()


class CopyEntry:
    """One conversion on disk. `ver` names this very file: a fetch of the same conversion again
    (after an eviction) is not byte for byte the same, so a download resumes only on its own ver."""

    def __init__(self, key, path, item="", name="", size=0, used=0.0, fill=None, need=0, ver=""):
        self.key, self.path, self.item, self.name = key, path, item, name
        self.size, self.used, self.fill, self.need, self.readers = size, used, fill, need, 0
        self.ver = ver or secrets.token_hex(6)


def _write_all(f, b):
    mv = memoryview(b)
    while mv:
        mv = mv[f.write(mv):]


class CopyCache:
    """Converted copies on disk: <key>.mp4 (whole) + <key>.json, <key>.mp4.part while fetching."""

    def __init__(self, path, cap_bytes, max_age_s=None, reserve=None):
        self.dir, self.cap, self.reserve = path, cap_bytes, reserve
        self.max_age = COPY_CACHE_DAYS * 86400 if max_age_s is None else max_age_s
        self.entries, self.tickets, self.closing = {}, {}, False

    def load(self):
        os.makedirs(self.dir, exist_ok=True)
        for name in os.listdir(self.dir):
            full = os.path.join(self.dir, name)
            if name.endswith(".part"):                    # cut off by a restart: can't be finished
                _unlink(full)
                continue
            if not name.endswith(".mp4"):
                continue
            key = name[:-4]
            meta = {}
            try:
                with open(os.path.join(self.dir, key + ".json"), encoding="utf-8") as f:
                    meta = json.load(f)
            except (OSError, ValueError):
                pass
            st = os.stat(full)
            ver = meta.get("ver") if isinstance(meta.get("ver"), str) and _COPY_VER_RE.match(meta["ver"]) else \
                "i%x" % st.st_ino                         # (cached before vers: the file itself, while it lasts)
            self.entries[key] = CopyEntry(key, full, meta.get("item", ""), meta.get("name", ""), st.st_size, st.st_mtime,
                                          ver=ver)
        for name in os.listdir(self.dir):                 # meta without its file
            if name.endswith(".json") and name[:-5] not in self.entries:
                _unlink(os.path.join(self.dir, name))
        self.evict(0)
        return self

    def total(self):
        return sum(max(e.size, e.need) if e.fill else e.size for e in self.entries.values())

    def _drop(self, e):
        self.entries.pop(e.key, None)
        _unlink(e.path)
        _unlink(os.path.join(self.dir, e.key + ".json"))
        log.info("copy cache: dropped %s (%s)", e.name or e.key, _fmt_size(e.size))

    def evict(self, need):
        """Room for `need` more bytes, least recently read first; never one being read or fetched."""
        now = time.time()
        idle = sorted((e for e in self.entries.values() if e.fill is None and e.readers == 0), key=lambda e: e.used)
        for e in idle:
            if self.max_age and now - e.used > self.max_age:
                self._drop(e)
        for e in idle:
            if self.total() + need <= self.cap:
                break
            if e.key in self.entries:
                self._drop(e)

    def can_start(self, need):
        if self.closing:
            return False
        self.evict(need)
        if self.total() + need > self.cap:
            return False
        try:
            free = shutil.disk_usage(self.dir).free
        except OSError:
            return False
        reserve = COPY_CACHE_RESERVE if self.reserve is None else self.reserve
        return free >= 2 * need + reserve                # (Jellyfin writes its own file beside ours)

    def ticket(self, key, user, now):
        for k in [k for k, t in self.tickets.items() if t["exp"] <= now]:
            del self.tickets[k]
        while len(self.tickets) >= COPY_TICKETS_MAX:
            self.tickets.pop(next(iter(self.tickets)))
        t = secrets.token_urlsafe(18)
        self.tickets[t] = {"key": key, "user": user, "exp": now + COPY_TICKET_TTL_S}
        return t

    def start(self, src, key, item, name, owner, token, lease_id, dl, need, on_end):
        fill = CopyFill(key, src, owner, token, lease_id, dl)
        ent = self.entries[key] = CopyEntry(key, os.path.join(self.dir, key + ".mp4"), item, name,
                                            used=time.time(), fill=fill, need=need)
        fill.task = asyncio.ensure_future(self._run(ent, fill, on_end))
        log.info("copy cache: fetching %s from Jellyfin for %s (%s)", name, owner, _fmt_size(need) or "size unknown")
        return fill

    async def _run(self, ent, fill, on_end):
        loop, tmp, f = asyncio.get_running_loop(), ent.path + ".part", None
        t0 = time.monotonic()
        try:
            f = await loop.run_in_executor(None, lambda: open(tmp, "wb", buffering=0))
            timeout = aiohttp.ClientTimeout(total=None, sock_connect=15, sock_read=COPY_FILL_READ_S)
            async with aiohttp.ClientSession(timeout=timeout) as s:
                async with s.get(JELLYFIN_URL + fill.src, headers={"X-Emby-Token": fill.token}) as r:
                    if r.status != 200:
                        raise IOError("Jellyfin answered HTTP %d" % r.status)
                    buf = bytearray()
                    async for chunk in r.content.iter_chunked(1 << 18):
                        buf += chunk
                        if len(buf) >= COPY_WRITE_BATCH:
                            data, buf = bytes(buf), bytearray()
                            await loop.run_in_executor(None, _write_all, f, data)
                            fill.size += len(data)
                            fill.poke()
                    if buf:
                        await loop.run_in_executor(None, _write_all, f, bytes(buf))
                        fill.size += len(buf)
            if not fill.size:
                raise IOError("Jellyfin sent nothing")
            await loop.run_in_executor(None, f.close)
            f = None
            meta = json.dumps({"item": ent.item, "name": ent.name, "size": fill.size, "ver": ent.ver})
            await loop.run_in_executor(None, _finish_copy, tmp, ent.path, os.path.join(self.dir, ent.key + ".json"), meta)
            ent.size, ent.fill, ent.used = fill.size, None, time.time()
            fill.done = True
            log.info("copy cache: have %s (%s in %s)", ent.name, _fmt_size(fill.size), _fmt_took(time.monotonic() - t0))
        except BaseException as e:
            fill.error = "stopped" if isinstance(e, asyncio.CancelledError) else (str(e) or type(e).__name__)
            if self.entries.get(ent.key) is ent:
                del self.entries[ent.key]
            if f is not None:
                try:
                    f.close()
                except OSError:
                    pass
            _unlink(tmp)
            if not isinstance(e, asyncio.CancelledError):
                log.warning("copy cache: fetching %s failed after %s: %s", ent.name, _fmt_size(fill.size), fill.error)
            if isinstance(e, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                fill.poke()
                raise
        finally:
            fill.poke()
        on_end(fill, fill.done)

    def lease_ended(self, lease):
        """A booking ended (freed, lapsed, replaced): the fetch it started stops unless it's done."""
        ent = self.entries.get(lease.get("fill"))
        if ent is not None and ent.fill is not None and ent.fill.lease_id == lease["id"] and ent.fill.task:
            ent.fill.task.cancel()

    async def close(self):
        self.closing = True
        tasks = [e.fill.task for e in list(self.entries.values()) if e.fill and e.fill.task]
        for t in tasks:
            t.cancel()
        for t in tasks:
            try:
                await t
            except BaseException:
                pass


def _unlink(path):
    try:
        os.remove(path)
    except OSError:
        pass


def _finish_copy(tmp, path, meta_path, meta):
    with open(meta_path, "w", encoding="utf-8") as f:
        f.write(meta)
    os.replace(tmp, path)


def _copy_fill_done(app, fill, done):
    """The server's fetch ended. All here: Jellyfin's encoding (and its file) can go, and the slot is
    free -- the viewer's tab reads on from this server at whatever pace it likes."""
    if not done:
        return
    app["copy_slot"].retire(fill.lease_id)
    if fill.dl and fill.token:
        task = asyncio.ensure_future(app["copy_cleanup"](fill.token, fill.dl["device"], fill.dl["session"]))
        app["copy_tasks"].add(task)
        task.add_done_callback(app["copy_tasks"].discard)


async def jellyfin_can_see(token, item):
    """Whether this token's account may see the item: True / False, None when Jellyfin can't be asked."""
    timeout = aiohttp.ClientTimeout(total=10)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(JELLYFIN_URL + "/Items", params={"ids": item, "Limit": "1", "EnableImages": "false"},
                             headers={"X-Emby-Token": token}) as r:
                if r.status in (401, 403):
                    return False
                if r.status != 200:
                    return None
                j = await r.json(content_type=None)
                return bool(j and j.get("Items"))
    except Exception:
        return None


async def copies_file(request):
    """GET ?t=<ticket from /copies/slot> -> the converted copy, as it's fetched if need be. A fetch
    that fails mid-way cuts the connection (never a clean end the tab could take for the whole).
    &from=<byte>&ver=<the ver the slot gave>: the rest of a download that stopped part-way, as 206 --
    only from that very file; another fetch of it (ver changed) comes whole, as 200, and the tab
    starts over. Query, not a Range header: the request stays simple (no preflight), like the ticket."""
    app, cache = request.app, request.app["copy_cache"]
    q = request.query.get("t", "")
    t = cache.tickets.get(q) if cache is not None and _TICKET_RE.match(q) else None
    if t is None or t["exp"] <= time.monotonic():
        return web.Response(status=403, headers=_SLOT_CORS)
    ent = cache.entries.get(t["key"])
    if ent is None:
        return web.Response(status=404, headers=_SLOT_CORS)
    fill, loop = ent.fill, asyncio.get_running_loop()
    pos = 0
    if "from" in request.query:
        try:
            pos = int(request.query["from"])
        except ValueError:
            pos = -1
        if pos < 0:
            return web.Response(status=400, headers=_SLOT_CORS)
        if request.query.get("ver", "") != ent.ver:
            pos = 0
        elif fill is None and pos > ent.size:
            return web.Response(status=416, headers=dict(_SLOT_CORS, **{"Content-Range": "bytes */%d" % ent.size}))
    try:
        f = await loop.run_in_executor(None, open, ent.path if fill is None else ent.path + ".part", "rb")
        if pos:
            await loop.run_in_executor(None, f.seek, pos)
    except OSError:
        return web.Response(status=404, headers=_SLOT_CORS)
    ent.readers += 1
    ent.used = time.time()
    resp = web.StreamResponse(status=206 if pos else 200, headers=dict(_SLOT_CORS, **{"Content-Type": "video/mp4"}))
    if fill is None:
        resp.content_length = ent.size - pos
        if pos and pos < ent.size:
            resp.headers["Content-Range"] = "bytes %d-%d/%d" % (pos, ent.size - 1, ent.size)
    start, broken = pos, None
    try:
        await resp.prepare(request)
        while True:
            if cache.closing:
                broken = "shutting down"
                break
            have = ent.size if fill is None else fill.size
            if pos < have:
                data = await loop.run_in_executor(None, f.read, min(COPY_READ_CHUNK, have - pos))
                if not data:
                    broken = "short read"
                    break
                pos += len(data)
                await resp.write(data)
                continue
            if fill is None or fill.done:
                break
            if fill.error:
                broken = fill.error
                break
            ev = fill.changed
            if pos < fill.size or fill.done or fill.error:
                continue
            try:
                await asyncio.wait_for(ev.wait(), 30)
            except asyncio.TimeoutError:
                pass
        if broken is None:
            await resp.write_eof()
    except (ConnectionResetError, ConnectionError):
        broken = broken or "gone"
    finally:
        ent.readers -= 1
        await loop.run_in_executor(None, f.close)
        if fill is None and pos >= ent.size:
            try:
                os.utime(ent.path)                         # (least recently READ goes first, across restarts)
            except OSError:
                pass
    # (logged even when the tab is already gone: the access log's size reads 0 for any response
    # that never ended cleanly, whatever was sent -- 2026-10-26 a 22 min download looked empty)
    if broken is not None:
        log.info("copy file to %s cut off at %s%s: %s", t["user"], _fmt_size(pos) or "0",
                 " (from %s)" % _fmt_size(start) if start else "", broken)
        if request.transport is not None:
            request.transport.abort()
    return resp


async def _copy_cache_ctx(app):
    yield
    if app["copy_cache"] is not None:
        await app["copy_cache"].close()


async def _copy_cache_shutdown(app):
    # on_shutdown too: aiohttp waits for open requests before the cleanup contexts, and a reader
    # following a fetch only ends with it
    if app["copy_cache"] is not None:
        app["copy_cache"].closing = True
        for e in list(app["copy_cache"].entries.values()):
            if e.fill and e.fill.task:
                e.fill.task.cancel()


# ---- /copies/audio: another audio track of the original, live, beside a party copy ----
# A copy holds one audio track (Jellyfin's converter maps one), and Chrome can't switch tracks
# inside a file anyway: picking another language makes jellyfin-web ask for a new stream. On a copy
# the overlay then keeps the copy's picture and plays the picked track from here, kept in step with
# it (web/local-copy.js; spike numbers in scripts/spikes/live-audio). ffmpeg reads the original
# through Jellyfin (/Items/{id}/Download with the viewer's own token, so their download permission
# applies) and sends one track as ADTS AAC stereo. In an mkv the audio is interleaved with the
# picture, so ffmpeg reads the WHOLE file from the seek point on: -readrate holds that near real
# time (after a short burst to start) instead of racing through the disks. The <audio> URL carries
# a ticket, not the token (URLs end up in access logs); one ffmpeg per ticket: a new request (a
# seek) ends the one before.
FFMPEG = os.environ.get("WATCHPARTY_FFMPEG", "ffmpeg")
AUDIO_TICKET_TTL_S = 6 * 3600
AUDIO_TICKETS_MAX = 256
AUDIO_MAX = 6                  # live tracks at once, server-wide
AUDIO_READRATE = "1.25"        # x real time: headroom for SyncPlay's speed-ups
AUDIO_BURST_S = "10"
AUDIO_FIRST_S = 20             # no sound this long after the start: ffmpeg is stuck, end it
AUDIO_POLL_S = 5               # how often a silent stream checks the listener is still there
AUDIO_ERR_TAIL = 600           # bytes of ffmpeg's stderr kept for the log
_TICKET_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")


def find_ffmpeg(name=FFMPEG):
    """-> the ffmpeg command prefix (a list) when ffmpeg is installed, else None (no live audio)."""
    import shutil
    path = shutil.which(name)
    return [path] if path else None


def audio_cmd(prefix, token, item, pos, start, burst=True):
    cmd = list(prefix) + ["-nostdin", "-hide_banner", "-loglevel", "error",
                          "-headers", "X-Emby-Token: %s\r\n" % token, "-readrate", AUDIO_READRATE]
    if burst:
        cmd += ["-readrate_initial_burst", AUDIO_BURST_S]
    return cmd + ["-ss", "%.3f" % start, "-i", "%s/Items/%s/Download" % (JELLYFIN_URL, item),
                  "-map", "0:a:%d" % pos, "-vn", "-ac", "2", "-c:a", "aac", "-b:a", "160k", "-f", "adts", "pipe:1"]


def _audio_prune(app, now):
    tickets = app["audio_tickets"]
    for k in [k for k, t in tickets.items() if t["exp"] <= now and t["proc"] is None]:
        del tickets[k]


async def copies_audio_ticket(request):
    """Book a ticket for one item's live tracks: {token, item} (text/plain JSON, like /copies/slot)."""
    app = request.app
    if not app["config"].get("partyCopies", True) or not app["audio_cmd"]:
        return _slot_json({"ok": False, "error": "off"}, 403)
    if request.content_length is not None and request.content_length > COPY_SLOT_BODY_MAX:
        return _slot_json({"ok": False, "error": "size"}, 413)
    try:
        body = await request.content.read(COPY_SLOT_BODY_MAX + 1)
        data = json.loads(body) if len(body) <= COPY_SLOT_BODY_MAX else None
    except (ValueError, UnicodeDecodeError):
        data = None
    if not isinstance(data, dict):
        return _slot_json({"ok": False, "error": "body"}, 400)
    item = str(data.get("item") or "").lower()
    token = data.get("token")
    if not _ITEM_ID_RE.match(item) or not (isinstance(token, str) and _TOKEN_RE.match(token)):
        return _slot_json({"ok": False, "error": "item" if not _ITEM_ID_RE.match(item) else "auth"}, 400)
    hub = app["hub"]
    if hub.identify is not None:
        user = await hub._whoami(token)
        if user is None:
            return _slot_json({"ok": False, "error": "jellyfin"}, 503)
        if not user:
            return _slot_json({"ok": False, "error": "auth"}, 403)
    else:
        user = _clean_field(data.get("user"), 64) or "someone"
    now = time.monotonic()
    _audio_prune(app, now)
    if len(app["audio_tickets"]) >= AUDIO_TICKETS_MAX:
        return _slot_json({"ok": False, "error": "busy"}, 503)
    ticket = secrets.token_urlsafe(18)
    app["audio_tickets"][ticket] = {"user": user, "token": token, "item": item, "exp": now + AUDIO_TICKET_TTL_S, "proc": None}
    return _slot_json({"ok": True, "ticket": ticket, "ttl": AUDIO_TICKET_TTL_S})


def _audio_kill(proc):
    if proc is not None and proc.returncode is None:
        try:
            proc.kill()
        except ProcessLookupError:
            pass


async def copies_audio(request):
    """GET ?t=<ticket>&a=<position among the file's audio streams>&start=<seconds> -> ADTS AAC."""
    app, q = request.app, request.query
    t = app["audio_tickets"].get(q.get("t", "")) if _TICKET_RE.match(q.get("t", "")) else None
    if t is None or t["exp"] <= time.monotonic():
        return web.Response(status=403, headers=_SLOT_CORS)
    try:
        pos, start = int(q.get("a", "")), float(q.get("start", "0"))
    except ValueError:
        return web.Response(status=400, headers=_SLOT_CORS)
    if not (0 <= pos < 32 and 0 <= start < 1e6):
        return web.Response(status=400, headers=_SLOT_CORS)
    _audio_kill(t["proc"])                     # a seek: the stream before is done
    t["proc"] = None
    running = sum(1 for x in app["audio_tickets"].values() if x["proc"] is not None and x["proc"].returncode is None)
    if running >= AUDIO_MAX:
        return web.Response(status=503, headers=_SLOT_CORS)
    cmd = audio_cmd(app["audio_cmd"], t["token"], t["item"], pos, start, burst=app["audio_burst"])
    try:
        proc = await asyncio.create_subprocess_exec(*cmd, stdin=asyncio.subprocess.DEVNULL,
                                                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    except OSError as e:                       # gone since startup, or out of processes/files
        log.warning("live audio: can't start ffmpeg: %s", e)
        return web.Response(status=503, headers=_SLOT_CORS)
    t["proc"] = proc
    errs = asyncio.ensure_future(_audio_err_tail(proc.stderr))
    log.info("live audio user=%s item=%s a=%d start=%.1f", t["user"], t["item"], pos, start)
    resp = web.StreamResponse(headers=dict(_SLOT_CORS, **{"Content-Type": "audio/aac", "Cache-Control": "no-store"}))
    sent, why, t0 = 0, None, time.monotonic()
    try:
        await resp.prepare(request)
        while True:
            # a listener that left is only noticed on a write, and a silent ffmpeg never writes:
            # 2026-10-26 one sat 27 min with 0 bytes, holding a track and a read of the original
            try:
                chunk = await asyncio.wait_for(proc.stdout.read(16384), AUDIO_POLL_S)
            except asyncio.TimeoutError:
                if request.transport is None or request.transport.is_closing():
                    why = why or "the listener left"
                    break
                if not sent and time.monotonic() - t0 > AUDIO_FIRST_S:
                    why = "no sound after %d s" % AUDIO_FIRST_S
                    break
                continue
            if not chunk:
                break
            await resp.write(chunk)
            sent += len(chunk)
    except (ConnectionResetError, ConnectionError):
        pass
    finally:
        replaced = t["proc"] is not proc       # a seek: the next request ended this one
        _audio_kill(proc)
        if not replaced:
            t["proc"] = None
    if not sent and not replaced:
        try:
            rc = await asyncio.wait_for(proc.wait(), 2)
            tail = await asyncio.wait_for(errs, 2)
        except asyncio.TimeoutError:
            rc, tail = proc.returncode, ""
        log.warning("live audio user=%s item=%s a=%d start=%.1f: no sound (%s)%s", t["user"], t["item"], pos, start,
                    why or "ffmpeg exited %s" % rc, ": " + tail if tail else "")
    errs.cancel()
    return resp


async def _audio_err_tail(stream):
    """-> the end of what ffmpeg said on stderr (-loglevel error: little), as one log-safe line."""
    buf = bytearray()
    while True:
        chunk = await stream.read(4096)
        if not chunk:
            break
        buf += chunk
        del buf[:-AUDIO_ERR_TAIL]
    return " | ".join(_CTRL_CHARS.sub("", ln).strip() for ln in buf.decode("utf-8", "replace").splitlines() if ln.strip())


async def _audio_ctx(app):
    """Whether this ffmpeg takes -readrate_initial_burst (FFmpeg 6.1+), then: no ffmpeg outlives the app."""
    if app["audio_cmd"] and app["audio_burst"] is None:
        try:
            p = await asyncio.create_subprocess_exec(*app["audio_cmd"], "-hide_banner", "-h", "full",
                                                     stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                                                     stderr=asyncio.subprocess.DEVNULL)
            out, _ = await asyncio.wait_for(p.communicate(), 10)
            app["audio_burst"] = b"readrate_initial_burst" in out
        except (OSError, asyncio.TimeoutError):
            app["audio_cmd"] = None             # can't run it: no live audio
    yield
    await _audio_shutdown(app)


async def _audio_shutdown(app):
    # on_shutdown too: aiohttp waits (up to 60 s) for open requests before the cleanup contexts run,
    # and a live track never ends by itself -- a restart would hang until Docker kills it
    for t in app["audio_tickets"].values():
        _audio_kill(t["proc"])


# ---- /live.json: the dashboard decoration's data ----

_LIVE_CORS = {"Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "GET",
              # The custom header is what makes the browser preflight; allow exactly it.
              "Access-Control-Allow-Headers": "X-Emby-Token",
              "Cache-Control": "no-store"}


async def jellyfin_whoami(token):
    """The Jellyfin account an access token belongs to: its name; "" when Jellyfin says the token
    is no user's (401/403, or an API key's 400); None when Jellyfin could not be asked (down,
    5xx) -- the hello is refused either way, but only a verdict is cached."""
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(JELLYFIN_URL + "/Users/Me", headers={"X-Emby-Token": token}) as r:
                if r.status in (400, 401, 403):
                    return ""
                if r.status != 200:
                    return None
                data = await r.json(content_type=None)
    except Exception:
        return None
    return str(data.get("Name") or "") if isinstance(data, dict) else ""


async def jellyfin_is_admin(token):
    """Ask Jellyfin who `token` is. True/False, or None when Jellyfin was unreachable
    (the caller answers 503 rather than caching a verdict it does not have)."""
    timeout = aiohttp.ClientTimeout(total=5)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(JELLYFIN_URL + "/Users/Me",
                             headers={"X-Emby-Token": token}) as r:
                if r.status != 200:      # 401 bad token, 400 API key (no user) -> not admin
                    return False
                data = await r.json(content_type=None)
    except Exception:
        return None
    policy = (data or {}).get("Policy") or {}
    return bool(policy.get("IsAdministrator"))


async def check_admin_token(app, token, now=None):
    """Cached admin verdict for a Jellyfin token (keyed by its hash, never the token)."""
    now = time.time() if now is None else now
    cache = app["admin_cache"]
    key = hashlib.sha256(token.encode("utf-8")).hexdigest()
    hit = cache.get(key)
    if hit and hit[1] > now:
        return hit[0]
    ok = await app["admin_check"](token)
    if ok is not None:
        if len(cache) >= ADMIN_CACHE_MAX:
            cache.clear()
        cache[key] = (ok, now + (ADMIN_CACHE_OK_S if ok else ADMIN_CACHE_BAD_S))
    return ok


async def live_options(request):
    return web.Response(status=204, headers=_LIVE_CORS)


async def live_json(request):
    """Per-viewer delivery state for the Jellyfin dashboard decoration (dash-live.js).
    Gated by the caller's OWN Jellyfin access token — the page sends it and we ask
    Jellyfin /Users/Me for IsAdministrator. What this exposes (usernames, tailnet IPs,
    buffer state) is what the dashboard already shows an admin plus what the players
    volunteered; nobody below admin gets it."""
    token = (request.headers.get("X-Emby-Token") or "").strip()
    if not token or not _TOKEN_RE.match(token):
        return web.Response(status=401, text="Jellyfin access token required",
                            headers=_LIVE_CORS)
    ok = await check_admin_token(request.app, token)
    if ok is None:
        return web.Response(status=503, text="cannot reach Jellyfin to verify the token",
                            headers=_LIVE_CORS)
    if not ok:
        return web.Response(status=403, text="Jellyfin administrator required",
                            headers=_LIVE_CORS)
    body = live_snapshot(request.app["live"])
    body["wireSampler"] = NET_SAMPLER          # False: the widget hides Wire / Path
    body["chat"] = request.app["hub"].latency_rows()
    return web.json_response(body, headers=_LIVE_CORS)


def _admin_state(request):
    pw = request.app["admin_pw"]
    if not pw:
        return "disabled"
    hdr = request.headers.get("Authorization", "")
    if hdr.startswith("Basic "):
        try:
            supplied = base64.b64decode(hdr[6:]).decode("utf-8", "replace")
            supplied = supplied.split(":", 1)[1] if ":" in supplied else supplied
        except Exception:
            supplied = ""
        # bytes: compare_digest raises TypeError on a str with non-ASCII characters
        if hmac.compare_digest(supplied.encode("utf-8"), pw.encode("utf-8")):
            return "ok"
    return "unauth"


def _admin_guard(request):
    """Return an error Response if not authorized, else None."""
    state = _admin_state(request)
    if state == "disabled":
        return web.Response(status=503, text="Admin disabled: set WATCHPARTY_ADMIN_PASSWORD to enable it.")
    if state != "ok":
        return web.Response(status=401, headers={"WWW-Authenticate": 'Basic realm="watchparty"'}, text="Unauthorized")
    return None


async def admin_get(request):
    guard = _admin_guard(request)
    if guard is not None:
        return guard
    sfu = request.app["sfu"]
    if not sfu.configured:
        st = "LiveKit is not set up on this server (WATCHPARTY_LIVEKIT_KEY / _SECRET) — calls stay direct."
    else:
        st = "LiveKit at %s: %s." % (sfu.url, "reachable" if await sfu.healthy() else "NOT reachable — calls fall back to direct")
    return web.Response(text=render_admin(request.app["config"], request.app["emotes"], sfu_status=st),
                        content_type="text/html")


async def admin_post(request):
    guard = _admin_guard(request)
    if guard is not None:
        return guard
    # CSRF posture: aiohttp's request.json() ignores Content-Type, so without this check a
    # cross-site HTML form (which can only send text/plain, application/x-www-form-urlencoded,
    # or multipart/form-data without triggering a CORS preflight) could reach this handler.
    # Requiring application/json forces a preflight, and /admin returns no CORS headers, so
    # the browser blocks the cross-site request before it ever lands here.
    if request.content_type != "application/json":
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "invalid JSON"}, status=400)
    # A form that predates the call-limit field (an admin tab left open across a deploy) omits
    # the key; keep the current limit rather than let the defaults merge clear it. Clearing is
    # an explicit null.
    if isinstance(data, dict) and "callMaxMembers" not in data:
        data["callMaxMembers"] = request.app["config"].get("callMaxMembers")
    if isinstance(data, dict) and "callSfu" not in data:          # same for the routing switch
        data["callSfu"] = request.app["config"].get("callSfu", False)
    if isinstance(data, dict) and "partyCopies" not in data:      # and for party copies
        data["partyCopies"] = request.app["config"].get("partyCopies", True)
    if isinstance(data, dict) and "roomGraceMin" not in data:     # and for party rooms
        data["roomGraceMin"] = request.app["config"].get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])
    if isinstance(data, dict) and "jellyfinPublicUrl" not in data:
        data["jellyfinPublicUrl"] = request.app["config"].get("jellyfinPublicUrl", "")
    cfg, err = cfgmod.validate_config(data)
    if err:
        return web.json_response({"error": err}, status=400)
    cfg["emoteRev"] = request.app["config"].get("emoteRev", 0)   # form doesn't submit it; keep current
    before = json.dumps(request.app["config"].get("sevenTv"), sort_keys=True)
    try:
        cfgmod.save_config(request.app["config_path"], cfg)
    except OSError as e:
        # Same posture as refresh_emotes' save, but nothing is applied: a live config the
        # file doesn't hold would silently revert at the next restart.
        log.warning("admin save: cannot write config (%s); nothing applied", e)
        return web.json_response({"error": f"could not save config: {e.strerror or e}"}, status=500)
    # A successful save means the on-disk file is valid again by construction -- clear the
    # rejected-at-startup flag so refresh_emotes resumes persisting emoteRev. Do this before
    # the possible refresh_emotes() call below, or that refresh would still see the stale
    # flag and skip its own (now-safe) save.
    state = request.app["config_state"]
    state["on_disk_ok"] = True
    state["warned_unpersisted"] = False
    request.app["config"].clear()
    request.app["config"].update(cfg)   # live apply (Hub holds the same dict)
    # Editing set IDs should take effect now, not at the next poll.
    if json.dumps(cfg["sevenTv"], sort_keys=True) != before:
        await refresh_emotes(request.app)
    return web.json_response({"ok": True})


async def admin_calls_json(request):
    """The admin page's Calls section (fetched by the page every few seconds)."""
    guard = _admin_guard(request)
    if guard is not None:
        return guard
    hub = request.app["hub"]
    return web.json_response(hub.calllog.view(hub.call_rosters()),
                             headers={"Cache-Control": "no-store"})


async def admin_refresh_emotes(request):
    """Poll 7TV now. Live viewers get the new map over the WebSocket if it changed --
    this is the manual escape hatch for "I just added an emote and don't want to wait
    for the poll"."""
    guard = _admin_guard(request)
    if guard is not None:
        return guard
    if request.content_type != "application/json":      # the same CSRF barrier as admin_post
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    changed = await refresh_emotes(request.app)
    cache = request.app["emotes"]
    return web.json_response({"ok": True, "emoteRev": cache.rev, "changed": changed,
                              "count": len(cache.merged), "error": cache.last_error})


def _esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def _ago(seconds):
    s = int(max(0, seconds))
    if s < 90:
        return "%ds" % s
    if s < 5400:
        return "%dm" % (s // 60)
    return "%dh" % (s // 3600)


def _emote_status(cache):
    """One-line health summary for the admin page. This is also how we confirm after a
    deploy that the server can actually reach 7tv.io."""
    parts = ["%d emotes loaded (rev %d)" % (len(cache.merged), cache.rev)]
    parts.append("last refreshed %s ago" % _ago(time.time() - cache.last_ok)
                 if cache.last_ok else "never refreshed")
    if cache.last_error:
        parts.append("last error: " + cache.last_error)
    return " · ".join(parts)


# The admin page's Calls section: filled from /admin/calls.json every 10 s. Injected as a
# format() VALUE (not part of the template), so its braces need no doubling. Every name and
# string from the data goes in with textContent — nicknames are user-controlled.
_ADMIN_CALLS = r"""
<h2>Calls</h2>
<style>
 #calls{width:min(1040px,96vw);margin-left:calc(50% - min(520px,48vw))}   /* wider than the form: the stats table */
 #calls table{border-collapse:collapse;width:100%;font-size:12.5px;margin:6px 0 14px}
 #calls th,#calls td{border-bottom:1px solid #2a2a33;padding:4px 6px;text-align:left;white-space:nowrap}
 #calls th{color:#aaa;font-weight:600} #calls .scroll{overflow-x:auto}
 #calls .muted{color:#888} #calls .bad{color:#f87171} #calls .ok{color:#4ade80} #calls .warn{color:#fbbf24}
 #calls h3{font-size:14px;margin:14px 0 4px}
</style>
<div id="calls"><span class="muted">Loading…</span></div>
<script>
(function(){
 var box=document.getElementById('calls');
 function el(tag,text,cls){var e=document.createElement(tag);if(text!=null)e.textContent=String(text);if(cls)e.className=cls;return e;}
 function table(head,rows){var w=el('div',null,'scroll'),t=el('table'),tr=el('tr');
   head.forEach(function(h){tr.appendChild(el('th',h));});t.appendChild(tr);
   rows.forEach(function(r){var row=el('tr');r.forEach(function(c){var td=el('td');
     if(c&&typeof c==='object'&&c.t!==undefined){td.textContent=c.t;td.className=c.c||'';}else td.textContent=c==null?'—':String(c);
     row.appendChild(td);});t.appendChild(row);});w.appendChild(t);return w;}
 function ago(t,now){var s=Math.max(0,Math.round(now-t));return s<90?s+' s ago':s<5400?Math.round(s/60)+' min ago':Math.round(s/3600)+' h ago';}
 function dur(s){s=Math.round(s);return s<60?s+' s':s<3600?Math.floor(s/60)+' min':Math.floor(s/3600)+' h '+Math.round(s%3600/60)+' min';}
 function when(t){return new Date(t*1000).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});}
 function ms(v,warn,bad){return v==null?null:{t:v+' ms',c:v>=bad?'bad':v>=warn?'warn':''};}
 function skew(v){if(v==null)return null;var a=Math.abs(v);return {t:a<20?'in sync':'voice '+a+' ms '+(v>0?'ahead':'behind'),c:a>=400?'bad':a>=150?'warn':''};}
 function people(p){return Object.keys(p).map(function(u){var q=p[u],x=u+(q.cam?' 📷':'');
   if(q.reconnects)x+=' ↻'+q.reconnects; if(q.drops)x+=' ✕'+q.drops; return x;}).join(', ');}
 function render(j){
   box.textContent='';
   if(j.writeFailing)box.appendChild(el('p','⚠ telemetry.jsonl is not writable: history will not survive a restart.','bad'));
   box.appendChild(el('h3','Now'));
   if(!j.live.length)box.appendChild(el('p','No call right now.','muted'));
   j.live.forEach(function(s){
     box.appendChild(el('p','Call running '+dur(s.durationS)+' · peak '+s.peak+' · joins '+s.joins+' · reconnects '+s.reconnects+' · drops '+s.drops+(s.afterRestart?' · started right after a server restart':''),''));
     box.appendChild(table(['Person','Camera','Mic','State'],s.roster.map(function(m){
       return [m.nick?m.nick+' ('+m.user+')':m.user,m.cam?'on':'off',m.mic?'on':{t:'muted',c:'warn'},m.grace?{t:'reconnecting',c:'warn'}:{t:'connected',c:'ok'}];})));
     if(s.pairs.length)box.appendChild(table(['From → to','Call RTT','Chat RTT','In','Out','Loss','Jitter','Lip sync','Receiving','Sending','Path','Layout','Voice iso','Updated'],
       s.pairs.map(function(r){return [r.user+' → '+r.peer,ms(r.rttMs,150,400),ms(r.chatRttMs,150,400),
         r.inKbps!=null?r.inKbps+' kbps':null,r.outKbps!=null?r.outKbps+' kbps':null,
         r.lossPct!=null?{t:r.lossPct+'%',c:r.lossPct>=5?'bad':r.lossPct>=1?'warn':''}:null,
         r.jitterMs!=null?r.jitterMs+' ms':null,skew(r.avSkewMs),r.inH?r.inH+'p'+(r.inFps?' @'+Math.round(r.inFps):''):'—',
         r.outH?r.outH+'p'+(r.outFps?' @'+Math.round(r.outFps):''):'—',
         r.cand?(r.cand==='relay'||r.candRemote==='relay'?{t:'relayed',c:'warn'}:{t:'direct ('+r.cand+'/'+(r.candRemote||'?')+')',c:''}):null,
         (r.chat||'?')+' chat · '+(r.video||'?')+' video',r.voiceIso||'off',ago(r.t,j.now)];})));
     else box.appendChild(el('p','No connection stats yet (the first report comes 30 s into the call).','muted'));
   });
   box.appendChild(el('h3','Recent calls'));
   if(!j.recent.length)box.appendChild(el('p','None yet.','muted'));
   else box.appendChild(table(['Started','Length','People','Peak','Joins','Reconnects','Drops','Note'],j.recent.map(function(s){
     return [when(s.start),dur(s.durationS),people(s.people),s.peak,s.joins,s.reconnects,s.drops?{t:s.drops,c:'warn'}:0,
       s.cut?{t:'cut by a server restart',c:'warn'}:s.afterRestart?'started just after a restart (may continue an earlier call)':''];})));
   box.appendChild(el('h3','Layouts in use'));
   var lu=Object.keys(j.layoutUsage);
   box.appendChild(lu.length?table(['Chat · video','People'],lu.map(function(k){return [k,j.layoutUsage[k]];})):el('p','No reports yet.','muted'));
   box.appendChild(el('h3','Events'));
   box.appendChild(j.events.length?table(['When','Person','Event','How','Error'],j.events.map(function(e){
     return [ago(e.t,j.now),e.user,/fail|error/.test(e.ev)?{t:e.ev,c:'bad'}:e.ev==='join-fallback'?{t:e.ev,c:'warn'}:e.ev,e.method,e.detail||e.err];})):el('p','None.','muted'));
 }
 function load(){fetch(location.pathname.replace(/\/$/,'')+'/calls.json',{cache:'no-store'})
   .then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(render)
   .catch(function(e){box.textContent='';box.appendChild(el('p','Could not load call data ('+e.message+').','bad'));});}
 load(); setInterval(load,10000);
})();
</script>
"""


def render_admin(cfg, cache, sfu_status=""):
    return """<!doctype html><html><head><meta charset="utf-8"><title>Watch Party — Admin</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 body{{background:#16161a;color:#eee;font:14px/1.4 system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem}}
 label{{display:block;margin:14px 0 4px;font-weight:600}}
 input[type=text],input[type=number],textarea{{width:100%;box-sizing:border-box;padding:8px;border-radius:6px;
   border:1px solid #444;background:#111;color:#eee;font:inherit}}
 textarea{{resize:vertical}} .row{{display:flex;gap:8px;align-items:center}} .row input[type=checkbox]{{width:auto}}
 button{{margin-top:18px;padding:9px 16px;border:0;border-radius:6px;background:#3b82f6;color:#fff;cursor:pointer;font:inherit}}
 #preview span{{font-size:22px;margin-right:4px}} #msg{{margin-top:12px}}
 .snip{{background:#111;border:1px solid #333;border-radius:6px;padding:8px;display:block;white-space:pre-wrap;word-break:break-all}}
</style></head><body>
<h1>Watch Party — Admin</h1>
<form id="adminForm">
<label>Instance name</label><input id="instanceName" type="text" value="{name}">
<label>Reaction emoji (space-separated)</label><input id="reactionSet" type="text" value="{reactions}">
<div id="preview"></div>
<label>7TV emotes</label>
<div class="row"><input id="sevenEnabled" type="checkbox" {seven_checked}><span>enabled</span></div>
<label>Emote-set IDs (one per line, up to 20 — top line wins on name conflicts; use <code>global</code> for the built-in 7TV set)</label>
<textarea id="sevenSetIds" rows="4" placeholder="global">{seven_setids}</textarea>
<button id="refreshEmotes" type="button" style="background:#6b7280">Refresh emotes</button>
<div style="font-size:12px;opacity:.7;margin-top:6px">{status}</div>
<div id="refreshMsg" style="margin-top:8px"></div>
<label>History size (messages kept per room)</label><input id="historySize" type="number" min="1" max="500" value="{history}">
<label>Call participant limit (empty = no limit)</label><input id="callMaxMembers" type="number" min="2" max="20" value="{call_max}">
<label>Call routing</label>
<div class="row"><input id="callSfu" type="checkbox" {sfu_checked}><span>Route calls through this server (LiveKit) — each person uploads once; falls back to direct calls on any trouble</span></div>
<div style="font-size:12px;opacity:.7;margin-top:6px">{sfu_status}</div>
<label>Party copies</label>
<div class="row"><input id="partyCopies" type="checkbox" {copies_checked}><span>Let viewers download a movie ahead of a party and play their copy instead of streaming it (desktop Chrome/Edge over HTTPS; uses each viewer's Jellyfin download permission)</span></div>
<div style="font-size:12px;opacity:.7;margin-top:6px">Most movies need converting for the browser (picture copied, sound to AAC). While a viewer downloads a conversion, Jellyfin holds a full-size temporary copy on this server (a 4K movie is 50–80 GB), so only one conversion runs at a time; the copy is deleted when that download ends.</div>
<label>Jellyfin address for party rooms (as viewers' browsers reach it, e.g. https://jellyfin.example.ts.net; empty = no rooms)</label><input id="jellyfinPublicUrl" type="text" value="{jf_public}">
<label>Party room kept after everyone leaves (minutes)</label><input id="roomGraceMin" type="number" min="2" max="10080" value="{room_grace}">
<div style="font-size:12px;opacity:.7;margin-top:6px">A party room's chat and where the movie was stay this long once the last viewer leaves; a link opened later starts fresh (from Jellyfin's resume position).</div>
<button id="save" type="button">Save</button>
</form>
<div id="msg"></div>
{calls}
<h2>Loader snippet</h2>
<p>Paste this into the <b>JavaScript-Injector</b> plugin (it runs entries as JavaScript — this is a JS loader, not an HTML &lt;script&gt; tag):</p>
<div class="snip" id="snippet"></div>
<script>
 var $=function(id){{return document.getElementById(id)}};
 function renderPreview(){{
   $('preview').innerHTML='';
   $('reactionSet').value.trim().split(/\\s+/).forEach(function(e){{
     if(!e)return; var s=document.createElement('span'); s.textContent=e; $('preview').appendChild(s);
   }});
 }}
 $('reactionSet').addEventListener('input',renderPreview); renderPreview();
 var base=location.origin+location.pathname.replace(/\\/admin$/,'');
 $('snippet').textContent="(function(){{if(window.__wpChatLoaded)return;window.__wpChatLoaded=true;"+
   "window.__WATCHPARTY_BASE="+JSON.stringify(base)+";var s=document.createElement('script');"+
   "s.src=window.__WATCHPARTY_BASE+'/chat-overlay.js';s.async=true;document.head.appendChild(s);}})();";
 $('save').addEventListener('click',function(){{
   var payload={{instanceName:$('instanceName').value,
     reactionSet:$('reactionSet').value.trim().split(/\\s+/).filter(Boolean),
     sevenTv:{{enabled:$('sevenEnabled').checked,setIds:$('sevenSetIds').value.split('\\n').map(function(s){{return s.trim();}}).filter(Boolean)}},
     historySize:parseInt($('historySize').value,10),
     callMaxMembers:($('callMaxMembers').value.trim()===''?null:Number($('callMaxMembers').value)),
     callSfu:$('callSfu').checked,
     partyCopies:$('partyCopies').checked,
     roomGraceMin:parseInt($('roomGraceMin').value,10),
     jellyfinPublicUrl:$('jellyfinPublicUrl').value.trim()}};
   fetch('',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify(payload)}})
     .then(function(r){{return r.json().then(function(j){{return {{ok:r.ok,j:j}}}})}})
     .then(function(res){{ $('msg').textContent=res.ok?'Saved.':('Error: '+(res.j.error||'failed'));
       $('msg').style.color=res.ok?'#4ade80':'#f87171'; }});
 }});
 $('refreshEmotes').addEventListener('click',function(){{
   fetch(location.pathname.replace(/\\/$/,'')+'/refresh-emotes',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:'{{}}'}}).then(function(r){{return r.json();}}).then(function(j){{
     $('refreshMsg').textContent=j.ok?(j.changed?('Updated to rev '+j.emoteRev+' — '+j.count+' emotes; live viewers already have it.'):(j.count+' emotes, unchanged.')):'Refresh failed';
     $('refreshMsg').style.color=j.ok?'#4ade80':'#f87171';
   }}).catch(function(){{ $('refreshMsg').textContent='Refresh failed'; $('refreshMsg').style.color='#f87171'; }});
 }});
</script></body></html>""".format(
        name=_esc(cfg["instanceName"]), reactions=_esc(" ".join(cfg["reactionSet"])),
        seven_checked=("checked" if cfg["sevenTv"]["enabled"] else ""),
        seven_setids=_esc("\n".join(cfg["sevenTv"]["setIds"])),
        history=int(cfg["historySize"]), status=_esc(_emote_status(cache)),
        call_max=("" if cfg.get("callMaxMembers") is None else int(cfg["callMaxMembers"])),
        sfu_checked=("checked" if cfg.get("callSfu") else ""), sfu_status=_esc(sfu_status),
        copies_checked=("checked" if cfg.get("partyCopies") else ""),
        room_grace=int(cfg.get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])),
        jf_public=_esc(cfg.get("jellyfinPublicUrl", "")),
        calls=_ADMIN_CALLS)


async def refresh_emotes(app):
    """One refresh cycle. Persists the new rev and tells every connected client, but only
    when the resolved map actually changed.

    If config.json on disk was rejected at startup (config_state.on_disk_ok False -- see
    make_app), skip the save: make_app's log promises the operator their bad file is left
    untouched to fix, and the poll loop's first refresh always looks like a change ({} ->
    populated), so without this guard that promise breaks within seconds of every restart.
    The in-memory rev still advances and the map is still broadcast/served either way --
    losing rev persistence in that degraded state is harmless, since clients compare rev
    with !==, not >, so a rev that resets on restart still triggers a refetch.
    """
    fetcher = app["emote_fetch"]
    if fetcher is None:
        return False
    cfg, cache = app["config"], app["emotes"]
    stv = cfg.get("sevenTv", {})
    changed = await cache.refresh(fetcher, stv.get("setIds", []), stv.get("enabled", True))
    if not changed:
        return False
    cfg["emoteRev"] = cache.rev
    state = app["config_state"]
    if state["on_disk_ok"]:
        try:
            cfgmod.save_config(app["config_path"], cfg)
        except OSError as e:
            log.warning("cannot persist emoteRev (%s); serving new map anyway", e)
    elif not state["warned_unpersisted"]:
        log.warning("not persisting emoteRev: config.json on disk is invalid and was left "
                    "untouched for the operator to fix; serving the new map from memory only")
        state["warned_unpersisted"] = True
    await app["hub"].broadcast_all({"type": "emotes", "rev": cache.rev})
    log.info("emotes updated rev=%d count=%d", cache.rev, len(cache.merged))
    return True


def _next_poll_delay(app):
    """Seconds to wait before the next refresh attempt.

    Short (EMOTE_RETRY_SEC) after a cycle that failed outright or partially --
    EmoteCache.last_error stays set until a fully-clean cycle clears it. Long
    (EMOTE_POLL_SEC) after a clean success OR while 7TV is administratively disabled.
    Keyed on last_error rather than last_ok: the disabled branch of EmoteCache.refresh
    clears last_error but never sets last_ok, so keying on last_ok would poll every
    EMOTE_RETRY_SEC forever whenever an operator turns 7TV off.

    The retry DOUBLES per consecutive failed cycle, capped at EMOTE_POLL_SEC. A transient
    outage still gets its fast retry, but a PERMANENTLY broken set -- a typo pasted into
    /admin, or a set deleted upstream -- decays back to the normal cadence instead of
    hammering 7tv.io every minute forever. That case is easy to miss because last_error is
    set when ANY of up to 20 ids fails: the healthy sets keep resolving and emotes look
    fine, while the poll runs ~1440 times a day instead of 72.

    min() with EMOTE_POLL_SEC also covers a second case: WATCHPARTY_EMOTE_POLL_SEC is an
    operator-tunable env var (see README), so nothing stops it being set below
    EMOTE_RETRY_SEC -- without the min() a failed cycle would then wait LONGER than a
    healthy one, which is backwards. The exponent is clamped before shifting so a very long
    outage can't build an astronomically large intermediate.
    """
    cache = app["emotes"]
    if cache.last_error:
        streak = max(1, min(cache.fail_streak, 20))
        return min(EMOTE_RETRY_SEC * (2 ** (streak - 1)), EMOTE_POLL_SEC)
    return EMOTE_POLL_SEC


async def _emote_poll_loop(app):
    """Refresh once immediately (so the first viewer gets a warm map), then on an interval."""
    while True:
        try:
            await refresh_emotes(app)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.warning("emote poll failed: %s", e)
        await asyncio.sleep(_next_poll_delay(app))


async def _emote_ctx(app):
    """Owns the 7TV ClientSession + poll task for the app's lifetime."""
    session = None
    if app["emote_fetch"] is None and app["emote_poll"]:
        session = aiohttp.ClientSession()
        app["emote_fetch"] = emotesmod.http_fetcher(session)
    task = asyncio.create_task(_emote_poll_loop(app)) if app["emote_poll"] else None
    yield
    if task is not None:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    if session is not None:
        await session.close()


async def _history_ctx(app):
    app["hub"].restore_history()
    yield
    app["hub"].flush_history()


async def _profiles_ctx(app):
    """Persist what is still waiting: a debounced save, and `seen` bumps touch() left in memory."""
    yield
    app["hub"].flush_profiles()


async def _run_tailscale_status():
    # CLI first: it works on plain-tailscaled hosts (Linux/Docker) and — on macOS — from
    # a launchd agent whose job root is /bin/zsh (TCC `responsible=` inherits zsh's FDA;
    # such an agent wraps python in zsh). It
    # reports errors on STDOUT, so gate on the payload looking like JSON.
    cli_err = None
    try:
        proc = await asyncio.create_subprocess_exec(
            TAILSCALE_BIN, "status", "--json",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        out, err = await asyncio.wait_for(proc.communicate(), timeout=10)
        if out.lstrip().startswith(b"{"):
            return out.decode("utf-8", "replace")
        cli_err = "rc=%s out=%r err=%r" % (proc.returncode, out[:120], err[:120])
    except (OSError, asyncio.TimeoutError) as e:
        cli_err = repr(e)
    # Fallback: the GUI's LocalAPI via the sameuserproof port+token.
    proof = await _zsh_proof_path()
    target = parse_proof_name(os.path.basename(proof)) if proof else None
    if not target:
        raise RuntimeError("tailscale CLI failed (%s) and no LocalAPI proof" % cli_err)
    port, token = target
    # LocalAPI refuses a non-loopback Host header (DNS-rebinding guard), so via a host
    # alias present as localhost.
    headers = {} if TS_LOCALAPI_HOST == "127.0.0.1" else {"Host": "localhost:%d" % port}
    timeout = aiohttp.ClientTimeout(total=10)
    async with aiohttp.ClientSession(timeout=timeout) as s:
        async with s.get("http://%s:%d/localapi/v0/status" % (TS_LOCALAPI_HOST, port),
                         auth=aiohttp.BasicAuth("", token), headers=headers) as r:
            if r.status != 200:
                raise RuntimeError("localapi status HTTP %s" % r.status)
            return await r.text()


async def _net_poll_loop(app):
    state = {"prev": None, "prev_t": 0.0}
    warned = False
    while True:
        await asyncio.sleep(NET_SAMPLE_S)
        # Idle: skip the subprocess entirely. The baseline goes stale while idle and
        # net_sample_once re-baselines on resume instead of emitting a giant delta.
        # "Busy" = a chat client connected (parties) OR fresh player telemetry (solo
        # viewers — the dashboard wants their wire numbers too).
        if (not any(r.clients for r in app["hub"].rooms.values())
                and not live_active(app["live"])):
            continue
        try:
            await net_sample_once(state, _run_tailscale_status, app["telemetry_path"],
                                  live=app["live"])
            warned = False
        except asyncio.CancelledError:
            raise
        except Exception as e:
            if not warned:
                log.warning("net sampler pass failed (%s); retrying quietly", e)
                warned = True


async def _net_ctx(app):
    """Owns the wire-truth sampler task. Every environment probe happens inside the
    task's passes — nothing TCC-touchable may run at startup (see _zsh_proof_path)."""
    if not NET_SAMPLER:
        log.info("net sampler off (WATCHPARTY_NET_SAMPLER); no wire-truth rows")
        yield
        return
    task = asyncio.create_task(_net_poll_loop(app))
    yield
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass


def create_app(cfg, config_path, admin_pw, emote_fetcher=None, emote_poll=False,
               config_on_disk_ok=True, profiles_path=None, telemetry_path=None,
               admin_check=None, sfu=None, history_path=None, identity_check=None, copy_cleanup=None,
               copy_notify=None, audio_cmd=False, copy_cache_dir=None, copy_cache_bytes=None, copy_access=None):
    """The whole server. Every *_path left None keeps that state in memory only (tests);
    identity_check None trusts each hello's user name (see Hub.identify; make_app wires Jellyfin)."""
    app = web.Application()
    app["config"] = cfg
    app["config_path"] = config_path
    app["admin_pw"] = admin_pw
    app["telemetry_path"] = telemetry_path
    # A dict for the same frozen-Application reason as config_state below.
    app["telemetry_state"] = {"times": deque(), "warned": False}
    # /live.json state (dicts, same reason) + the Jellyfin admin-token verifier, injectable
    # for tests (default asks the real Jellyfin at JELLYFIN_URL).
    app["live"] = {"clients": {}, "peers": {}}
    app["admin_cache"] = {}
    app["admin_check"] = admin_check or jellyfin_is_admin
    # party copies: the one conversion slot, how a lapsed booking's encoding is stopped, and where
    # its notices go (both injectable for tests; defaults: the real Jellyfin, ntfy when configured)
    app["copy_slot"] = CopySlot()
    app["copy_cleanup"] = copy_cleanup or jellyfin_stop_encoding
    app["copy_notify"] = copy_notify or (ntfy_publish if NTFY_URL else None)
    app["copy_ended"] = {}                  # (user, item) -> when that copy's last booking ended
    app["copy_tasks"] = set()
    # the copy cache (copy_cache_dir None or 0 bytes: off, each tab fetches its own from Jellyfin)
    cap = COPY_CACHE_GB * 1e9 if copy_cache_bytes is None else copy_cache_bytes
    app["copy_cache"] = None
    if copy_cache_dir and cap > 0:
        try:
            app["copy_cache"] = CopyCache(copy_cache_dir, cap).load()
        except OSError as e:                # (an unwritable data dir must not take the chat down)
            log.warning("copy cache off: can't use %s (%s)", copy_cache_dir, e)
    app["copy_access"] = copy_access or jellyfin_can_see
    # live audio beside a copy: the ffmpeg command prefix (False = find ffmpeg; None = none: off)
    app["audio_cmd"] = find_ffmpeg() if audio_cmd is False else audio_cmd
    app["audio_burst"] = None                # does it take -readrate_initial_burst (asked at start)
    app["audio_tickets"] = {}
    store = profilesmod.ProfileStore(profiles_path).load()
    if store.recovered:
        log.warning("profiles.json was unreadable; moved to %s and started empty", store.recovered)
    if store.dropped:
        log.warning("dropped %d malformed profile entries", store.dropped)
    app["profiles"] = store
    calllog = calltel.CallLog(app["telemetry_path"])
    calllog.load_tail()                     # a deploy must not blank the admin Calls section
    app["sfu"] = sfu if sfu is not None else Sfu()
    app["sfu_socks"] = set()                # open /sfu signaling proxies (closed on shutdown)
    app["hub"] = Hub(cfg, profiles=store, calllog=calllog, sfu=app["sfu"], history=HistoryStore(history_path),
                     identify=identity_check)
    # A dict, not a bare key, because aiohttp freezes the Application mapping once the
    # runner starts -- app[...] = ... after that point is deprecated (a warning on 3.x, an
    # error later). Mutating this dict's
    # values (from refresh_emotes / admin_post) stays legal for the app's whole lifetime.
    # config_on_disk_ok=False means make_app found an invalid config.json on disk and
    # deliberately left it alone for the operator to fix (see make_app); refresh_emotes
    # must not clobber it with defaults just because the poll loop ran.
    app["config_state"] = {"on_disk_ok": config_on_disk_ok, "warned_unpersisted": False}
    # rev is seeded from config so it stays monotonic across restarts. The first refresh
    # after a restart always looks like a change and bumps it once — accepted, since a
    # restart already drops every WS client.
    app["emotes"] = emotesmod.EmoteCache(rev=cfg.get("emoteRev", 0))
    app["hub"].emotes = app["emotes"]
    app["hub"].build = web_build()
    app["emote_fetch"] = emote_fetcher
    app["emote_poll"] = emote_poll
    app.cleanup_ctx.append(_emote_ctx)
    app.cleanup_ctx.append(_profiles_ctx)
    app.cleanup_ctx.append(_history_ctx)
    app.cleanup_ctx.append(_net_ctx)
    app.cleanup_ctx.append(_copy_slot_ctx)
    app.cleanup_ctx.append(_audio_ctx)
    app.cleanup_ctx.append(_copy_cache_ctx)
    app.on_shutdown.append(_close_sockets)
    app.on_shutdown.append(_audio_shutdown)
    app.on_shutdown.append(_copy_cache_shutdown)
    app.add_routes([
        web.get("/healthz", healthz),
        web.get("/", room_page),
        web.get("/rooms.json", rooms_json),
        web.post("/rooms", rooms_create),
        web.delete("/rooms/{rid}", rooms_delete),
        web.get("/room", room_page),
        web.get("/room/{rid}", room_page),
        web.get("/config.json", config_json),
        web.get("/emotes.json", emotes_json),
        web.get("/ws", ws_handler),
        web.get("/admin", admin_get),
        web.post("/admin", admin_post),
        web.post("/admin/refresh-emotes", admin_refresh_emotes),
        web.get("/admin/calls.json", admin_calls_json),
        web.post("/telemetry", telemetry_post),
        web.options("/telemetry", telemetry_options),
        web.get("/live.json", live_json),
        web.options("/live.json", live_options),
        web.get("/copies/slot", copies_slot_get),
        web.post("/copies/slot", copies_slot_post),
        web.options("/copies/slot", copies_slot_options),
        web.post("/copies/audio/ticket", copies_audio_ticket),
        web.options("/copies/audio/ticket", copies_slot_options),
        web.get("/copies/audio", copies_audio),
        web.get("/copies/file", copies_file),
        web.get(SFU_PATH, sfu_root),
        web.get(SFU_PATH + "/{tail:.*}", sfu_proxy),
        web.options(SFU_PATH + "/{tail:.*}", sfu_options),
    ] + [web.get("/" + name, _web_asset(name)) for name in _WEB_ASSETS])
    return app


def make_app():
    cfg = cfgmod.load_config(CONFIG_PATH)
    config_on_disk_ok = True
    if not os.path.exists(CONFIG_PATH):
        try:
            cfgmod.save_config(CONFIG_PATH, cfg)
        except OSError as e:
            log.warning("cannot write %s (%s); running with in-memory defaults. "
                        "If you bind-mount a host dir, make it writable by uid 1000.", CONFIG_PATH, e)
    else:
        try:
            with open(CONFIG_PATH, encoding="utf-8") as f:
                _, err = cfgmod.validate_config(json.load(f))
            if err:
                log.warning("config.json rejected (%s); running with defaults until fixed/saved", err)
                config_on_disk_ok = False
        except Exception:
            log.warning("config.json unreadable/invalid JSON; running with defaults until fixed/saved")
            config_on_disk_ok = False
    return create_app(cfg, CONFIG_PATH, ADMIN_PW, emote_poll=True,
                      config_on_disk_ok=config_on_disk_ok, profiles_path=PROFILES_PATH,
                      history_path=HISTORY_PATH, telemetry_path=TELEMETRY_PATH,
                      identity_check=jellyfin_whoami if JELLYFIN_AUTH else None,
                      copy_cache_dir=os.path.join(os.path.dirname(os.path.abspath(CONFIG_PATH)), "copies"))


def main():
    log.info("watchparty server on %s:%d (config=%s, profiles=%s, admin=%s, jellyfin-auth=%s)",
             HOST, PORT, CONFIG_PATH, PROFILES_PATH, "on" if ADMIN_PW else "DISABLED",
             JELLYFIN_URL if JELLYFIN_AUTH else "OFF")
    web.run_app(make_app(), host=HOST, port=PORT, print=None, access_log_class=AccessLog)


if __name__ == "__main__":
    main()
