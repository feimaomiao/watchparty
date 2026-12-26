"""A party room's own state (spec 2026-10-30), pure.

Its timeline, its meta (name, creator, who may join), its shows and its GIFs. `Room.party` holds one: every chat
room is a party room (`room:<id>`).
"""

from __future__ import annotations

import logging
import math
import re
from collections.abc import Mapping
from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict

from watchparty import wire
from watchparty.chat import gifs as gifrules
from watchparty.room import timeline as tlmod
from watchparty.wire import _clean_field

if TYPE_CHECKING:
    from watchparty.chat.gifs import Gif
    from watchparty.messages import RoomMetaIn
    from watchparty.room.timeline import TimelineWire

log = logging.getLogger("watchparty")
ROOM_ALLOWED_MAX = 50
DUCK_DB, DUCK_DB_MIN, DUCK_DB_MAX = 12, 3, 30  # how far the movie drops while your partner talks
STREAM_ONLY_MAX = 200
SHOWS_MAX = 30
# KLIPY's content_filter: what it leaves out of a room's GIF searches (docs.klipy.com/content-filtering). The
# pages ask KLIPY and say this (web/src/gif-search/); room.js GIF_FILTERS has the same ones.
GIF_FILTERS, GIF_FILTER = ("high", "medium", "low", "off"), "medium"
EMOTE_SETS_MAX = 5  # a room's own 7TV emote sets (in place of the server's, from /admin)
_EMOTE_SET_RE = re.compile(r"^[0-9A-Za-z]{1,40}$")  # 7TV ids (and "global"): they go into a 7tv.io URL


# How text subtitles look, for everyone in the room: the font (room.js SUB_FONTS names the same keys), its
# size in % of the page's own, the text's and the box's colors, the box's opacity in %, and how far up the
# picture the last line sits in %. (default, least, most) for the numbers; room.js SUB_STYLE is the same.
SUB_FONTS = ("sans", "bold", "wide", "serif", "mono")
SUB_COLORS: dict[Literal["color", "bg"], str] = {"color": "#ffffff", "bg": "#000000"}
SUB_NUMBERS: dict[Literal["size", "opacity", "pos"], tuple[int, int, int]] = {
    "size": (100, 50, 250),
    "opacity": (0, 0, 100),
    "pos": (6, 0, 85),
}
_COLOR_RE = re.compile(r"#[0-9a-f]{6}")
ACCENT = "#ffb454"  # a room's accent color until someone picks one (web/src/colors/math.ts ACCENTS: the first)


def _color(v: object) -> str:
    """A color as #rrggbb in lowercase, or "" for anything else."""
    c = v.lower() if isinstance(v, str) else ""
    return c if _COLOR_RE.fullmatch(c) else ""


class Duck(TypedDict):
    on: bool
    db: int


class SubStyle(TypedDict, total=False):
    font: str
    size: int
    color: str
    bg: str
    opacity: int
    pos: int


class Theme(TypedDict, total=False):
    """A room's colors, each only when picked (clean_theme)."""

    accent: str
    bg: str


class RoomMeta(TypedDict, total=False):
    """A room's settings, each only when set (room_meta)."""

    name: str
    by: str
    created: int
    access: Literal["list"]
    allowed: list[str]
    dropPause: bool
    duck: Duck
    emoteSets: list[str]
    gifFilter: Literal["high", "low", "off"]
    subStyle: SubStyle
    theme: Theme


class Listed(TypedDict):
    """What every browser downloads ahead: a show ({series, next, by}) or a movie ({movie, by})."""

    series: NotRequired[str]
    next: NotRequired[str | None]
    movie: NotRequired[str]
    by: str


class ShowWire(Listed):
    """As frames and history.json carry it (shows_wire): a show has its nextAt too."""

    nextAt: NotRequired[int]


class SavedParty(TypedDict):
    """history.json's "party" section."""

    meta: RoomMeta
    shows: list[ShowWire]
    active: float
    streamOnly: NotRequired[list[str]]
    gifs: NotRequired[list[Gif]]
    timeline: NotRequired[TimelineWire]


def room_name(v: object) -> str:
    return _clean_field(v, 60).strip() if isinstance(v, str) else ""


def user_names(v: object, most: int) -> list[str]:
    """Jellyfin user names, cleaned, no repeats, at most `most`."""
    out: list[str] = []
    for n in v if isinstance(v, list) else []:
        n = _clean_field(n, 64).strip() if isinstance(n, str) else ""
        if n and n not in out:
            out.append(n)
    return out[:most]


