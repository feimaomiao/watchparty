"""Playback telemetry (/telemetry), the admin dashboard's live view (/live.json), chat round trips,
and the Tailscale wire sampler."""

import asyncio
import json
import logging
import os
import re
import time
import glob as globmod
from collections import deque
import aiohttp
from aiohttp import web

from watchparty.identity import _TOKEN_RE, check_admin_token
from watchparty import wire
from watchparty.wire import _CTRL_CHARS, read_json_body

log = logging.getLogger("watchparty")
TELEMETRY_MAX_BYTES = 5 * 1024 * 1024  # single rotation to .1 at this size
TELEMETRY_BODY_MAX = 8192
TELEMETRY_RATE_PER_MIN = 120  # global, all clients; excess -> 429

# Wire-truth delivery sampler: while any chat client is connected, snapshot tailscale's
# per-peer byte counters and append "net" records beside the client telemetry. Client
# "sample" rows say what the player ingested; these say what the wire actually carried —
# the two disagreeing localizes a stall to the client vs the path.
TAILSCALE_BIN = os.environ.get("WATCHPARTY_TAILSCALE_BIN", "/Applications/Tailscale.app/Contents/MacOS/Tailscale")
# macOS GUI variant: the CLI is useless from launchd (it insists on finding/launching the
# GUI and prints "The Tailscale GUI failed to start" to STDOUT). The GUI publishes its
# LocalAPI as 127.0.0.1:<port> + basic-auth token in this "sameuserproof" file instead —
# re-globbed every pass because the GUI rewrites it (new port+token) on restart.
TS_PROOF_GLOB = os.environ.get("WATCHPARTY_TS_PROOF_GLOB") or os.path.expanduser(
    "~/Library/Group Containers/*.io.tailscale.ipn.macos/sameuserproof-*"
)
# Where that LocalAPI is reachable FROM THIS PROCESS: loopback natively; from a container
# on the Mac, the host alias (OrbStack/Docker Desktop: host.docker.internal).
TS_LOCALAPI_HOST = os.environ.get("WATCHPARTY_TS_LOCALAPI_HOST", "127.0.0.1")
# "off" skips the sampler entirely (no tailscale reachable, e.g. a container without the
# proof mounted); left on, an unreachable tailscale just warns once and emits no net rows.
NET_SAMPLER = os.environ.get("WATCHPARTY_NET_SAMPLER", "on").strip().lower() not in ("0", "off", "false", "no")
NET_SAMPLE_S = 20
NET_FLOOR_BYTES = 65536  # <64KB moved in a window = keepalive noise, skip
NET_BASELINE_MAX_S = NET_SAMPLE_S * 3  # older baseline (idle gap) -> re-baseline, no emit
LIVE_CLIENT_TTL_S = 600  # a client with no telemetry for this long drops out of the view
LIVE_CLIENTS_MAX = 512  # rows kept in the live view; /telemetry is unauthenticated
LIVE_STALL_WINDOW_S = 600  # stalls are counted over this window
LIVE_ACTIVE_S = 60  # telemetry this fresh keeps the wire sampler running (solo viewers
WS_RTT_KEEP = 6  # rolling window the median / jitter are taken over
WS_RTT_PENDING_MAX_S = 30  # an unanswered ping older than this is forgotten


