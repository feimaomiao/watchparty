"""Stickers over the movie: the board's rules (pure helpers)."""

from __future__ import annotations

import math
from collections.abc import Container
from typing import TYPE_CHECKING, NotRequired, TypedDict, TypeGuard

if TYPE_CHECKING:
    from watchparty.chat.gifs import Attached

# Stickers: emotes dropped onto the movie by drag and drop (web/overlay-stickers.js).
# Ephemeral -- in Room.stickers only, never in history.json. Sizes are relative to the movie
# (1x = 10% of its height), so cost = scale^2 is the area in "normal stickers".
STICKER_TTL_S = 15.0
STICKER_BUDGET = 5.0  # per room, in area units
STICKER_FLOOR = 1.0  # each person's newest stickers up to this much can't be evicted by others
STICKER_S_MIN, STICKER_S_MAX, STICKER_S_STEP = 0.5, 2.0, 0.25
STICKER_RATE_N = 3  # drops allowed in any STICKER_RATE_WIN_S ...
STICKER_RATE_WIN_S = 10.0
STICKER_COOLDOWN_S = 10.0  # ... and the next one starts this long a cooldown (per user)
# The emoticon glyphs the picker can send. Copied from EMOTICONS in web/src/overlay/emoticons.ts:
# EDIT BOTH. The client sends the glyph, never the ASCII emoticon.
EMOTICON_GLYPHS = frozenset(
    ["🙂", "🙁", "😄", "😆", "😉", "😛", "😜", "😮", "😕", "😐", "😢", "😧", "😠", "😎", "😳", "❤️", "💔"]
)


class Sticker(TypedDict):
    """A live sticker. s: its scale, cost: its area in normal stickers, t: when it was dropped (monotonic)."""

    id: str
    e: str
    gif: Attached | None
    x: float
    y: float
    s: float
    cost: float
    user: str
    nick: str
    color: str
    t: float


class StickerRate(TypedDict):
    """One user's recent drops, and when their cooldown ends (monotonic)."""

    times: list[float]
    until: float


class StickerWire(TypedDict):
    id: str
    e: str
    x: float
    y: float
    s: float
    user: str
    nick: str
    color: str
    ttl_ms: int
    gif: NotRequired[Attached]


def sticker_ok(
    e: object, emote_names: Container[str] = (), reaction_set: Container[str] = (), gif_names: Container[str] = ()
) -> TypeGuard[str]:
    """Only what the sticker tray can produce.

    That is a 7TV name, a reactionSet entry, an emoticon glyph, one of the room's GIFs. A looser "looks like
    emoji" test let free text be pinned over everyone's movie. No length cap: those lists already bound it,
    and 7TV names run to 100 characters (a cap of 64 refused the live set's two campfire emotes as "Can't
    stick that").
    """
    if not isinstance(e, str) or not e:
        return False
    return e in EMOTICON_GLYPHS or e in reaction_set or e in emote_names or e in gif_names


def _number(v: object) -> float | None:
    """As a number, or None; a numeral in text counts."""
    if not isinstance(v, (int, float, str)):
        return None
    try:
        return float(v)
    except (ValueError, OverflowError):
        return None


def snap_scale(s: object) -> float | None:
    """Client scale -> the 0.25 grid in [STICKER_S_MIN, STICKER_S_MAX]; None if not a number."""
    v = _number(s)
    if v is None or not math.isfinite(v):
        return None
    v = round(v / STICKER_S_STEP) * STICKER_S_STEP
    return min(STICKER_S_MAX, max(STICKER_S_MIN, v))


def clamp01(v: object) -> float:
    n = _number(v)
    return 0.5 if n is None or math.isnan(n) else min(1.0, max(0.0, n))


def prune_stickers(board: list[Sticker], now: float, ttl: float = STICKER_TTL_S) -> list[Sticker]:
    """Drops expired stickers in place; board is oldest first."""
    board[:] = [st for st in board if now - st["t"] < ttl]
    return board


def plan_sticker(
    board: list[Sticker], user: str, cost: float, budget: float = STICKER_BUDGET, floor: float = STICKER_FLOOR
) -> tuple[bool, list[str]]:
    """Where a new sticker of `cost` fits on a live `board` (oldest first) -> (ok, evict_ids).

    Full board: the dropper's own stickers go first (oldest first), then other people's, oldest first --
    except each other person's NEWEST stickers up to `floor` area, which are protected, so nobody can wipe
    everyone else. Nothing is evicted unless the drop fits.
    """
    eps = 1e-9
    used = sum(st["cost"] for st in board)
    need = used + cost - budget
    if need <= eps:
        return True, []
    protected: set[str] = set()
    kept: dict[str, float] = {}
    for st in reversed(board):  # newest first
        u = st["user"]
        if u == user:
            continue
        if kept.get(u, 0.0) + st["cost"] <= floor + eps:
            kept[u] = kept.get(u, 0.0) + st["cost"]
            protected.add(st["id"])
    order = [st for st in board if st["user"] == user] + [
        st for st in board if st["user"] != user and st["id"] not in protected
    ]
    evict: list[str] = []
    for st in order:
        if need <= eps:
            break
        evict.append(st["id"])
        need -= st["cost"]
    if need > eps:
        return False, []
    return True, evict


def sticker_gate(rate: StickerRate, now: float) -> int:
    """Per-user cooldown check -> 0 if a drop may go ahead, else ms until it may.

    `rate` is {"times": [drop times], "until": cooldown end}; a refused attempt past the limit starts the
    cooldown. Only sticker_note() records a drop (a "screen full" refusal is free).
    """
    if now < rate["until"]:
        return int((rate["until"] - now) * 1000) + 1
    rate["times"] = [t for t in rate["times"] if now - t < STICKER_RATE_WIN_S]
    if len(rate["times"]) >= STICKER_RATE_N:
        rate["until"] = now + STICKER_COOLDOWN_S
        rate["times"] = []
        return int(STICKER_COOLDOWN_S * 1000)
    return 0


def sticker_note(rate: StickerRate, now: float) -> None:
    rate["times"].append(now)


def sticker_wire(st: Sticker, now: float, ttl: float = STICKER_TTL_S) -> StickerWire:
    out: StickerWire = {
        "id": st["id"],
        "e": st["e"],
        "x": st["x"],
        "y": st["y"],
        "s": st["s"],
        "user": st["user"],
        "nick": st["nick"],
        "color": st["color"],
        "ttl_ms": max(0, int((ttl - (now - st["t"])) * 1000)),
    }
    gif = st.get("gif")
    if gif:
        out["gif"] = gif
    return out
