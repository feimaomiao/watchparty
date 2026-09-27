#!/usr/bin/env python3
"""Watch Party chat server (aiohttp): one port for overlay assets, WebSocket, and admin."""
import asyncio, base64, hashlib, hmac, json, logging, os, re, time
import glob as globmod
from collections import deque

import aiohttp
from aiohttp import web, WSMsgType

import config as cfgmod
import emotes as emotesmod
import profiles as profilesmod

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
LIVE_CLIENT_TTL_S = 600      # a client with no telemetry for this long drops out of the view
LIVE_STALL_WINDOW_S = 600    # stalls are counted over this window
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
EMOTE_POLL_SEC = int(os.environ.get("WATCHPARTY_EMOTE_POLL_SEC", "1200"))   # 20 min
EMOTE_RETRY_SEC = 60   # retry interval after a failed/partial refresh cycle -- a transient
                       # 7TV outage at startup would otherwise leave every viewer without
                       # emotes for up to EMOTE_POLL_SEC, a regression from the old
                       # per-browser fetch (which retried on every page load)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("watchparty")

# Control chars (incl. newlines) in a client-supplied username would let it forge log lines.
_CTRL_CHARS = re.compile(r"[\x00-\x1f\x7f]")


def _clean_field(value, cap):
    """Client-supplied display string -> ctrl chars removed, trimmed, capped ('' if absent)."""
    return _CTRL_CHARS.sub("", str(value or "")).strip()[:cap]


def _coerce_pos(value):
    """Client playback position (seconds) -> clamped int in [0, 360000], or None if absent/invalid."""
    if value is None:
        return None
    try:
        n = int(float(value))
    except (TypeError, ValueError):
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
    400, and Room.next_id() restarts at 1 once a room empties -- so an id reference would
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
_TEL_TYPES = {"stall", "error", "sample", "abr"}   # "net" is server-generated, never accepted here
_TEL_STR = {"ts": 40, "user": 64, "item": 120, "src": 200, "srcKind": 16,
            "hint": 24, "effectiveType": 8,
            # Jellyfin DeviceId (base64 UA + timestamp, ~170 chars on Chrome): the join key
            # between a telemetry row and a dashboard session card.
            "deviceId": 256,
            # abr-lite (web/abr-lite.js): what the client-side bitrate controller did and why
            "action": 12, "reason": 16}
_TEL_NUM = {"pos", "aheadAtStall", "ingestRate", "durationMs", "sinceSeekMs",
            "downlink", "rtt", "errorCode",
            "ahead", "rate", "sinceLastMs", "playbackRate", "readyState",
            "droppedFrames", "totalFrames",
            "probeMs",   # client-measured HTTP round trip to this server (min of last 3)
            # abr-lite: bitrates travel as kbps so 120 Mbps (120000) stays inside the 1e7 bound
            "fromKbps", "toKbps", "pipeKbps", "contentKbps", "headroom", "tte", "holdS", "frags"}
_TEL_BOOL = ("recovered", "paused", "seeked", "syncplay", "restoreAuto")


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
        except (TypeError, ValueError):
            continue
        if n != n or n < -1e7 or n > 1e7:   # NaN or absurd
            continue
        rec[key] = int(n) if n == int(n) else round(n, 2)
    for key in _TEL_BOOL:
        if key in data:
            rec[key] = bool(data[key])
    return rec, None


def append_telemetry(path, rec):
    """Append one JSONL row, rotating path -> path.1 once at TELEMETRY_MAX_BYTES.
    Raises OSError on an unwritable path (caller logs, warn-once)."""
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


def _display_name(rec):
    """Per-client record -> shown name (nickname if set, else pinned username)."""
    return (rec.get("nick") or "").strip() or rec.get("user")


class Room:
    def __init__(self, history):
        self.clients = {}              # ws -> {"user": str, "nick": str}
        self.history = deque(maxlen=int(history))
        self.typing = set()            # ws currently composing
        self._seq = 0

    def next_id(self):
        self._seq += 1
        return str(self._seq)

    def find(self, mid):
        """History entry with this id, or None once it has aged out of the buffer."""
        return next((e for e in self.history if e["id"] == mid), None)


