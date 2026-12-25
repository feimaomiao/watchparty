"""Cleaning what clients send, and the chat entry's wire form (pure helpers)."""

from __future__ import annotations

import json
import re
import time
from typing import TYPE_CHECKING, NamedTuple, NotRequired, TypedDict

from aiohttp import web
from aiohttp.http_exceptions import HttpProcessingError

from watchparty import keys
from watchparty.chat.gifs import clean_attached

if TYPE_CHECKING:
    from watchparty.chat.gifs import Attached
    from watchparty.chat.hub import Client, Room
    from watchparty.jsonfile import Json

# Control chars (incl. newlines) in a client-supplied username would let it forge log lines.
_CTRL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
# Half of a surrogate pair: JSON can carry "\ud83d" on its own (a JS .slice() through an emoji
# makes one), and it can't be written as UTF-8 -- profiles.json and history.json saves raised on it.
_LONE_SURROGATES = re.compile("[%s-%s]" % (chr(0xD800), chr(0xDFFF)))


# Where the client's own address is, behind the proxy in front of this server (config clientIpHeader):
# tailscale serve and most reverse proxies put it in X-Forwarded-For; behind a Cloudflare Tunnel,
# CF-Connecting-IP is the one Cloudflare sets itself. For logs, telemetry rows and the per-address limits
# (/admin's wrong sign-ins, /telemetry); never a permission: a client that gets past the proxy can send any.
CLIENT_IP_HEADER = "X-Forwarded-For"


class Reply(TypedDict):
    """The quote a reply carries, frozen when it was sent."""

    id: str
    user: str
    nick: str
    color: str
    text: str
    gif: NotRequired[bool]


class HistoryEntry(TypedDict):
    """A chat message as the room keeps it (hist_wire: as frames and history.json carry it)."""

    id: str
    user: str
    text: str
    gif: Attached | None
    nick: str
    item: str
    color: str
    replyTo: Reply | None
    ts: int
    reactions: dict[str, set[str]]


class HistoryWire(TypedDict):
    id: str
    user: str
    text: str
    nick: str
    item: str
    color: str
    replyTo: Reply | None
    ts: int
    reactions: dict[str, list[str]]
    gif: NotRequired[Attached]


class Play(TypedDict):
    """Where a returning page's player was (clean_play)."""

    item: str
    pos: float
    at: int
    playing: bool


class BadBody(NamedTuple):
    """Why a request's body is refused, and the HTTP status that says so."""

    error: str
    status: int


def client_ip(request: web.Request) -> str:
    """The client's address, as the nearest proxy or the socket gives it.

    The client's address: the configured header's LAST entry (the one the proxy nearest this server added;
    earlier ones, and earlier lines of the same header, are whatever the client sent), else the socket's peer.
    """
    try:
        cfg = request.app[keys.CONFIG]
    except (KeyError, TypeError):
        cfg = None
    hdr = (cfg.get("clientIpHeader") if isinstance(cfg, dict) else None) or CLIENT_IP_HEADER
    v = ",".join(request.headers.getall(hdr, [])).split(",")[-1].strip()
    return _CTRL_CHARS.sub("", v or str(request.remote or ""))[:64]


def _clean_text(value: object) -> str:
    """Client text -> str with no lone surrogates."""
    return _LONE_SURROGATES.sub("", str(value))


def _clean_field(value: object, cap: int) -> str:
    """Client-supplied display string -> ctrl chars removed, trimmed, capped ('' if absent)."""
    return _CTRL_CHARS.sub("", _clean_text(value or "")).strip()[:cap]


def _normalize_color(value: object) -> str:
    """Check a client's color, and make it light enough to read.

    Validate a client-supplied #rrggbb color and lift dark colors toward white so they stay legible on the
    dark panel. Returns a #rrggbb hex, or '' if absent/invalid. Legibility math lives here (authoritative);
    the named-color table lives on the client.
    """
    s = str(value or "").strip().lower()
    if not re.match(r"^#[0-9a-f]{6}$", s):
        return ""
    r, g, b = int(s[1:3], 16), int(s[3:5], 16), int(s[5:7], 16)
    lum = 0.299 * r + 0.587 * g + 0.114 * b  # perceived luminance, 0..255
    floor = 115  # ~0.45 of 255
    if lum < floor:
        # blend toward white by t so luminance reaches the floor: lum + t*(255-lum) = floor
        t = (floor - lum) / (255 - lum) if lum < 255 else 0
        r = round(r + t * (255 - r))
        g = round(g + t * (255 - g))
        b = round(b + t * (255 - b))
    return "#%02x%02x%02x" % (max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)))


