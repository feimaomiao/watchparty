from __future__ import annotations

import math
from collections.abc import Container
from typing import TYPE_CHECKING, NotRequired, TypedDict, TypeGuard

if TYPE_CHECKING:
    from watchparty.chat.gifs import Attached

STICKER_TTL_S = 15.0
STICKER_BUDGET = 5.0
STICKER_FLOOR = 1.0
STICKER_S_MIN, STICKER_S_MAX, STICKER_S_STEP = 0.5, 2.0, 0.25
STICKER_RATE_N = 3
STICKER_RATE_WIN_S = 10.0
STICKER_COOLDOWN_S = 10.0
EMOTICON_GLYPHS = frozenset(
    ["🙂", "🙁", "😄", "😆", "😉", "😛", "😜", "😮", "😕", "😐", "😢", "😧", "😠", "😎", "😳", "❤️", "💔"]
)


class Sticker(TypedDict):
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
    if not isinstance(e, str) or not e:
        return False
    return e in EMOTICON_GLYPHS or e in reaction_set or e in emote_names or e in gif_names


def _number(v: object) -> float | None:
    if not isinstance(v, (int, float, str)):
        return None
    try:
        return float(v)
    except (ValueError, OverflowError):
        return None


def snap_scale(s: object) -> float | None:
    v = _number(s)
    if v is None or not math.isfinite(v):
        return None
    v = round(v / STICKER_S_STEP) * STICKER_S_STEP
    return min(STICKER_S_MAX, max(STICKER_S_MIN, v))


def clamp01(v: object) -> float:
    n = _number(v)
    return 0.5 if n is None or math.isnan(n) else min(1.0, max(0.0, n))


def prune_stickers(board: list[Sticker], now: float, ttl: float = STICKER_TTL_S) -> list[Sticker]:
    board[:] = [st for st in board if now - st["t"] < ttl]
    return board


def plan_sticker(
    board: list[Sticker], user: str, cost: float, budget: float = STICKER_BUDGET, floor: float = STICKER_FLOOR
) -> tuple[bool, list[str]]:
    eps = 1e-9
    used = sum(st["cost"] for st in board)
    need = used + cost - budget
    if need <= eps:
        return True, []
    protected: set[str] = set()
    kept: dict[str, float] = {}
    for st in reversed(board):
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


def sticker_wait_ms(rate: StickerRate, now: float) -> int:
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
