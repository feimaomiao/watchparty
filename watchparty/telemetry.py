from __future__ import annotations

import json
import logging
import os
import re
import time
from collections import deque
from collections.abc import Collection, Mapping
from typing import Annotated, Literal, Required, TypedDict, cast, get_args, get_origin, get_type_hints

from aiohttp import web

from watchparty import keys, wire
from watchparty.wire import _CTRL_CHARS, read_json_body

log = logging.getLogger("watchparty")
TELEMETRY_MAX_BYTES = 5 * 1024 * 1024
TELEMETRY_BODY_MAX = 8192
TELEMETRY_RATE_PER_MIN = 240
TELEMETRY_RATE_PER_ADDR = 120

WS_RTT_KEEP = 6
WS_RTT_PENDING_MAX_S = 30


type PlayerRowType = Literal[
    "stall",
    "error",
    "sample",
    "startup",
    "copyshare",
    "play",
    "copy",
    "copyevent",
    "storage",
    "copies",
    "page",
    "jserror",
]


class PlayerRow(TypedDict, total=False):
    type: Required[PlayerRowType]
    ts: Annotated[str, 40]
    user: Annotated[str, 64]
    item: Annotated[str, 120]
    src: Annotated[str, 200]
    srcKind: Annotated[str, 16]
    hint: Annotated[str, 24]
    effectiveType: Annotated[str, 8]
    itemId: Annotated[str, 32]
    deviceId: Annotated[str, 256]
    action: Annotated[str, 12]
    reason: Annotated[str, 16]
    trigger: Annotated[str, 16]
    early: Annotated[str, 8]
    res: Annotated[str, 2000]
    mode: Annotated[str, 8]
    phase: Annotated[str, 8]
    endedBy: Annotated[str, 12]
    how: Annotated[str, 8]
    source: Annotated[str, 16]
    detail: Annotated[str, 160]
    cuts: Annotated[str, 1500]
    proto: Annotated[str, 12]
    probeConn: Annotated[str, 2]
    stopBy: Annotated[str, 24]
    soundLang: Annotated[str, 8]
    level: Annotated[str, 8]
    store: Annotated[str, 8]
    held: Annotated[str, 1500]
    build: Annotated[str, 16]
    msg: Annotated[str, 200]
    file: Annotated[str, 40]
    stack: Annotated[str, 600]
    pos: float
    aheadAtStall: float
    ingestRate: float
    durationMs: float
    sinceSeekMs: float
    sinceLoadMs: float
    downlink: float
    rtt: float
    errorCode: float
    ahead: float
    rate: float
    sinceLastMs: float
    playbackRate: float
    readyState: float
    droppedFrames: float
    totalFrames: float
    probeMs: float
    hereS: float
    pipeKbps: float
    contentKbps: float
    peakS: float
    startS: float
    rateKbps: float
    mb: float
    pct: float
    ptsShift: float
    fromMb: float
    expectMb: float
    retries: float
    stalls: float
    waitMs: float
    levelKbps: float
    linkKbps: float
    pausedMs: float
    posMoved: float
    framesDuring: float
    aheadAtEnd: float
    ranges: float
    gapAhead: float
    networkState: float
    audioPick: float
    sound: float
    sub: float
    copies: float
    complete: float
    partials: float
    stales: float
    watchedN: float
    rolls: float
    budgetMb: float
    usedMb: float
    quotaMb: float
    freeMb: float
    copiesMb: float
    leftMb: float
    line: float
    col: float
    count: float
    recovered: bool
    paused: bool
    seeked: bool
    call: bool
    hidden: bool
    startHidden: bool
    auto: bool
    serverCheck: bool
    paced: bool
    persisted: bool
    copiesOn: bool
    streamOnly: bool
    marks: dict[str, int]
    sv_ts: int
    ip: str
    ua: str


_TEL_FIELDS = get_type_hints(PlayerRow, include_extras=True)
_TEL_TYPES = frozenset(get_args(PlayerRowType.__value__))
_TEL_STR = {k: t.__metadata__[0] for k, t in _TEL_FIELDS.items() if get_origin(t) is Annotated}
_TEL_NUM = [k for k, t in _TEL_FIELDS.items() if t is float]
_TEL_BOOL = [k for k, t in _TEL_FIELDS.items() if t is bool]
_MARK_KEY = re.compile(r"^[a-z0-9_]{1,24}$")
_MARKS_MAX = 48
_MARK_MS_MAX = 600000


class Lat(TypedDict):
    seq: int
    pending: dict[bytes, float]
    rtts: deque[float]


