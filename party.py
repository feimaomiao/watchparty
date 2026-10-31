"""A party room's own state (spec 2026-10-30), pure: its timeline and its meta (name, creator, who
may join). `Room.party` holds one for a `room:` group and is None for a Jellyfin SyncPlay group, so
"is this a party room" has one answer."""
import logging
import timeline as tlmod
from wire import _clean_field

log = logging.getLogger("watchparty")
ROOM_ALLOWED_MAX = 50


def room_name(v):
    return _clean_field(v, 60).strip() if isinstance(v, str) else ""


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


def edit_meta(meta, user, m, now):
    """Edit room's room-meta frame applied to `meta`: the new meta. Anyone renames it (no name makes it
    a passing room again: wiped once empty, open to anyone); only its creator changes who may join.
    The first editor of a room nobody created becomes its creator."""
    meta = dict(meta)
    if "name" in m:
        meta["name"] = room_name(m.get("name"))
    creator = meta.get("by") or user
    if "access" in m and user == creator:
        if m.get("access") == "list":
            meta["access"], meta["allowed"] = "list", room_allowed(m.get("allowed"))
        else:
            meta.pop("access", None)
            meta.pop("allowed", None)
    return room_meta(dict(meta, by=creator, created=meta.get("created") or int(now)))


class PartyRoom:
    def __init__(self):
        self.timeline = tlmod.Timeline()
        self.meta = {}

    @property
    def kept(self):
        """A named room stays until someone deletes it; an unnamed one goes once empty for roomGraceMin."""
        return bool(self.meta.get("name"))

    def lets_in(self, user):
        """Anyone, unless it's invite-only: then its creator and the names on its list."""
        m = self.meta
        return m.get("access") != "list" or user == m.get("by") or user in m.get("allowed", [])

    def to_json(self, now, active):
        """history.json's "party" section, or None when there's nothing to keep. `active` is the room's
        last use (the homepage sorts by it)."""
        tl = self.timeline.to_json(now)
        if tl is None and not self.meta:
            return None
        d = {"meta": dict(self.meta), "active": active}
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
        return p