# Telemetry field contract. Anything not listed here is dropped; every string is
# ctrl-stripped and truncated; every number is clamped. The client is untrusted by
# construction (the endpoint is as soft-access as the chat WS).
_TEL_TYPES = {
    "stall",
    "error",
    "sample",
    "abr",
    "startup",  # "net" is server-generated, never accepted here
    "syncplay",  # chat-overlay.js: how a page that dropped out of its SyncPlay group got back
    "copyshare",  # local-copy.js: a party copy downloading alongside a stream started/stopped
    "play",  # room-player.js: one load of the room's player, and why it isn't a copy
    "copy",  # local-copy.js: one download run of a party copy, how it ended and why
    "copyevent",  # local-copy.js: one change to the copies a browser holds (deleted, marked watched, cleaned up)
    "storage",  # local-copy.js: what the browser lets this site keep, and what's in use
    "copies",  # local-copy.js: what a browser holds (at start, and minutes after a change)
    "page",  # chat-overlay.js: a page started (which browser storage, which build); the server adds `ua`
    "jserror",
}  # chat-overlay.js: an uncaught error in one of this server's scripts
_TEL_STR = {
    "ts": 40,
    "user": 64,
    "item": 120,
    "src": 200,
    "srcKind": 16,
    "hint": 24,
    "effectiveType": 8,
    # play: the Jellyfin id beside `item`, the title
    "itemId": 32,
    # Jellyfin DeviceId (base64 UA + timestamp, ~170 chars on Chrome): the join key
    # between a telemetry row and a dashboard session card.
    "deviceId": 256,
    # abr-lite (web/abr-lite.js): what the client-side bitrate controller did and why;
    # syncplay: the rejoin's outcome and "how it started/what the queue needed"
    "action": 12,
    "reason": 16,
    # startup trace (stall-telemetry.js): what started the clock, and the requests seen
    # during it as "name@startMs+durMs;..." (paths are id-stripped, never carry a query)
    "trigger": 16,
    "res": 2000,
    # copyshare: which window the download used ("tail": the stream holds the rest of the
    # item; "mid": paced, under a deep bank)
    "mode": 8,
    # stall: what the viewer was doing (startup/seek/play), what ended it, and the SyncPlay
    # group's state at the start / the states it went through ("waiting>playing")
    "phase": 8,
    "endedBy": 12,
    "groupState": 12,
    "groupStates": 80,
    # copy: original | convert, where the bytes came from (cache | shared | jellyfin |
    # jellyfin-direct), and the failure in words
    "how": 8,
    "source": 16,
    "detail": 160,
    # copy: what ended each attempt that was resumed, "t+ran:kind:MB:flags;…" (local-copy.js
    # cutsNote), and the protocol this server's connection used when checked after a cut
    "cuts": 1500,
    "proto": 12,
    # copy: the page that downloaded it, room | jellyfin
    "page": 8,
    # sample: the connection the latency probe rode, n (a new one had to be opened) | r (reused)
    "probeConn": 2,
    # copy: what stopped a run (user | stream | other-tab | share:<why> | stream-only | delete | store)
    "stopBy": 24,
    # play: the language of the sound heard (`sound`)
    "soundLang": 8,
    # copies / copyevent / page: the store (browser | folder); copies: what's held, as
    # "name:state:MB[:w];…" (state d done, p partial, s stale, r a movie in pieces; w watched)
    "store": 8,
    "held": 1500,
    # page: the kind of page (room | jellyfin), the web build it started on, the User-Agent
    # (set by the server from the request, never the client's word)
    "kind": 8,
    "build": 16,
    "ua": 200,
    # jserror: the message, the script's file name, and the first stack lines (query strings stripped)
    "msg": 200,
    "file": 40,
    "stack": 600,
}
_TEL_NUM = {
    "pos",
    "aheadAtStall",
    "ingestRate",
    "durationMs",
    "sinceSeekMs",
    "sinceLoadMs",
    "downlink",
    "rtt",
    "errorCode",
    "ahead",
    "rate",
    "sinceLastMs",
    "playbackRate",
    "readyState",
    "droppedFrames",
    "totalFrames",
    "probeMs",  # client-measured HTTP round trip to this server (min of last 3)
    "hereS",  # a movie in pieces (srcKind "pieces"): unbroken seconds on disk past the playhead
    # abr-lite: bitrates travel as kbps so 120 Mbps (120000) stays inside the 1e7 bound
    "fromKbps",
    "toKbps",
    "pipeKbps",
    "contentKbps",
    "headroom",
    "tte",
    "holdS",
    "frags",
    # copyshare: the pace (0: unpaced) and what the spell brought down
    "rateKbps",
    "mb",
    # play: how much of a copy was here, and how late hls.js put a Jellyfin stream's picture, s
    "pct",
    "ptsShift",
    # copy: MB it started from (a resume) and expected, drops it resumed after, stalls among them
    "fromMb",
    "expectMb",
    "retries",
    "stalls",
    "waitMs",  # copy: time spent waiting between a cut and its resume (not downloading)
    # stall: was it a freeze (time paused inside it, playhead / frames moved, buffer at the
    # end), and the buffer's shape at the start (ranges, the hole before the counted one)
    "pausedMs",
    "posMoved",
    "framesDuring",
    "aheadAtEnd",
    "ranges",
    "gapAhead",
    "networkState",
    # play: the sound track asked for and the one heard (Jellyfin indexes), the subtitle on
    "audioPick",
    "sound",
    "sub",
    # copies: how many copies (complete, partial, stale, watched), movies in pieces, the
    # storage budget and the browser's own estimate of what the origin uses / may use (MB)
    "copies",
    "complete",
    "partials",
    "stales",
    "watchedN",
    "rolls",
    "budgetMb",
    "usedMb",
    "quotaMb",
    # storage: what's left of the browser's estimate, what the party copies hold, and what they
    # may still take (the smaller of that and the rest of the budget), MB
    "freeMb",
    "copiesMb",
    "leftMb",
    # jserror: where in the file; how many of the same error this page has had (the first is sent)
    "line",
    "col",
    "count",
}
_TEL_BOOL = (
    "recovered",
    "paused",
    "seeked",
    "syncplay",
    "restoreAuto",
    "call",
    # the tab was in the background when the record was made / when its load began (Chrome
    # loads no media in a hidden tab that never played any, 2026-11-08/09)
    "hidden",
    "startHidden",
    "auto",  # copy: downloaded ahead by itself, not a click
    # copy: saved on the server's word for its cached file, the tab being hidden (2026-11-09)
    "serverCheck",
    "paced",  # copy: held to a pace for some of it (a call, or alongside a stream)
    # copies: the browser promised to keep this origin's storage (navigator.storage.persisted)
    "persisted",
    # page: party copies on in this browser, this viewer streams only (in this room / account)
    "copiesOn",
    "streamOnly",
)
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
        except (TypeError, ValueError, OverflowError):  # Overflow: a 400-digit JSON integer
            continue
        if n != n or n < -1e7 or n > 1e7:  # NaN or absurd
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
        pass  # no file yet, or stat raced -- the append below settles it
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
    jit = (sum(abs(b - a) for a, b in zip(xs, xs[1:], strict=False)) / (len(xs) - 1)) if len(xs) > 1 else None
    return {"rttMs": round(med, 1), "jitterMs": None if jit is None else round(jit, 1), "lastMs": xs[-1], "n": len(xs)}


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
        ent["abr"] = rec  # the widget shows the latest quality decision per viewer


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