def room_allowed(v: object) -> list[str]:
    """Who may join an invite-only room."""
    return user_names(v, ROOM_ALLOWED_MAX)


def clean_emote_sets(v: object) -> list[str]:
    """A room's 7TV emote set ids, no repeats, at most EMOTE_SETS_MAX; [] = the server's own sets.

    Stricter than /admin's: anyone in a room sets these, and each id is fetched from 7tv.io.
    """
    out: list[str] = []
    for x in v if isinstance(v, list) else []:
        x = x.strip() if isinstance(x, str) else ""
        if _EMOTE_SET_RE.match(x) and x not in out:
            out.append(x)
    return out[:EMOTE_SETS_MAX]


def clean_duck(v: object) -> Duck | None:
    """Lower the movie while your partner talks: {on, db}, db decibels in range.

    None for the default (on at DUCK_DB) or anything else: only a difference is stored.
    """
    if not isinstance(v, dict):
        return None
    on, db = v.get("on") is not False, v.get("db")
    if isinstance(db, bool) or not isinstance(db, (int, float)) or not math.isfinite(db):
        db = DUCK_DB
    db = int(round(max(DUCK_DB_MIN, min(DUCK_DB_MAX, db))))
    return None if on and db == DUCK_DB else {"on": on, "db": db}


def clean_sub_style(v: object) -> SubStyle | None:
    """How the room's text subtitles look, {font, size, color, bg, opacity, pos}.

    Only what differs from the defaults, so None when nothing does. Anything unreadable is left out (the
    default).
    """
    if not isinstance(v, dict):
        return None
    out: SubStyle = {}
    if v.get("font") in SUB_FONTS[1:]:
        out["font"] = v["font"]
    for k, default in SUB_COLORS.items():
        c = _color(v.get(k))
        if c and c != default:
            out[k] = c
    for k, (default, least, most) in SUB_NUMBERS.items():
        n = v.get(k)
        if isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n):
            continue
        n = int(round(max(least, min(most, n))))
        if n != default:
            out[k] = n
    return out or None


def clean_theme(v: object) -> Theme | None:
    """The room's colors as people picked them; None when both are the default.

    The pages adjust them to be readable (themeColors, web/src/colors/math.ts). No accent: ACCENT; no bg: one that
    follows the accent.
    """
    if not isinstance(v, dict):
        return None
    accent, bg = _color(v.get("accent")), _color(v.get("bg"))
    out: Theme = {}
    if accent and accent != ACCENT:
        out["accent"] = accent
    if bg:
        out["bg"] = bg
    return out or None


def room_meta(d: object) -> RoomMeta:
    """A party room's {name, by, created, access, allowed, dropPause, duck, emoteSets, gifFilter, subStyle, theme}.

    Each only when set. A name keeps the room until it's deleted; `by` (its creator) and who may join don't depend on it (review
    R1: clearing the name once dropped the creator and the guest list, so any guest could take an
    invite-only room). access "list": only `by` and the names in `allowed` may join (10-31); else anyone
    signed in. dropPause is stored only as False, duck, gifFilter, subStyle and theme only when they aren't the
    default (spec 2026-11-06), emoteSets only when the room has its own (else it uses the server's).
    """
    if not isinstance(d, dict):
        return {}
    m: RoomMeta = {}
    name, by, c = room_name(d.get("name")), _clean_field(d.get("by"), 64), d.get("created")
    if name:
        m["name"] = name
    if by:
        m["by"] = by
        m["created"] = int(c) if isinstance(c, (int, float)) and not isinstance(c, bool) else 0
    if d.get("access") == "list":
        m["access"], m["allowed"] = "list", room_allowed(d.get("allowed"))
    if d.get("dropPause") is False:
        m["dropPause"] = False
    duck = clean_duck(d.get("duck"))
    if duck is not None:
        m["duck"] = duck
    sets = clean_emote_sets(d.get("emoteSets"))
    if sets:
        m["emoteSets"] = sets
    if d.get("gifFilter") in GIF_FILTERS and d["gifFilter"] != GIF_FILTER:
        m["gifFilter"] = d["gifFilter"]
    style = clean_sub_style(d.get("subStyle"))
    if style is not None:
        m["subStyle"] = style
    theme = clean_theme(d.get("theme"))
    if theme is not None:
        m["theme"] = theme
    return m