class RttSummary(TypedDict):
    rttMs: float
    jitterMs: float | None
    lastMs: float
    n: int


class TelemetryState(TypedDict):
    times: deque[tuple[float, str]]
    warned: bool


def sanitize_telemetry(data: object) -> tuple[PlayerRow, None] | tuple[None, str]:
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
        if key == "src" and "?" in s:
            return None, "src carries a query string"
        rec[key] = s
    for key in _TEL_NUM:
        val = data.get(key)
        if val is None:
            continue
        try:
            n = float(val)
        except (TypeError, ValueError, OverflowError):
            continue
        if n != n or n < -1e7 or n > 1e7:
            continue
        rec[key] = int(n) if n == int(n) else round(n, 2)
    for key in _TEL_BOOL:
        if key in data:
            rec[key] = bool(data[key])
    marks = data.get("marks")
    if rec["type"] == "startup" and isinstance(marks, dict):
        clean: dict[str, int] = {}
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
    return cast(PlayerRow, rec), None


def append_telemetry(path: str | None, rec: Mapping[str, object]) -> None:
    if not path:
        return
    try:
        if os.path.getsize(path) > TELEMETRY_MAX_BYTES:
            os.replace(path, path + ".1")
    except OSError:
        pass
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, separators=(",", ":")) + "\n")


def rtt_new() -> Lat:
    return {"seq": 0, "pending": {}, "rtts": deque(maxlen=WS_RTT_KEEP)}


def rtt_next_ping(lat: Lat, now: float) -> bytes:
    lat["seq"] += 1
    payload = ("wp%d" % lat["seq"]).encode()
    for k in [k for k, t in lat["pending"].items() if now - t > WS_RTT_PENDING_MAX_S]:
        del lat["pending"][k]
    lat["pending"][payload] = now
    return payload


def rtt_note_pong(lat: Lat, payload: bytes | bytearray, now: float) -> float | None:
    """Fold a pong in and return its round trip in ms; None for one not ours (aiohttp's heartbeats are empty)."""
    sent = lat["pending"].pop(bytes(payload or b""), None)
    if sent is None:
        return None
    ms = round((now - sent) * 1000.0, 1)
    lat["rtts"].append(ms)
    return ms


def rtt_summary(rtts: Collection[float]) -> RttSummary | None:
    xs = list(rtts)
    if not xs:
        return None
    srt = sorted(xs)
    mid = len(srt) // 2
    med = srt[mid] if len(srt) % 2 else (srt[mid - 1] + srt[mid]) / 2.0
    jit = (sum(abs(b - a) for a, b in zip(xs, xs[1:], strict=False)) / (len(xs) - 1)) if len(xs) > 1 else None
    return {"rttMs": round(med, 1), "jitterMs": None if jit is None else round(jit, 1), "lastMs": xs[-1], "n": len(xs)}


def _short_device(dev: object) -> str:
    dev = str(dev or "")
    return dev if len(dev) <= 28 else "…" + dev[-8:]


def _sound_note(rec: PlayerRow) -> str:
    out = ""
    if rec.get("audioPick") is not None:
        out += " asked=%s" % rec["audioPick"]
    if rec.get("sound") is not None or rec.get("soundLang"):
        out += " heard=%s%s" % (rec.get("sound", "?"), "/" + rec["soundLang"] if rec.get("soundLang") else "")
    if rec.get("sub") is not None:
        out += " sub=%s" % rec["sub"]
    return out


def _level_note(rec: PlayerRow) -> str:
    out = ""
    if rec.get("levelKbps") is not None:
        out += " level=%s%s" % (rec["levelKbps"] or "original", "/auto" if rec.get("level") == "auto" else "")
    if rec.get("linkKbps"):
        out += " link=%skbps" % rec["linkKbps"]
    return out


async def telemetry_post(request: web.Request) -> web.Response:
    """Stall and error telemetry sink.

    The body is parsed as JSON whatever the Content-Type says: navigator.sendBeacon sends text/plain.
    """
    state = request.app[keys.TELEMETRY_STATE]
    now = time.time()
    times = state["times"]
    ip = wire.client_ip(request)
    while times and now - times[0][0] > 60:
        times.popleft()
    if len(times) >= TELEMETRY_RATE_PER_MIN or sum(a == ip for _, a in times) >= TELEMETRY_RATE_PER_ADDR:
        return web.Response(status=429)
    data, why = await read_json_body(request, TELEMETRY_BODY_MAX)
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
        if not state["warned"]:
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