_LIVE_SAMPLE_FIELDS = (
    "ahead",
    "rate",
    "pos",
    "paused",
    "seeked",
    "srcKind",
    "probeMs",
    "readyState",
    "playbackRate",
    "droppedFrames",
    "totalFrames",
    "rtt",
    "downlink",
    "effectiveType",
    "sinceLastMs",
)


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
        row = {
            "key": key,
            "user": last.get("user") or ls.get("user", ""),
            "deviceId": last.get("deviceId") or ls.get("deviceId", ""),
            "ip": last.get("ip") or ls.get("ip", ""),
            "item": last.get("item") or ls.get("item", ""),
            "ageS": round(now - last["sv_ts"], 1) if last.get("sv_ts") is not None else None,
            "stalls": len(st),
        }
        for k in _LIVE_SAMPLE_FIELDS:
            if k in last:
                row[k] = last[k]
        ab = ent.get("abr")
        if ab:
            row["abr"] = {
                "ageS": round(now - ab.get("sv_ts", now), 1),
                "action": ab.get("action"),
                "reason": ab.get("reason"),
                "fromKbps": ab.get("fromKbps"),
                "toKbps": ab.get("toKbps"),
                "pipeKbps": ab.get("pipeKbps"),
            }
        if ls:
            row["lastStall"] = {
                "ageS": round(now - ls.get("sv_ts", now), 1),
                "hint": ls.get("hint"),
                "aheadAtStall": ls.get("aheadAtStall"),
                "ingestRate": ls.get("ingestRate"),
                "durationMs": ls.get("durationMs"),
                "recovered": ls.get("recovered"),
            }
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
            "/bin/zsh",
            "-c",
            "print -l " + TS_PROOF_GLOB.replace(" ", "\\ ") + "(N)",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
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
        recs.append(
            {
                "type": "net",
                "peer": name[:64],
                "txB": dtx,
                "rxB": drx,
                "txBps": round(dtx / dt_s, 1),
                "rxBps": round(drx / dt_s, 1),
                "dtS": round(dt_s, 1),
            }
        )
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
        out[name] = {
            "ips": [str(x) for x in (p.get("TailscaleIPs") or [])],
            "tx": int(p.get("TxBytes") or 0),
            "rx": int(p.get("RxBytes") or 0),
            "direct": bool(cur),
            "curAddr": cur,
            "relay": str(p.get("Relay") or ""),
            "online": bool(p.get("Online")),
            "active": bool(p.get("Active")),
        }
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
        row = {
            "host": name[:64],
            "txBps": round(dtx / dt_s, 1),
            "rxBps": round(drx / dt_s, 1),
            "direct": p["direct"],
            "curAddr": p["curAddr"],
            "relay": p["relay"],
            "online": p["online"],
            "active": p["active"],
            "ts": now,
        }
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