class Hub:
    """Transport-agnostic room routing. `config` is the live config dict (read each use)."""
    def __init__(self, config, profiles=None):
        self.config = config
        self.rooms = {}
        # Nickname + color, persisted. Replaces the old process-lifetime `nicks` dict: a
        # deploy kickstarts the agent, and losing everyone's identity on every ship was the
        # whole reason this exists.
        self.profiles = profiles if profiles is not None else profilesmod.ProfileStore(None)
        self._profile_warned_unpersisted = False  # mirrors config_state.warned_unpersisted below

    def _note_profile_persist(self, user):
        """Warn once on the transition into a failing profiles.json -- not on every nick/color
        write, or an unwritable path floods the log. Mirrors refresh_emotes' use of
        config_state["warned_unpersisted"]. This failure is otherwise silent: each browser
        re-seeds nick/color from localStorage on every hello, so a single-device session looks
        and survives restarts fine either way -- the only real symptom is that cross-device
        sync, the entire point of profiles.json, never happens."""
        if self.profiles.last_error:
            if not self._profile_warned_unpersisted:
                log.warning("cannot persist profile for user=%s (%s); nickname/color changes "
                            "will not survive a restart or sync to their other devices",
                            user, self.profiles.last_error)
                self._profile_warned_unpersisted = True
        else:
            self._profile_warned_unpersisted = False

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
            await self._send(room, ws, data)

    def room(self, group):
        r = self.rooms.get(group)
        if r is None:
            r = self.rooms[group] = Room(self.config.get("historySize", 50))
        return r

    def _present(self, room):
        out, seen = [], set()
        for rec in room.clients.values():
            u = rec["user"]
            if u in seen:
                continue
            seen.add(u)
            out.append(_display_name(rec))
        return out

    def _typing_payload(self, room):
        users = []
        for ws in room.typing:
            rec = room.clients.get(ws)
            if rec is not None:
                users.append({"user": rec["user"], "name": _display_name(rec)})
        return {"type": "typing", "users": users}

    @staticmethod
    async def _send(room, ws, data):
        """Send one frame; a connection that can't take it is dropped from the room."""
        try:
            await ws.send_str(data)
        except Exception:
            room.clients.pop(ws, None)

    async def _broadcast(self, room, obj, exclude=None):
        data = json.dumps(obj)
        for ws in list(room.clients):
            if ws is not exclude:
                await self._send(room, ws, data)

    async def broadcast_all(self, obj):
        """Send to every client in every room. Used for emote-map invalidation, which is
        room-independent — unlike chat, which is always scoped to one room."""
        for room in list(self.rooms.values()):
            await self._broadcast(room, obj)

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

    async def handle(self, ws, ip=""):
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
            if hello.get("type") != "hello" or not hello.get("groupId"):
                await ws.send_str(json.dumps({"type": "error", "reason": "bad-hello"}))
                return
            group = str(hello["groupId"])
            user = _clean_field(hello.get("user"), 64) or "guest"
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
                self.profiles.set_nick(user, nick)
                self._note_profile_persist(user)
            if not self.profiles.has(user, "color") and seed_color:
                color = seed_color
                self.profiles.set_color(user, color)
                self._note_profile_persist(user)
            self.profiles.touch(user)
            room = self.room(group)
            room.clients[ws] = {"user": user, "nick": nick, "color": color, "ip": ip, "lat": lat}
            await ws.send_str(json.dumps({
                "type": "joined", "room": group, "you": user,
                "nick": nick,
                "color": color,
                "history": [hist_wire(e) for e in room.history],
                "present": self._present(room),
                "reactionSet": list(self.config.get("reactionSet", [])),
                "emoteRev": self.config.get("emoteRev", 0),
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
                if mtype == "react":
                    emoji = m.get("emoji")
                    mid = str(m.get("id") or "")
                    if emoji not in self.config.get("reactionSet", []):
                        continue
                    entry = room.find(mid)
                    if entry is None:
                        continue
                    toggle_reaction(entry["reactions"], emoji, user)
                    await self._broadcast(room, {
                        "type": "react", "id": mid, "emoji": emoji,
                        "users": sorted(entry["reactions"].get(emoji, set())),
                    })
                    continue
                if mtype == "nick":
                    rec = room.clients.get(ws)
                    if rec is not None:
                        self.profiles.set_nick(user, _clean_field(m.get("nick"), 64))
                        self._note_profile_persist(user)
                        await self._send_profile(room, user)
                        await self._broadcast(room, {"type": "present", "users": self._present(room)})
                    continue
                if mtype == "color":
                    rec = room.clients.get(ws)
                    if rec is not None:
                        self.profiles.set_color(user, _normalize_color(m.get("color")))
                        self._note_profile_persist(user)
                        await self._send_profile(room, user)
                    continue
                if mtype == "typing":
                    if m.get("state"):
                        room.typing.add(ws)
                    else:
                        room.typing.discard(ws)
                    await self._broadcast(room, self._typing_payload(room))
                    continue
                if mtype != "msg":
                    continue
                text = str(m.get("text", "")).strip()[:2000]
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
                await self._broadcast(room, {"type": "msg", **hist_wire(entry)})
        except Exception as e:
            log.info("conn closed/err: %s", e)
        finally:
            if pinger is not None:
                pinger.cancel()
            if room is not None and ws in room.clients:
                room.clients.pop(ws, None)
                room.typing.discard(ws)
                await self._broadcast(room, {"type": "present", "users": self._present(room)})
                await self._broadcast(room, self._typing_payload(room))
                log.info("leave group=%s user=%s clients=%d", group, user, len(room.clients))
                if not room.clients:
                    self.rooms.pop(group, None)


# ---- HTTP routes ----
async def ws_handler(request):
    # autoping off so Hub.handle sees the pongs it times; it answers pings itself.
    ws = web.WebSocketResponse(heartbeat=20, autoping=False)
    await ws.prepare(request)
    # Same client-IP rule as /telemetry: tailscale serve puts the tailnet IP in XFF.
    ip = _CTRL_CHARS.sub("", str(request.headers.get("X-Forwarded-For")
                                 or request.remote or ""))[:64]
    await request.app["hub"].handle(ws, ip=ip)
    return ws


async def config_json(request):
    # no-cache: the overlay must always read the CURRENT config (set id, emoteRev, etc.).
    # CORS: the overlay runs on the Jellyfin origin and fetch()es this cross-origin — unlike
    # <script>/<img>/WebSocket, fetch() requires Access-Control-Allow-Origin. The endpoint is
    # public + cookie-less, so "*" is safe.
    return web.json_response(cfgmod.public_subset(request.app["config"]),
                             headers={"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"})


async def emotes_json(request):
    """The resolved 7TV emote map. ETagged on the map hash so repeat page loads are a
    cheap 304 — the global set is ~1500 emotes. CORS "*" for the same reason as
    /config.json: the overlay fetch()es this from the Jellyfin origin."""
    cache = request.app["emotes"]
    etag = '"%s"' % cache.hash
    headers = {"ETag": etag, "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers=headers)
    resp = web.json_response(cache.snapshot(), headers=headers)
    resp.enable_compression()
    return resp


async def healthz(request):
    return web.Response(text="ok")


# no-cache: the browser keeps a copy but revalidates each load (304 when unchanged),
# so overlay updates propagate without a hard reload / SW-unregister. ACAO: the overlay
# loads its stylesheet in CORS mode so the chat popout can copy the rules (public files).
_OVERLAY_HEADERS = {"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"}


# Everything the Jellyfin page loads from us, served from web/ at the same basename.
_WEB_ASSETS = ("chat-overlay.js", "chat-overlay.css", "stall-telemetry.js", "dash-live.js",
               "abr-lite.js")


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
    body = await request.read()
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
    if rec["type"] == "stall":
        log.info("telemetry stall user=%s item=%s pos=%s ahead=%s rate=%s dur=%sms hint=%s",
                 rec.get("user", "?"), rec.get("item", "?"), rec.get("pos"),
                 rec.get("aheadAtStall"), rec.get("ingestRate"),
                 rec.get("durationMs"), rec.get("hint"))
    return web.Response(status=204, headers=_TEL_CORS)


# ---- /live.json: the dashboard decoration's data ----

_LIVE_CORS = {"Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "GET",
              # The custom header is what makes the browser preflight; allow exactly it.
              "Access-Control-Allow-Headers": "X-Emby-Token",
              "Cache-Control": "no-store"}
_TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]{8,256}$")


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
        if hmac.compare_digest(supplied, pw):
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
    return web.Response(text=render_admin(request.app["config"], request.app["emotes"]),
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
    cfg, err = cfgmod.validate_config(data)
    if err:
        return web.json_response({"error": err}, status=400)
    cfg["emoteRev"] = request.app["config"].get("emoteRev", 0)   # form doesn't submit it; keep current
    before = json.dumps(request.app["config"].get("sevenTv"), sort_keys=True)
    cfgmod.save_config(request.app["config_path"], cfg)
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


async def admin_refresh_emotes(request):
    """Poll 7TV now. Live viewers get the new map over the WebSocket if it changed --
    this is the manual escape hatch for "I just added an emote and don't want to wait
    for the poll"."""
    guard = _admin_guard(request)
    if guard is not None:
        return guard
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


def render_admin(cfg, cache):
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
<button id="save" type="button">Save</button>
</form>
<div id="msg"></div>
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
     callMaxMembers:($('callMaxMembers').value.trim()===''?null:Number($('callMaxMembers').value))}};
   fetch('',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify(payload)}})
     .then(function(r){{return r.json().then(function(j){{return {{ok:r.ok,j:j}}}})}})
     .then(function(res){{ $('msg').textContent=res.ok?'Saved.':('Error: '+(res.j.error||'failed'));
       $('msg').style.color=res.ok?'#4ade80':'#f87171'; }});
 }});
 $('refreshEmotes').addEventListener('click',function(){{
   fetch(location.pathname.replace(/\\/$/,'')+'/refresh-emotes',{{method:'POST'}}).then(function(r){{return r.json();}}).then(function(j){{
     $('refreshMsg').textContent=j.ok?(j.changed?('Updated to rev '+j.emoteRev+' — '+j.count+' emotes; live viewers already have it.'):(j.count+' emotes, unchanged.')):'Refresh failed';
     $('refreshMsg').style.color=j.ok?'#4ade80':'#f87171';
   }}).catch(function(){{ $('refreshMsg').textContent='Refresh failed'; $('refreshMsg').style.color='#f87171'; }});
 }});
