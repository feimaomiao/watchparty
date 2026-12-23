"""Playback telemetry (/telemetry) and chat round trips."""

from __future__ import annotations

import json
import logging
import os
import re
import time
from collections import deque
from collections.abc import Collection
from typing import Any, TypedDict

from aiohttp import web

from watchparty import keys, wire
from watchparty.wire import _CTRL_CHARS, read_json_body

log = logging.getLogger("watchparty")
TELEMETRY_MAX_BYTES = 5 * 1024 * 1024  # single rotation to .1 at this size
TELEMETRY_BODY_MAX = 8192
TELEMETRY_RATE_PER_MIN = 240  # global, all clients; excess -> 429
# One address's share of it, so a stranger can't take it all. Several viewers can share an address (a
# household, a proxy that names none): two of them starting episodes pass 60.
TELEMETRY_RATE_PER_ADDR = 120

WS_RTT_KEEP = 6  # rolling window the median / jitter are taken over
WS_RTT_PENDING_MAX_S = 30  # an unanswered ping older than this is forgotten


# Telemetry field contract. Anything not listed here is dropped; every string is
# ctrl-stripped and truncated; every number is clamped. The client is untrusted by
# construction (the endpoint is as soft-access as the chat WS).
_TEL_TYPES = {
    "stall",
    "error",
    "sample",
    "startup",
    "copyshare",  # local-copy.js: a party copy downloading alongside a stream started/stopped
    "play",  # room-player.js: one load of the room's player, and why it isn't a copy
    "copy",  # local-copy.js: one download run of a party copy, how it ended and why
    "copyevent",  # local-copy.js: one change to the copies a browser holds (deleted, marked watched, cleaned up)
    "storage",  # local-copy.js: what the browser lets this site keep, and what's in use
    "copies",  # local-copy.js: what a browser holds (at start, and minutes after a change)
    "page",  # chat-overlay.js: a room page started (which browser storage, which build); the server adds `ua`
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
    # the page's device id (a room page's own, wproom-…): tells two browsers of one viewer apart
    "deviceId": 256,
    # copyshare / copy / copyevent / play: what happened and why
    "action": 12,
    "reason": 16,
    # startup trace (stall-telemetry.js): what started the clock, and the requests seen
    # during it as "name@startMs+durMs;..." (paths are id-stripped, never carry a query)
    "trigger": 16,
    "early": 8,  # play: made ready while the item before played ("info": its details, "media": its file too)
    "res": 2000,
    # copyshare: which window the download used ("tail": the stream holds the rest of the
    # item; "mid": paced, under a deep bank)
    "mode": 8,
    # stall: what the viewer was doing (startup/seek/play), what ended it
    "phase": 8,
    "endedBy": 12,
    # copy: original | convert, where the bytes came from (cache | shared | jellyfin |
    # jellyfin-direct), and the failure in words
    "how": 8,
    "source": 16,
    "detail": 160,
    # copy: what ended each attempt that was resumed, "t+ran:kind:MB:flags;…" (local-copy.js
    # cutsNote), and the protocol this server's connection used when checked after a cut
    "cuts": 1500,
    "proto": 12,
    # sample: the connection the latency probe rode, n (a new one had to be opened) | r (reused)
    "probeConn": 2,
    # copy: what stopped a run (stream | share:<why> | stream-only | delete | store)
    "stopBy": 24,
    # play: the language of the sound heard (`sound`)
    "soundLang": 8,
    # copy: whether Auto picked its level (auto | set)
    "level": 8,
    # copies / copyevent / page: the store (browser | folder); copies: what's held, as
    # "name:state:MB[:w];…" (state d done, p partial, s stale, r a movie in pieces; w watched)
    "store": 8,
    "held": 1500,
    # page: the web build it started on (its User-Agent is the server's, from the request: below)
    "build": 16,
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
    # copyshare: what the stream's pipe delivers and what the item needs, kbps (120 Mbps = 120000
    # stays inside the 1e7 bound)
    "pipeKbps",
    "contentKbps",
    # copyshare: the deepest bank this item and the start it set (local-copy.js shareDepth), s
    "peakS",
    "startS",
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
    # copy / play: the level (a copy's cap, a stream's; 0: the original), and the connection to this
    # server as the browser usually measures it (web/room.js linkSummary), kbps
    "levelKbps",
    "linkKbps",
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
    # page: party copies on in this browser, this viewer streams only in this room
    "copiesOn",
    "streamOnly",
)
# startup trace: {mark name: ms since the trigger}; names are client-chosen, so shape-checked
_MARK_KEY = re.compile(r"^[a-z0-9_]{1,24}$")
_MARKS_MAX = 48
_MARK_MS_MAX = 600000