_TEL_CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST",
    "Access-Control-Allow-Headers": "Content-Type",
}


def _short_device(dev):
    """A device id for a log line: a room page's own (wproom-…) whole, a Jellyfin DeviceId (base64 of
    the User-Agent + a timestamp, ~170 chars) by its last 8, which is what tells two browsers apart."""
    dev = str(dev or "")
    return dev if len(dev) <= 28 else "…" + dev[-8:]


def _sound_note(rec):
    """asked=<index> heard=<index>/<lang> sub=<index> for a play row that says any of them."""
    out = ""
    if rec.get("audioPick") is not None:
        out += " asked=%s" % rec["audioPick"]
    if rec.get("sound") is not None or rec.get("soundLang"):
        out += " heard=%s%s" % (rec.get("sound", "?"), "/" + rec["soundLang"] if rec.get("soundLang") else "")
    if rec.get("sub") is not None:
        out += " sub=%s" % rec["sub"]
    return out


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
    data, why = await read_json_body(request, TELEMETRY_BODY_MAX)  # (a closing tab's beacon cut off: "body")
    if why:
        return web.Response(status=413 if why == "size" else 400, headers=_TEL_CORS)
    rec, err = sanitize_telemetry(data)
    if rec is None:
        return web.Response(status=400, text=err or "invalid", headers=_TEL_CORS)
    times.append(now)
    rec["sv_ts"] = int(now)
    rec.pop("ua", None)  # (the server's to say, below)
    if rec["type"] == "page":
        rec["ua"] = _CTRL_CHARS.sub("", str(request.headers.get("User-Agent") or ""))[:200]
    # Behind tailscale serve every peer is 127.0.0.1: the client's address is in a header
    rec["ip"] = wire.client_ip(request)
    live_note(request.app["live"], rec, now)  # before the file write: the view must not
    # depend on the sink being writable
    try:
        append_telemetry(request.app["telemetry_path"], rec)
        state["warned"] = False
    except OSError as e:
        if not state["warned"]:  # warn on the transition, not per event (profiles pattern)
            log.warning("cannot write telemetry to %s (%s); events are being dropped", request.app["telemetry_path"], e)
            state["warned"] = True
    if rec["type"] == "abr":
        log.info(
            "telemetry abr user=%s item=%s action=%s reason=%s %s->%s kbps pipe=%s ahead=%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("action"),
            rec.get("reason"),
            rec.get("fromKbps"),
            rec.get("toKbps"),
            rec.get("pipeKbps"),
            rec.get("ahead"),
        )
    if rec["type"] == "copyshare":
        log.info(
            "telemetry copyshare user=%s item=%s action=%s reason=%s mode=%s ahead=%s rate=%skbps mb=%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("action"),
            rec.get("reason"),
            rec.get("mode"),
            rec.get("ahead"),
            rec.get("rateKbps"),
            rec.get("mb"),
        )
    if rec["type"] == "play":
        log.info(
            "telemetry play user=%s item=%s src=%s reason=%s trigger=%s action=%s after=%sms%s%s%s%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("srcKind"),
            rec.get("reason"),
            rec.get("trigger"),
            rec.get("action"),
            rec.get("durationMs"),
            " hidden" if rec.get("hidden") else " began-hidden" if rec.get("startHidden") else "",
            _sound_note(rec),
            " shift=%gs" % rec["ptsShift"] if rec.get("ptsShift") is not None else "",
            " why=%r" % rec["detail"] if rec.get("detail") else "",
        )
    if rec["type"] == "copy":
        log.info(
            "telemetry copy user=%s item=%s how=%s src=%s action=%s reason=%s mb=%s from=%s of=%s after=%ss kbps=%s retries=%s stalls=%s%s%s%s%s%s%s%s%s%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("how"),
            rec.get("source"),
            rec.get("action"),
            rec.get("reason"),
            rec.get("mb"),
            rec.get("fromMb"),
            rec.get("expectMb"),
            round(rec.get("durationMs", 0) / 1000),
            rec.get("rateKbps"),
            rec.get("retries"),
            rec.get("stalls"),
            " auto" if rec.get("auto") else "",
            " hidden" if rec.get("hidden") else "",
            " server-check" if rec.get("serverCheck") else "",
            " why=%r" % rec["detail"] if rec.get("detail") else "",
            " page=%s" % rec["page"] if rec.get("page") else "",
            " waited=%ss" % round(rec["waitMs"] / 1000) if rec.get("waitMs") else "",
            " paced" if rec.get("paced") else "",
            " cuts=%s" % rec["cuts"] if rec.get("cuts") else "",
            " stop-by=%s" % rec["stopBy"] if rec.get("stopBy") else "",
        )
    if rec["type"] == "copyevent":
        log.info(
            "telemetry copyevent user=%s item=%s action=%s reason=%s mb=%s page=%s store=%s%s%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("action"),
            rec.get("reason"),
            rec.get("mb"),
            rec.get("page"),
            rec.get("store"),
            " auto" if rec.get("auto") else "",
            " why=%r" % rec["detail"] if rec.get("detail") else "",
        )
    if rec["type"] == "copies":
        log.info(
            "telemetry copies user=%s device=%s page=%s store=%s copies=%s complete=%s partial=%s stale=%s watched=%s "
            "rolls=%s mb=%s budget=%sMB used=%sMB quota=%sMB%s reason=%s held=%s",
            rec.get("user", "?"),
            _short_device(rec.get("deviceId")),
            rec.get("page"),
            rec.get("store"),
            rec.get("copies"),
            rec.get("complete"),
            rec.get("partials"),
            rec.get("stales"),
            rec.get("watchedN"),
            rec.get("rolls"),
            rec.get("mb"),
            rec.get("budgetMb"),
            rec.get("usedMb"),
            rec.get("quotaMb"),
            " persisted" if rec.get("persisted") else "",
            rec.get("reason"),
            rec.get("held", ""),
        )
    if rec["type"] == "storage":
        log.info(
            "telemetry storage user=%s device=%s page=%s store=%s can=%sMB used=%sMB free=%sMB copies=%sMB limit=%sMB left=%sMB%s reason=%s",
            rec.get("user", "?"),
            _short_device(rec.get("deviceId")),
            rec.get("page"),
            rec.get("store"),
            rec.get("quotaMb"),
            rec.get("usedMb"),
            rec.get("freeMb"),
            rec.get("copiesMb"),
            rec.get("budgetMb"),
            rec.get("leftMb"),
            " persisted" if rec.get("persisted") else "",
            rec.get("reason"),
        )
    if rec["type"] == "page":
        hub = request.app.get("hub")
        build = getattr(hub, "build", None)
        log.info(
            "telemetry page user=%s kind=%s reason=%s device=%s build=%s%s store=%s%s%s%s ua=%r",
            rec.get("user", "?"),
            rec.get("kind"),
            rec.get("reason"),
            _short_device(rec.get("deviceId")),
            rec.get("build"),
            " STALE(server %s)" % build if build and rec.get("build") and rec["build"] != build else "",
            rec.get("store"),
            " copies" if rec.get("copiesOn") else "",
            " stream-only" if rec.get("streamOnly") else "",
            " hidden" if rec.get("hidden") else "",
            rec.get("ua", ""),
        )
    if rec["type"] == "jserror":
        log.info(
            "telemetry jserror user=%s page=%s file=%s:%s:%s count=%s msg=%r stack=%r",
            rec.get("user", "?"),
            rec.get("page"),
            rec.get("file"),
            rec.get("line"),
            rec.get("col"),
            rec.get("count"),
            rec.get("msg", ""),
            rec.get("stack", ""),
        )
    if rec["type"] == "syncplay":
        log.info(
            "telemetry syncplay user=%s action=%s reason=%s after=%sms",
            rec.get("user", "?"),
            rec.get("action"),
            rec.get("reason"),
            rec.get("durationMs"),
        )
    if rec["type"] == "stall":
        log.info(
            "telemetry stall user=%s item=%s pos=%s ahead=%s rate=%s dur=%sms hint=%s phase=%s "
            "ended=%s paused=%sms moved=%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("pos"),
            rec.get("aheadAtStall"),
            rec.get("ingestRate"),
            rec.get("durationMs"),
            rec.get("hint"),
            rec.get("phase"),
            rec.get("endedBy"),
            rec.get("pausedMs"),
            rec.get("posMoved"),
        )
    return web.Response(status=204, headers=_TEL_CORS)


