"""A party room's own state (spec 2026-10-30), pure: its timeline, its meta (name, creator, who may
join), its shows and its GIFs. `Room.party` holds one: every chat room is a party room (`room:<id>`)."""

import logging
import math
import re
from watchparty.room import timeline as tlmod
from watchparty import wire
from watchparty.chat import gifs as gifrules
from watchparty.wire import _clean_field

log = logging.getLogger("watchparty")
ROOM_ALLOWED_MAX = 50
DUCK_DB, DUCK_DB_MIN, DUCK_DB_MAX = 12, 3, 30  # how far the movie drops while your partner talks
STREAM_ONLY_MAX = 200
SHOWS_MAX = 30
# KLIPY's content_filter: what it leaves out of a room's GIF searches (docs.klipy.com/content-filtering). The
# pages ask KLIPY and say this (web/overlay-gifsearch.js); room.js GIF_FILTERS has the same ones.
GIF_FILTERS, GIF_FILTER = ("high", "medium", "low", "off"), "medium"
EMOTE_SETS_MAX = 5  # a room's own 7TV emote sets (in place of the server's, from /admin)
_EMOTE_SET_RE = re.compile(r"^[0-9A-Za-z]{1,40}$")  # 7TV ids (and "global"): they go into a 7tv.io URL


# How text subtitles look, for everyone in the room: the font (room.js SUB_FONTS names the same keys), its
# size in % of the page's own, the text's and the box's colors, the box's opacity in %, and how far up the
# picture the last line sits in %. (default, least, most) for the numbers; room.js SUB_STYLE is the same.
SUB_FONTS = ("sans", "bold", "wide", "serif", "mono")
SUB_COLORS = {"color": "#ffffff", "bg": "#000000"}
SUB_NUMBERS = {"size": (100, 50, 250), "opacity": (0, 0, 100), "pos": (6, 0, 85)}
_COLOR_RE = re.compile(r"#[0-9a-f]{6}")
ACCENT = "#ffb454"  # a room's accent color until someone picks one (room-colors.js ACCENTS: the first)


def _color(v):
    """A color as #rrggbb in lowercase, or "" for anything else."""
    c = v.lower() if isinstance(v, str) else ""
    return c if _COLOR_RE.fullmatch(c) else ""


def room_name(v):
    return _clean_field(v, 60).strip() if isinstance(v, str) else ""


def user_names(v, most):
    """Jellyfin user names, cleaned, no repeats, at most `most`."""
    out = []
    for n in v if isinstance(v, list) else []:
        n = _clean_field(n, 64).strip() if isinstance(n, str) else ""
        if n and n not in out:
            out.append(n)
    return out[:most]


def room_allowed(v):
    """Who may join an invite-only room."""
    return user_names(v, ROOM_ALLOWED_MAX)


def clean_emote_sets(v):
    """A room's 7TV emote set ids, no repeats, at most EMOTE_SETS_MAX; [] = the server's own sets.
    Stricter than /admin's: anyone in a room sets these, and each id is fetched from 7tv.io."""
    out = []
    for x in v if isinstance(v, list) else []:
        x = x.strip() if isinstance(x, str) else ""
        if _EMOTE_SET_RE.match(x) and x not in out:
            out.append(x)
    return out[:EMOTE_SETS_MAX]


def clean_duck(v):
    """Lower the movie while your partner talks: {on, db}, db decibels in range. None for the default
    (on at DUCK_DB) or anything else: only a difference is stored."""
    if not isinstance(v, dict):
        return None
    on, db = v.get("on") is not False, v.get("db")
    if isinstance(db, bool) or not isinstance(db, (int, float)) or not math.isfinite(db):
        db = DUCK_DB
    db = int(round(max(DUCK_DB_MIN, min(DUCK_DB_MAX, db))))
    return None if on and db == DUCK_DB else {"on": on, "db": db}


def clean_sub_style(v):
    """How the room's text subtitles look, {font, size, color, bg, opacity, pos}: only what differs from the
    defaults, so None when nothing does. Anything unreadable is left out (the default)."""
    if not isinstance(v, dict):
        return None
    out = {}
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


def clean_theme(v):
    """The room's colors, {accent, bg}, as people picked them: the pages adjust them to be readable
    (room-colors.js themeColors). No accent: ACCENT; no bg: one that follows the accent. None when both are so."""
    if not isinstance(v, dict):
        return None
    accent, bg = _color(v.get("accent")), _color(v.get("bg"))
    out = {}
    if accent and accent != ACCENT:
        out["accent"] = accent
    if bg:
        out["bg"] = bg
    return out or None