REPLY_EXCERPT_MAX = 120  # characters (code points), ellipsis included
_WS_RUN = re.compile(r"\s+")


def reply_excerpt(text: object) -> str:
    """Message text -> the one-line quote a reply carries.

    Control chars (newlines included) become spaces and runs collapse, so a quote can never be more than one
    line tall no matter what was typed. The JS mirror is replyExcerpt() in web/src/overlay/words.ts; both count code
    points so an emoji is never cut in half.
    """
    s = _WS_RUN.sub(" ", _CTRL_CHARS.sub(" ", str(text if text is not None else ""))).strip()
    if len(s) <= REPLY_EXCERPT_MAX:
        return s
    return s[: REPLY_EXCERPT_MAX - 1].rstrip() + "…"


def reply_wire(room: Room, mid: object) -> Reply | None:
    """The frozen quote for a reply, or None when there is nothing to quote.

    Parent id -> the frozen quote stamped onto the replying message, or None when the id is unusable or its
    message has already aged out of the room buffer.

    The quote is denormalized on purpose: history is a bounded deque, clients trim rows at 400, and
    Room.next_id() restarts at 1 once an empty room is wiped -- so an id reference would dangle in normal use
    and could even resolve to the WRONG message in a later sitting.

    gif: true when the parent is an attached GIF, whose name its text is: the quote is that word, not
    whatever else goes by it.
    """
    if not isinstance(mid, str):
        return None
    mid = mid.strip()[:64]
    if not mid:
        return None
    entry = room.find(mid)
    if entry is None:
        return None
    quote: Reply = {
        "id": entry["id"],
        "user": entry["user"],
        "nick": entry.get("nick", ""),
        "color": entry.get("color", ""),
        "text": reply_excerpt(entry["text"]),
    }
    if entry.get("gif"):
        quote["gif"] = True
    return quote


def toggle_reaction(reactions: dict[str, set[str]], emoji: str, user: str) -> dict[str, set[str]]:
    """Toggle `user` in reactions[emoji] (dict[str, set]); empty sets are removed. Returns reactions."""
    users = reactions.setdefault(emoji, set())
    if user in users:
        users.discard(user)
        if not users:
            reactions.pop(emoji, None)
    else:
        users.add(user)
    return reactions


def hist_wire(entry: HistoryEntry) -> HistoryWire:
    """History entry -> JSON-safe dict (reaction sets -> sorted lists; `gif` only when it has one)."""
    gif = entry.get("gif")
    out: HistoryWire = {
        "id": entry["id"],
        "user": entry["user"],
        "text": entry["text"],
        "nick": entry.get("nick", ""),
        "item": entry.get("item", ""),
        "color": entry.get("color", ""),
        "replyTo": entry.get("replyTo"),
        "ts": entry["ts"],
        "reactions": {e: sorted(u) for e, u in entry["reactions"].items()},
    }
    if gif:
        out["gif"] = gif
    return out


_BACK_HOW = ("close", "dead", "connect")


def back_note(back: object) -> str:
    """What a returning page says of its lost socket (hello.back), as the join line's tail.

    A reconnecting room page's own account of how it lost its last socket (hello.back, room.js backNote) ->
    the join line's tail, or "". how: close (the browser reported the close), dead (the page gave a quiet
    socket up itself), connect (a socket that never opened). back: how long the page was without a socket;
    open: how long the lost one had been open; quiet: how long it had heard nothing when it went; code: the
    browser's close code. Untrusted: known keys only, numbers clamped.
    """
    if not isinstance(back, dict) or back.get("how") not in _BACK_HOW:
        return ""

    def ms(key: str) -> str:
        v = back.get(key)
        ok = isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and 0 <= v <= 864e5
        return "%.1fs" % (v / 1000) if ok else "?"

    out = ["back=%s" % ms("awayMs"), "how=%s" % back["how"], "open=%s" % ms("openMs"), "quiet=%s" % ms("quietMs")]
    for key, lo, hi in (("code", 0, 4999), ("tries", 0, 9999)):
        v = back.get(key)
        if isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi:
            out.append("%s=%d" % (key, v))
    if back.get("clean") is True:
        out.append("clean")
    if back.get("online") is False:
        out.append("offline")
    if back.get("hidden") is True:
        out.append("hidden")
    return " " + " ".join(out)