def edit_meta(meta: RoomMeta, user: str, m: RoomMetaIn) -> RoomMeta:
    """A room-meta frame (Settings, This room and Shows) applied to `meta`: the new meta.

    Anyone renames it and changes its settings (dropPause, duck, emoteSets, gifFilter, subStyle, theme); only its
    creator takes the name away (no name makes it a passing room again: wiped once empty, so a guest could get round
    creator-only delete) or changes who may join. Its creator (`by`) is set before anyone can edit it: by
    create, or by the hello that made it.
    """
    new: dict[str, object] = {**meta}  # (room_meta cleans it)
    creator = meta.get("by", "")
    if "name" in m and (room_name(m["name"]) or user == creator):
        new["name"] = m["name"]
    for k in ("dropPause", "duck", "emoteSets", "gifFilter", "subStyle", "theme"):
        if k in m:
            new[k] = m[k]
    if "access" in m and user == creator:
        new["access"], new["allowed"] = m["access"], m.get("allowed")
    return room_meta(new)


def show_key(x: Mapping[str, object]) -> object:
    """A listed show's series id, or a listed movie's id."""
    return x.get("series") or x.get("movie")


def clean_shows(v: object) -> list[Listed]:
    """The room's list: shows {series, next, by} and, since 2026-11-02, movies {movie, by}.

    Each browser downloads a movie's first stretch ahead, in pieces (web/src/copies/pieces/).
    """
    if not isinstance(v, list):
        return []
    out: list[Listed] = []
    seen: set[str] = set()
    for x in v:
        if not isinstance(x, dict):
            continue
        by = str(x.get("by") or "")[:64]
        if tlmod.clean_item(x.get("series")) and x["series"] not in seen:
            seen.add(x["series"])
            out.append({"series": x["series"], "next": tlmod.clean_item(x.get("next")), "by": by})
        elif not x.get("series") and tlmod.clean_item(x.get("movie")) and x["movie"] not in seen:
            seen.add(x["movie"])
            out.append({"movie": x["movie"], "by": by})
    return out[:SHOWS_MAX]