def room_meta(d):
    """A party room's {name, by, created, access, allowed, dropPause, duck, emoteSets, gifFilter, subStyle, theme},
    each only when set. A name keeps the room until it's deleted; `by` (its creator) and who may join don't
    depend on it (review R1: clearing the name once dropped the creator and the guest list, so any guest
    could take an invite-only room).
    access "list": only `by` and the names in `allowed` may join (10-31); else anyone signed in.
    dropPause is stored only as False, duck, gifFilter, subStyle and theme only when they aren't the default
    (spec 2026-11-06), emoteSets only when the room has its own (else it uses the server's)."""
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


def edit_meta(meta, user, m):
    """Edit room's room-meta frame applied to `meta`: the new meta. Anyone renames it and changes its
    settings (dropPause, duck, emoteSets, gifFilter, subStyle, theme); only its creator takes the name away (no
    name makes it a passing room again: wiped once empty, so a guest could get round creator-only delete)
    or changes who may join.
    Its creator (`by`) is set before anyone can edit it: by create, or by the hello that made it."""
    meta = dict(meta)
    creator = meta.get("by", "")
    if "name" in m:
        name = room_name(m.get("name"))
        if name or user == creator:
            meta["name"] = name
    for k in ("dropPause", "duck", "emoteSets", "gifFilter", "subStyle", "theme"):
        if k in m:
            meta[k] = m[k]
    if "access" in m and user == creator:
        if m.get("access") == "list":
            meta["access"], meta["allowed"] = "list", room_allowed(m.get("allowed"))
        else:
            meta.pop("access", None)
            meta.pop("allowed", None)
    return room_meta(meta)


def show_key(x):
    """A listed show's series id, or a listed movie's id."""
    return x.get("series") or x.get("movie")


def clean_shows(v):
    """The room's list: shows {series, next, by} and, since 2026-11-02, movies {movie, by} (each browser
    downloads a movie's first stretch ahead, in pieces: web/local-copy-roll.js)."""
    if not isinstance(v, list):
        return []
    out, seen = [], set()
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
    def __init__(self):
        self.timeline = tlmod.Timeline()
        self.meta = {}
        self.shows = []  # [{series, next, by} | {movie, by}]: what every browser downloads ahead (§12)
        self.stream_only = set()  # who downloads nothing in this room (their own choice; the rest download)
        # series -> when its `next` last changed (wall ms). A browser moves a show on past a `next` Jellyfin
        # marked played after this (room.js healNext: Show B S2E19, left at 96% on 11-10 before leftShow
        # existed); one picked by hand later than its last play (a rewatch) stays. Every listed show has one.
        self.next_at = {}
        self.gifs = []  # the room's own GIFs, oldest first (chat/gifs.py; roomgifs.py adds and removes)

    @property
    def drop_pause(self):
        """Hold the room when a viewer drops (timeline.py leave): on unless someone turned it off."""
        return self.meta.get("dropPause") is not False

    @property
    def kept(self):
        """A named room stays until someone deletes it; an unnamed one goes once empty for roomGraceMin."""
        return bool(self.meta.get("name"))

    def lets_in(self, user):
        """Anyone, unless it's invite-only: then its creator and the names on its list."""
        m = self.meta
        return m.get("access") != "list" or user == m.get("by") or user in m.get("allowed", [])

    def shows_edit(self, op, series=None, next_ep=None, who="", shows=None, movie=None, now=None):
        """The `shows` frame: the room's list of shows (spec 2026-10-30 §12). Every browser downloads the
        next episodes of each, from the show's `next` (the episode the room is up to: Next Up of whoever
        added it, then moved on as the room watches, or set by hand). Not playback: nobody's timeline
        changes. add (an id already there: False), next (set the episode), set (the whole list at once:
        Edit room's Save, the only way to remove or reorder; `shows` [{series, next} | {movie}], each
        keeping its `by` when it was already listed). A movie (`movie` instead of `series`) is added the
        same way; it has no next. False for a bad or no-op edit. A show whose next changes
        (added, or a new next) is stamped `now` in next_at; a Save that keeps it keeps its stamp."""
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

    def set_stream_only(self, user, on):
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

    def shows_wire(self):
        """The list as frames and history.json carry it: a show's next_at stamp as its `nextAt`."""
        return [dict(x, nextAt=self.next_at[x["series"]]) if "series" in x else dict(x) for x in self.shows]

    def to_json(self, now, active):
        """history.json's "party" section, or None when there's nothing to keep. `active` is the room's
        last use (the homepage sorts by it)."""
        tl = self.timeline.to_json(now)
        if tl is None and not self.meta and not self.shows and not self.stream_only and not self.gifs:
            return None
        d = {"meta": dict(self.meta), "shows": self.shows_wire(), "active": active}
        if self.stream_only:
            d["streamOnly"] = sorted(self.stream_only)
        if self.gifs:
            d["gifs"] = list(self.gifs)
        if tl is not None:
            d["timeline"] = tl
        return d

    @classmethod
    def from_json(cls, d):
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