class Lat(TypedDict):
    """A socket's round trips, as rtt_next_ping and rtt_note_pong keep them."""

    seq: int
    pending: dict[bytes, float]
    rtts: deque[float]


class RttSummary(TypedDict):
    rttMs: float
    jitterMs: float | None
    lastMs: float
    n: int


class TelemetryState(TypedDict):
    """app[keys.TELEMETRY_STATE]: the last minute's rows (when, from which address), and whether writing them fails."""

    times: deque[tuple[float, str]]
    warned: bool


def sanitize_telemetry(data: object) -> tuple[dict[str, Any], None] | tuple[None, str]:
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


def append_telemetry(path: str | None, rec: dict[str, Any]) -> None:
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


def rtt_new() -> Lat:
    return {"seq": 0, "pending": {}, "rtts": deque(maxlen=WS_RTT_KEEP)}


def rtt_next_ping(lat: Lat, now: float) -> bytes:
    """Payload for the next ping; remembers when it was sent."""
    lat["seq"] += 1
    payload = ("wp%d" % lat["seq"]).encode()
    for k in [k for k, t in lat["pending"].items() if now - t > WS_RTT_PENDING_MAX_S]:
        del lat["pending"][k]
    lat["pending"][payload] = now
    return payload


def rtt_note_pong(lat: Lat, payload: bytes | bytearray, now: float) -> float | None:
    """Fold a pong in; returns the round trip in ms, or None for a pong that is not ours
    (aiohttp's own heartbeat pings carry an empty payload)."""
    sent = lat["pending"].pop(bytes(payload or b""), None)
    if sent is None:
        return None
    ms = round((now - sent) * 1000.0, 1)
    lat["rtts"].append(ms)
    return ms


def rtt_summary(rtts: Collection[float]) -> RttSummary | None:
    """{rttMs: median, jitterMs: mean |consecutive delta|, n} or None when empty."""
    xs = list(rtts)
    if not xs:
        return None
    srt = sorted(xs)
    mid = len(srt) // 2
    med = srt[mid] if len(srt) % 2 else (srt[mid - 1] + srt[mid]) / 2.0
    jit = (sum(abs(b - a) for a, b in zip(xs, xs[1:], strict=False)) / (len(xs) - 1)) if len(xs) > 1 else None
    return {"rttMs": round(med, 1), "jitterMs": None if jit is None else round(jit, 1), "lastMs": xs[-1], "n": len(xs)}


def _short_device(dev: object) -> str:
    """A device id for a log line: whole up to 28 characters (a room page's own, wproom-…), else by its
    last 8, which is what tells two browsers apart."""
    dev = str(dev or "")
    return dev if len(dev) <= 28 else "…" + dev[-8:]


def _sound_note(rec: dict[str, Any]) -> str:
    """asked=<index> heard=<index>/<lang> sub=<index> for a play row that says any of them."""
    out = ""
    if rec.get("audioPick") is not None:
        out += " asked=%s" % rec["audioPick"]
    if rec.get("sound") is not None or rec.get("soundLang"):
        out += " heard=%s%s" % (rec.get("sound", "?"), "/" + rec["soundLang"] if rec.get("soundLang") else "")
    if rec.get("sub") is not None:
        out += " sub=%s" % rec["sub"]
    return out


def _level_note(rec: dict[str, Any]) -> str:
    """level=<kbps>[/auto] link=<kbps> for a copy or play row that says them."""
    out = ""
    if rec.get("levelKbps") is not None:
        out += " level=%s%s" % (rec["levelKbps"] or "original", "/auto" if rec.get("level") == "auto" else "")
    if rec.get("linkKbps"):
        out += " link=%skbps" % rec["linkKbps"]
    return out