# ---- /live.json: the dashboard decoration's data ----

_LIVE_CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET",
    # The custom header is what makes the browser preflight; allow exactly it.
    "Access-Control-Allow-Headers": "X-Emby-Token",
    "Cache-Control": "no-store",
}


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
        return web.Response(status=401, text="Jellyfin access token required", headers=_LIVE_CORS)
    ok = await check_admin_token(request.app, token)
    if ok is None:
        return web.Response(status=503, text="cannot reach Jellyfin to verify the token", headers=_LIVE_CORS)
    if not ok:
        return web.Response(status=403, text="Jellyfin administrator required", headers=_LIVE_CORS)
    body = live_snapshot(request.app["live"])
    body["wireSampler"] = NET_SAMPLER  # False: the widget hides Wire / Path
    body["chat"] = request.app["hub"].latency_rows()
    return web.json_response(body, headers=_LIVE_CORS)


async def _run_tailscale_status():
    # CLI first: it works on plain-tailscaled hosts (Linux/Docker) and — on macOS — from
    # a launchd agent whose job root is /bin/zsh (TCC `responsible=` inherits zsh's FDA;
    # such an agent wraps python in zsh). It
    # reports errors on STDOUT, so gate on the payload looking like JSON.
    cli_err = None
    try:
        proc = await asyncio.create_subprocess_exec(
            TAILSCALE_BIN, "status", "--json", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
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
        async with s.get(
            "http://%s:%d/localapi/v0/status" % (TS_LOCALAPI_HOST, port),
            auth=aiohttp.BasicAuth("", token),
            headers=headers,
        ) as r:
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
        if not any(r.clients for r in app["hub"].rooms.values()) and not live_active(app["live"]):
            continue
        try:
            await net_sample_once(state, _run_tailscale_status, app["telemetry_path"], live=app["live"])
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