</script></body></html>""".format(
        name=_esc(cfg["instanceName"]), reactions=_esc(" ".join(cfg["reactionSet"])),
        seven_checked=("checked" if cfg["sevenTv"]["enabled"] else ""),
        seven_setids=_esc("\n".join(cfg["sevenTv"]["setIds"])),
        history=int(cfg["historySize"]), status=_esc(_emote_status(cache)),
        call_max=("" if cfg.get("callMaxMembers") is None else int(cfg["callMaxMembers"])))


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


async def _profiles_ctx(app):
    """Persist `seen` bumps that touch() left in memory."""
    yield
    app["profiles"].flush()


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
               admin_check=None):
    app = web.Application()
    app["config"] = cfg
    app["config_path"] = config_path
    app["admin_pw"] = admin_pw
    app["telemetry_path"] = telemetry_path or TELEMETRY_PATH
    # A dict for the same frozen-Application reason as config_state below.
    app["telemetry_state"] = {"times": deque(), "warned": False}
    # /live.json state (dicts, same reason) + the Jellyfin admin-token verifier, injectable
    # for tests (default asks the real Jellyfin at JELLYFIN_URL).
    app["live"] = {"clients": {}, "peers": {}}
    app["admin_cache"] = {}
    app["admin_check"] = admin_check or jellyfin_is_admin
    store = profilesmod.ProfileStore(profiles_path).load()
    if store.recovered:
        log.warning("profiles.json was unreadable; moved to %s and started empty", store.recovered)
    if store.dropped:
        log.warning("dropped %d malformed profile entries", store.dropped)
    app["profiles"] = store
    app["hub"] = Hub(cfg, profiles=store)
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
    app["emote_fetch"] = emote_fetcher
    app["emote_poll"] = emote_poll
    app.cleanup_ctx.append(_emote_ctx)
    app.cleanup_ctx.append(_profiles_ctx)
    app.cleanup_ctx.append(_net_ctx)
    app.add_routes([
        web.get("/healthz", healthz),
        web.get("/config.json", config_json),
        web.get("/emotes.json", emotes_json),
        web.get("/ws", ws_handler),
        web.get("/admin", admin_get),
        web.post("/admin", admin_post),
        web.post("/admin/refresh-emotes", admin_refresh_emotes),
        web.post("/telemetry", telemetry_post),
        web.options("/telemetry", telemetry_options),
        web.get("/live.json", live_json),
        web.options("/live.json", live_options),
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
                      config_on_disk_ok=config_on_disk_ok, profiles_path=PROFILES_PATH)


def main():
    log.info("watchparty server on %s:%d (config=%s, profiles=%s, admin=%s)",
             HOST, PORT, CONFIG_PATH, PROFILES_PATH, "on" if ADMIN_PW else "DISABLED")
    web.run_app(make_app(), host=HOST, port=PORT, print=None)


if __name__ == "__main__":
    main()