async def telemetry_post(request: web.Request) -> web.Response:
    """Stall/error telemetry sink. Body is read as raw bytes and parsed as JSON whatever
    the Content-Type says (navigator.sendBeacon sends text/plain). The CSRF
    posture that /admin needs does not apply here: this endpoint grants nothing and stores
    only what sanitize_telemetry lets through."""
    state = request.app[keys.TELEMETRY_STATE]
    now = time.time()
    times = state["times"]
    ip = wire.client_ip(request)
    while times and now - times[0][0] > 60:
        times.popleft()
    if len(times) >= TELEMETRY_RATE_PER_MIN or sum(a == ip for _, a in times) >= TELEMETRY_RATE_PER_ADDR:
        return web.Response(status=429)
    data, why = await read_json_body(request, TELEMETRY_BODY_MAX)  # (a closing tab's beacon cut off: "body")
    if why:
        return web.Response(status=413 if why == "size" else 400)
    rec, err = sanitize_telemetry(data)
    if rec is None:
        return web.Response(status=400, text=err or "invalid")
    times.append((now, ip))
    rec["sv_ts"] = int(now)
    if rec["type"] == "page":
        rec["ua"] = _CTRL_CHARS.sub("", str(request.headers.get("User-Agent") or ""))[:200]
    # Behind tailscale serve every peer is 127.0.0.1: the client's address is in a header
    rec["ip"] = ip
    try:
        append_telemetry(request.app[keys.TELEMETRY_PATH], rec)
        state["warned"] = False
    except OSError as e:
        if not state["warned"]:  # warn on the transition, not per event (profiles pattern)
            log.warning(
                "cannot write telemetry to %s (%s); events are being dropped", request.app[keys.TELEMETRY_PATH], e
            )
            state["warned"] = True
    if rec["type"] == "copyshare":
        log.info(
            "telemetry copyshare user=%s item=%s action=%s reason=%s mode=%s ahead=%s rate=%skbps mb=%s%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("action"),
            rec.get("reason"),
            rec.get("mode"),
            rec.get("ahead"),
            rec.get("rateKbps"),
            rec.get("mb"),
            "".join(f" {k}={rec[f]}s" for k, f in (("peak", "peakS"), ("start", "startS")) if f in rec),
        )
    if rec["type"] == "play":
        log.info(
            "telemetry play user=%s item=%s src=%s reason=%s trigger=%s action=%s after=%sms%s%s%s%s%s%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("srcKind"),
            rec.get("reason"),
            rec.get("trigger"),
            rec.get("action"),
            rec.get("durationMs"),
            " hidden" if rec.get("hidden") else " began-hidden" if rec.get("startHidden") else "",
            " early=%s" % rec["early"] if rec.get("early") else "",
            _sound_note(rec),
            " shift=%gs" % rec["ptsShift"] if rec.get("ptsShift") is not None else "",
            " why=%r" % rec["detail"] if rec.get("detail") else "",
            _level_note(rec),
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
            " waited=%ss" % round(rec["waitMs"] / 1000) if rec.get("waitMs") else "",
            " paced" if rec.get("paced") else "",
            " cuts=%s" % rec["cuts"] if rec.get("cuts") else "",
            " stop-by=%s" % rec["stopBy"] if rec.get("stopBy") else "",
            _level_note(rec),
        )
    if rec["type"] == "copyevent":
        log.info(
            "telemetry copyevent user=%s item=%s action=%s reason=%s mb=%s store=%s%s%s",
            rec.get("user", "?"),
            rec.get("item", "?"),
            rec.get("action"),
            rec.get("reason"),
            rec.get("mb"),
            rec.get("store"),
            " auto" if rec.get("auto") else "",
            " why=%r" % rec["detail"] if rec.get("detail") else "",
        )
    if rec["type"] == "copies":
        log.info(
            "telemetry copies user=%s device=%s store=%s copies=%s complete=%s partial=%s stale=%s watched=%s "
            "rolls=%s mb=%s budget=%sMB used=%sMB quota=%sMB%s reason=%s held=%s",
            rec.get("user", "?"),
            _short_device(rec.get("deviceId")),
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
            "telemetry storage user=%s device=%s store=%s can=%sMB used=%sMB free=%sMB copies=%sMB limit=%sMB left=%sMB%s reason=%s",
            rec.get("user", "?"),
            _short_device(rec.get("deviceId")),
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
        hub = request.app.get(keys.HUB)
        build = getattr(hub, "build", None)
        log.info(
            "telemetry page user=%s reason=%s device=%s build=%s%s store=%s%s%s%s ua=%r",
            rec.get("user", "?"),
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
            "telemetry jserror user=%s file=%s:%s:%s count=%s msg=%r stack=%r",
            rec.get("user", "?"),
            rec.get("file"),
            rec.get("line"),
            rec.get("col"),
            rec.get("count"),
            rec.get("msg", ""),
            rec.get("stack", ""),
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
    return web.Response(status=204)