def clean_play(play: object) -> Play | None:
    """Check what a returning page says of where its player was (hello.play).

    A reconnecting room page's player as it was when its hello went (hello.play, room.js playNote): {item, pos
    (s), at (server ms the pos was read), playing} -> the same, checked, or None. Untrusted: it can only line
    the room up again at a place between the drop and now (timeline.py _recon).
    """
    if not isinstance(play, dict):
        return None
    item, pos, at = play.get("item"), play.get("pos"), play.get("at")
    if not isinstance(item, str) or not re.fullmatch(r"[0-9a-f]{32}", item):
        return None
    if not isinstance(pos, (int, float)) or isinstance(pos, bool) or not (0 <= pos <= 1e6):  # (nor NaN)
        return None
    if not isinstance(at, (int, float)) or isinstance(at, bool) or not (0 <= at <= 1e14):
        return None
    return {"item": item, "pos": round(float(pos), 3), "at": int(at), "playing": play.get("playing") is True}


SUB_OFFSET_MAX_S = 300  # ±5 min: the room's subtitle offset (its ± buttons, an applied sync)


def now_ms() -> int:
    """Wall-clock ms: the timeline's `at`/`now` and the `clock` frame's `s` (one clock for all)."""
    return int(time.time() * 1000)


def sub_offset(x: object) -> float | None:
    """A subtitle offset from a frame -> seconds within ±SUB_OFFSET_MAX_S to 0.01 s, or None."""
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return None
    try:
        v = float(x)
    except OverflowError:  # an int past float's range
        return None
    if v != v or v in (float("inf"), float("-inf")):
        return None
    return round(max(-SUB_OFFSET_MAX_S, min(SUB_OFFSET_MAX_S, v)), 2) + 0.0  # (+ 0.0: never -0.0)


def _display_name(rec: Client) -> str:
    """Per-client record -> shown name (nickname if set, else pinned username)."""
    return (rec.get("nick") or "").strip() or rec.get("user")


def _restore_entry(e: object) -> HistoryEntry | None:
    """history.json entry -> in-memory entry (reaction lists -> sets), or None if malformed."""
    if not isinstance(e, dict) or not isinstance(e.get("id"), str) or not isinstance(e.get("text"), str):
        return None
    reacts = e.get("reactions")
    reacts = reacts if isinstance(reacts, dict) else {}
    return {
        "id": e["id"],
        "user": str(e.get("user") or "guest"),
        "text": e["text"],
        "gif": clean_attached(e.get("gif")),
        "nick": str(e.get("nick") or ""),
        "item": str(e.get("item") or ""),
        "color": str(e.get("color") or ""),
        "replyTo": e.get("replyTo") if isinstance(e.get("replyTo"), dict) else None,
        "ts": int(e.get("ts") or 0),
        "reactions": {str(k): set(map(str, v)) for k, v in reacts.items() if isinstance(v, list) and v},
    }


_ITEM_ID_RE = re.compile(r"^[0-9a-f]{32}$")


async def read_body(request: web.Request, limit: int) -> tuple[bytes | None, str | None]:
    """A request's body, at most `limit` bytes: (bytes, None), (None, "size") or (None, "body").

    A body cut off mid-way (a closing tab's beacon) is "body".
    """
    if request.content_length is not None and request.content_length > limit:
        return None, "size"
    buf = bytearray()
    try:
        while len(buf) <= limit:  # (one read can hand back part of the body)
            chunk = await request.content.read(limit + 1 - len(buf))
            if not chunk:
                break
            buf += chunk
    except (ConnectionError, HttpProcessingError):
        return None, "body"
    if len(buf) > limit:
        return None, "size"
    return bytes(buf), None


async def read_json_body(request: web.Request, limit: int) -> tuple[Json, str | None]:
    """A request's body read as JSON, or why it can't be.

    read_body as JSON, whatever its Content-Type says (the pages send text/plain: a simple request, no
    preflight): (data, None), (None, "size") or (None, "body").
    """
    raw, why = await read_body(request, limit)
    if raw is None:
        return None, why
    try:
        return json.loads(raw), None
    except (ValueError, UnicodeDecodeError):
        return None, "body"


async def read_json_object(request: web.Request, limit: int) -> dict[str, Json] | BadBody:
    """A request's JSON body when it must be an object, or why it is refused.

    read_json_body for an endpoint whose body must be an object: it, or the BadBody to answer {"ok": False,
    "error": error} with: too big is 413 "size", anything else 400 "body".
    """
    data, why = await read_json_body(request, limit)
    if why == "size":
        return BadBody("size", 413)
    if not isinstance(data, dict):
        return BadBody("body", 400)
    return data