class PartyRoom:
    def __init__(self) -> None:
        self.timeline = tlmod.Timeline()
        self.meta: RoomMeta = {}
        self.shows: list[Listed] = []  # [{series, next, by} | {movie, by}]: what every browser downloads ahead (§12)
        self.stream_only: set[str] = set()  # who downloads nothing in this room (their own choice; the rest download)
        # series -> when its `next` last changed (wall ms). A browser moves a show on past a `next` Jellyfin
        # marked played after this (room.js healNext: Show B S2E19, left at 96% on 11-10 before leftShow
        # existed); one picked by hand later than its last play (a rewatch) stays. Every listed show has one.
        self.next_at: dict[str, int] = {}
        self.gifs: list[Gif] = []  # the room's own GIFs, oldest first (chat/gifs.py; roomgifs.py adds and removes)

    @property
    def drop_pause(self) -> bool:
        """Hold the room when a viewer drops (timeline.py leave): on unless someone turned it off."""
        return self.meta.get("dropPause") is not False

    @property
    def kept(self) -> bool:
        """A named room stays until someone deletes it; an unnamed one goes once empty for roomGraceMin."""
        return bool(self.meta.get("name"))

    @property
    def untouched(self) -> bool:
        """Nobody has given it anything of its own: no name or other setting, shows, movie, GIFs or choice."""
        return not (
            self.meta.keys() - {"by", "created"} or self.shows or self.timeline.item or self.gifs or self.stream_only
        )

    def lets_in(self, user: str) -> bool:
        """Anyone, unless it's invite-only: then its creator and the names on its list."""
        m = self.meta
        return m.get("access") != "list" or user == m.get("by") or user in m.get("allowed", [])

    def shows_edit(
        self,
        op: object,
        series: object = None,
        next_ep: object = None,
        who: str = "",
        shows: object = None,
        movie: object = None,
        now: int | None = None,
    ) -> bool:
        """The `shows` frame: the room's list of shows (spec 2026-10-30 §12).

        Every browser downloads the next episodes of each, from the show's `next` (the episode the room
        is up to: Next Up of whoever added it, then moved on as the room watches, or set by hand). Not
        playback: nobody's timeline changes. add (an id already there: False), next (set the episode),
        set (the whole list at once: room-meta's `shows`, the only way to remove or reorder; `shows`
        [{series, next} | {movie}], each keeping its `by` when it was already listed). A movie (`movie`
        instead of `series`) is added the same way; it has no next. False for a bad or no-op edit. A
        show whose next changes (added, or a new next) is stamped `now` in next_at; a set that keeps it
        keeps its stamp.
        """
        now = wire.now_ms() if now is None else now
        if op == "set":
            if not isinstance(shows, list):
                return False
            old = {show_key(x): x["by"] for x in self.shows}
            new = clean_shows([dict(x, by=old.get(show_key(x), who)) if isinstance(x, dict) else x for x in shows])
            for x in new:
                x["by"] = x["by"] or str(who or "")[:64]
            if new == self.shows:
                return False
            was = {x["series"]: x["next"] for x in self.shows if "series" in x}
            self.next_at = {
                x["series"]: (now if was.get(x["series"], 0) != x["next"] else self.next_at[x["series"]])
                for x in new
                if "series" in x
            }
            self.shows = new
            return True
        is_movie = series is None and movie is not None
        key = tlmod.clean_item(movie if is_movie else series)
        if key is None:
            return False
        at = next((k for k, x in enumerate(self.shows) if show_key(x) == key), None)
        if op == "add":
            if at is not None or len(self.shows) >= SHOWS_MAX:
                return False
            by = str(who or "")[:64]
            self.shows.append(
                {"movie": key, "by": by} if is_movie else {"series": key, "next": tlmod.clean_item(next_ep), "by": by}
            )
            if not is_movie:
                self.next_at[key] = now
            return True
        if op == "next" and at is not None:
            n = tlmod.clean_item(next_ep)
            if n is None or "series" not in self.shows[at] or self.shows[at]["next"] == n:
                return False
            self.shows[at]["next"] = n
            self.next_at[key] = now
            return True
        return False

    def set_stream_only(self, user: str, on: bool) -> bool:
        """A member's own party-copies choice for this room. False when nothing changed (or it's full)."""
        if not user or bool(on) == (user in self.stream_only):
            return False
        if on:
            if len(self.stream_only) >= STREAM_ONLY_MAX:
                return False
            self.stream_only.add(user)
        else:
            self.stream_only.discard(user)
        return True

    def shows_wire(self) -> list[ShowWire]:
        """The list as frames and history.json carry it: a show's next_at stamp as its `nextAt`."""
        return [ShowWire(**x, nextAt=self.next_at[x["series"]]) if "series" in x else ShowWire(**x) for x in self.shows]

    def to_json(self, now: int, active: float) -> SavedParty | None:
        """history.json's "party" section, or None when there's nothing to keep.

        `active` is the room's last use (the homepage sorts by it).
        """
        tl = self.timeline.to_json(now)
        if tl is None and not self.meta and not self.shows and not self.stream_only and not self.gifs:
            return None
        d: SavedParty = {"meta": self.meta.copy(), "shows": self.shows_wire(), "active": active}
        if self.stream_only:
            d["streamOnly"] = sorted(self.stream_only)
        if self.gifs:
            d["gifs"] = list(self.gifs)
        if tl is not None:
            d["timeline"] = tl
        return d

    @classmethod
    def from_json(cls, d: object) -> PartyRoom:
        """A saved party section, each part on its own: a bad one costs only itself, never the room."""
        p = cls()
        if not isinstance(d, dict):
            return p
        try:
            p.meta = room_meta(d.get("meta"))
        except Exception as e:
            log.warning("a saved room's meta is unreadable (%s)", e)
        try:
            if d.get("timeline"):
                p.timeline = tlmod.Timeline.from_json(d["timeline"])
        except Exception as e:
            log.warning("a saved room's timeline is unreadable (%s)", e)
        p.shows = clean_shows(d.get("shows"))
        stamps = {x.get("series"): x.get("nextAt") for x in d["shows"] if isinstance(x, dict)} if p.shows else {}
        for x in p.shows:
            if "series" in x:  # (0, for a stamp a hand edit broke: the page then reads every play as later)
                at = stamps.get(x["series"])
                p.next_at[x["series"]] = at if isinstance(at, int) and not isinstance(at, bool) and at > 0 else 0
        p.stream_only = set(user_names(d.get("streamOnly"), STREAM_ONLY_MAX))
        p.gifs = gifrules.clean_gifs(gifrules.ROOM, d.get("gifs"))
        return p
