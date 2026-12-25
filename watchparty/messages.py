"""The messages on /ws, each with its shape: what a page sends (PageMessage) and what the server sends (ServerMessage).

docs/architecture.md says what they are for.

A page's message can hold anything. read_message checks that it is an object of a known type and nothing more,
so every other field is Unchecked: it may be missing or of another type until its handler has looked. A Sent one is
no different here. It is one our pages never leave out, and their own types (tests/gen_protocol.py) hold them to it.
"""

import json
from collections.abc import Iterator
from typing import (
    Literal,
    NotRequired,
    Required,
    TypeAliasType,
    TypedDict,
    cast,
    get_args,
    get_type_hints,
)

from watchparty.chat.gifs import Attached, Gif, OwnGif
from watchparty.chat.stickers import StickerWire
from watchparty.jsonfile import Json
from watchparty.room.party import RoomMeta, ShowWire
from watchparty.room.timeline import TimelineWire
from watchparty.wire import HistoryWire

type Unchecked[T] = Json  # a T from an honest page
type Sent[T] = Json  # the same, and an honest page always sends it


# ---- what a page sends ----
class HelloIn(TypedDict, total=False):
    """The first message, and only that.

    back: how a reconnecting page lost its last socket (wire.back_note), play: where its player is
    (wire.clean_play).
    """

    type: Required[Literal["hello"]]
    groupId: Sent[str]
    user: Sent[str]
    token: Unchecked[str]
    player: Unchecked[bool]
    back: Unchecked[dict[str, object]]
    play: Unchecked[dict[str, object]]


class MsgIn(TypedDict, total=False):
    """gif: the one it carries (chat/gifs.py attach), which is then all there is."""

    type: Required[Literal["msg"]]
    text: Unchecked[str]
    gif: Unchecked[Attached]
    item: Unchecked[str]
    replyTo: Unchecked[str]


class ReactIn(TypedDict, total=False):
    type: Required[Literal["react"]]
    id: Sent[str]
    emoji: Sent[str]


class NickIn(TypedDict, total=False):
    type: Required[Literal["nick"]]
    nick: Sent[str]


class ColorIn(TypedDict, total=False):
    type: Required[Literal["color"]]
    color: Sent[str]


class TypingIn(TypedDict, total=False):
    type: Required[Literal["typing"]]
    state: Sent[bool]


class StickerIn(TypedDict, total=False):
    type: Required[Literal["sticker"]]
    e: Unchecked[str]
    gif: Unchecked[Attached]
    x: Sent[float]
    y: Sent[float]
    s: Sent[float]


class UnstickerIn(TypedDict, total=False):
    type: Required[Literal["unsticker"]]
    id: Sent[str]


class SuboffsetIn(TypedDict, total=False):
    type: Required[Literal["suboffset"]]
    item: Sent[str]
    s: Sent[float]


class SubfileIn(TypedDict, total=False):
    """key None: Jellyfin's own subtitle again."""

    type: Required[Literal["subfile"]]
    item: Sent[str]
    sub: Unchecked[int]
    key: Sent[str | None]
    fmt: Unchecked[str]


class ClockIn(TypedDict, total=False):
    type: Required[Literal["clock"]]
    c: Sent[float]


class RoomMetaIn(TypedDict, total=False):
    """A change in Settings, This room or Shows: only what is there changes (party.edit_meta)."""

    type: Required[Literal["room-meta"]]
    name: Unchecked[str]
    access: Unchecked[str]
    allowed: Unchecked[list[str]]
    dropPause: Unchecked[bool]
    duck: Unchecked[dict[str, object]]
    emoteSets: Unchecked[list[str]]
    gifFilter: Unchecked[str]
    subStyle: Unchecked[dict[str, object] | None]
    theme: Unchecked[dict[str, object] | None]
    shows: Unchecked[list[object]]


class ShowsIn(TypedDict, total=False):
    type: Required[Literal["shows"]]
    op: Sent[str]
    series: Unchecked[str]
    next: Unchecked[str | None]
    movie: Unchecked[str]


class CopyPrefIn(TypedDict, total=False):
    type: Required[Literal["copy-pref"]]
    streamOnly: Sent[bool]


class CopyStateIn(TypedDict, total=False):
    type: Required[Literal["copy-state"]]
    item: Sent[str]
    mode: Sent[str]
    ahead: Sent[float]
    held: Sent[float]
    budget: Sent[float]
    state: Sent[str]
    eta: Sent[float | None]


class TlLoadIn(TypedDict, total=False):
    type: Required[Literal["tl-load"]]
    item: Sent[str]
    pos: Sent[float]
    audio: Unchecked[int]
    sub: Unchecked[int]
    queue: Sent[list[str]]
    play: Sent[bool]


class TlCmdIn(TypedDict, total=False):
    """via: what was pressed, for the log."""

    type: Required[Literal["tl-cmd"]]
    op: Sent[str]
    pos: Unchecked[float]
    rev: Unchecked[int]
    via: Unchecked[str]


class TlReadyIn(TypedDict, total=False):
    type: Required[Literal["tl-ready"]]
    rev: Sent[int]


class TlWaitIn(TypedDict, total=False):
    type: Required[Literal["tl-wait"]]
    rev: Sent[int]
    on: Sent[bool]


class TlEndedIn(TypedDict, total=False):
    type: Required[Literal["tl-ended"]]
    rev: Sent[int]


class TlNextIn(TypedDict, total=False):
    type: Required[Literal["tl-next"]]
    op: Sent[str]
    item: Sent[str]
    rev: Sent[int]
    pos: Unchecked[float]


class TlPlayerIn(TypedDict, total=False):
    type: Required[Literal["tl-player"]]
    on: Sent[bool]


class CallJoinIn(TypedDict, total=False):
    """resume: back in a call it was in, pure: which was in pure mode."""

    type: Required[Literal["call-join"]]
    id: Unchecked[str]
    cam: Sent[bool]
    mic: Sent[bool]
    photos: Sent[bool]
    resume: Unchecked[bool]
    pure: Unchecked[bool]


class CallLeaveIn(TypedDict):
    type: Literal["call-leave"]


class CallMediaIn(TypedDict, total=False):
    type: Required[Literal["call-media"]]
    cam: Sent[bool]
    mic: Sent[bool]
    photos: Sent[bool]


class CallPureIn(TypedDict, total=False):
    """paused: switching to it paused the room's playback."""

    type: Required[Literal["call-pure"]]
    on: Sent[bool]
    paused: Sent[bool]


class RtcIn(TypedDict, total=False):
    """data: the pages' own, passed on as it is."""

    type: Required[Literal["rtc"]]
    to: Sent[str]
    kind: Sent[str]
    data: Sent[object]


class PhotoReqIn(TypedDict, total=False):
    type: Required[Literal["call-photo-req"]]
    to: Sent[str]
    rid: Sent[str]
    p2p: Unchecked[bool]


class PhotoPartIn(TypedDict, total=False):
    type: Required[Literal["call-photo-part"]]
    rid: Sent[str]
    seq: Sent[int]
    data: Sent[str]


class PhotoEndIn(TypedDict, total=False):
    type: Required[Literal["call-photo-end"]]
    rid: Sent[str]
    w: Sent[int]
    h: Sent[int]
    p2p: Unchecked[bool]


class PhotoNoIn(TypedDict, total=False):
    type: Required[Literal["call-photo-no"]]
    rid: Sent[str]
    reason: Sent[str]


class CallStatsIn(TypedDict, total=False):
    type: Required[Literal["call-stats"]]
    data: Sent[dict[str, object]]


class CallEventIn(TypedDict, total=False):
    type: Required[Literal["call-event"]]
    data: Sent[dict[str, object]]


type TimelineIn = TlLoadIn | TlCmdIn | TlReadyIn | TlWaitIn | TlEndedIn | TlNextIn
type CallIn = CallJoinIn | CallLeaveIn | CallMediaIn | CallPureIn | RtcIn
type PhotoIn = PhotoReqIn | PhotoPartIn | PhotoEndIn | PhotoNoIn
type PageMessage = (
    MsgIn
    | ReactIn
    | NickIn
    | ColorIn
    | TypingIn
    | StickerIn
    | UnstickerIn
    | SuboffsetIn
    | SubfileIn
    | ClockIn
    | RoomMetaIn
    | ShowsIn
    | CopyPrefIn
    | CopyStateIn
    | TlPlayerIn
    | TimelineIn
    | CallIn
    | PhotoIn
    | CallStatsIn
    | CallEventIn
)


def message_types(shapes: object) -> Iterator[str]:
    """The `type` of each message in a union of them."""
    if isinstance(shapes, TypeAliasType):
        yield from message_types(shapes.__value__)
    elif isinstance(shapes, type):
        yield from get_args(get_type_hints(shapes)["type"])
    else:
        for shape in get_args(shapes):
            yield from message_types(shape)


PAGE_TYPES = frozenset(message_types(PageMessage))


def _read(raw: str) -> dict[str, Json] | None:
    try:
        m: Json = json.loads(raw)
    except (ValueError, RecursionError):
        return None
    return m if isinstance(m, dict) else None


def read_message(raw: str) -> PageMessage | None:
    """A message from a page past its hello; None: nothing this server knows."""
    m = _read(raw)
    kind = m.get("type") if m is not None else None
    return cast(PageMessage, m) if isinstance(kind, str) and kind in PAGE_TYPES else None


def read_hello(raw: str) -> HelloIn | None:
    m = _read(raw)
    return cast(HelloIn, m) if m is not None and m.get("type") == "hello" else None


# ---- what the server sends ----
class Waiting(TypedDict):
    """Someone, by the name shown."""

    user: str
    name: str


class Present(TypedDict):
    """Someone here. pic: the id of their account picture, "" for none."""

    user: str
    name: str
    pic: str


class SubFile(TypedDict):
    """A subtitle the room plays from its synced copy. key: its file's (subsync.py)."""

    sub: int
    key: str
    fmt: str


class MemberView(TypedDict):
    id: str
    user: str
    nick: str
    cam: bool
    mic: bool
    grace: bool
    photos: bool


class CallView(TypedDict):
    """A room's call. pureBy: who switched it to pure mode."""

    members: list[MemberView]
    pure: bool
    pureBy: str
    purePaused: bool


class IceServer(TypedDict):
    """An RTCIceServer, as the browser takes it."""

    urls: list[str]
    username: NotRequired[str]
    credential: NotRequired[str]


class JoinedTimeline(TimelineWire):
    waitingFor: list[Waiting]


class JoinedOut(TypedDict):
    """The answer to a hello: the room as it is.

    present: the names of `who`, for a page from before it. pics: {user: picture id} of the history's
    writers. goneGifs: the ids of personal GIFs shown here that are in nobody's set any more. gifSearch: the
    search key's id, None without a search. fresh: no room had this id, so this hello made one (a mistyped
    link, or one whose room is gone). now: the server's clock, in ms.
    """

    type: Literal["joined"]
    room: str
    you: str
    nick: str
    color: str
    history: list[HistoryWire]
    present: list[str]
    who: list[Present]
    pics: dict[str, str]
    reactionSet: list[str]
    emoteRev: int
    build: str
    call: CallView
    stickers: list[StickerWire]
    suboffsets: dict[str, float]
    subfiles: dict[str, SubFile]
    timeline: JoinedTimeline
    meta: RoomMeta
    shows: list[ShowWire]
    gifs: list[Gif]
    myGifs: list[OwnGif]
    goneGifs: list[str]
    gifSearch: str | None
    streamOnly: bool
    fresh: bool
    now: int


class ErrorOut(TypedDict):
    """Why a hello is refused (rooms-full: why a room's new name is). by, name: the invite-only room's."""

    type: Literal["error"]
    reason: Literal["bad-hello", "auth", "auth-unavailable", "room-deleted", "not-invited", "rooms-full"]
    by: NotRequired[str]
    name: NotRequired[str]


class MsgOut(HistoryWire):
    type: Literal["msg"]


class ReactOut(TypedDict):
    """users: everyone whose reaction this now is."""

    type: Literal["react"]
    id: str
    emoji: str
    users: list[str]


class ProfileOut(TypedDict):
    type: Literal["profile"]
    nick: str
    color: str


class PresentOut(TypedDict):
    type: Literal["present"]
    users: list[str]
    who: list[Present]


class TypingOut(TypedDict):
    type: Literal["typing"]
    users: list[Waiting]


class EmotesOut(TypedDict):
    type: Literal["emotes"]
    rev: int


class StickerOut(StickerWire):
    """evicted: the ids it pushed off the board."""

    type: Literal["sticker"]
    evicted: list[str]


class UnstickerOut(TypedDict):
    type: Literal["unsticker"]
    id: str


class StickerNoOut(TypedDict):
    type: Literal["sticker-no"]
    reason: Literal["bad", "cooldown", "full"]
    retry_ms: int


class GifsOut(TypedDict):
    type: Literal["gifs"]
    gifs: list[Gif]
    op: Literal["add", "remove"]
    name: str
    user: str
    nick: str


class MyGifsOut(TypedDict):
    """A person's own GIFs, to that person alone."""

    type: Literal["my-gifs"]
    gifs: list[OwnGif]


class GifGoneOut(TypedDict):
    """A personal GIF shown in the room was removed: pages draw its name instead."""

    type: Literal["gif-gone"]
    id: str


class GifSearchOut(TypedDict):
    """The search key changed. id: the new one's, None without a search (room/gifsearch.py)."""

    type: Literal["gif-search"]
    id: str | None


class SuboffsetOut(TypedDict):
    type: Literal["suboffset"]
    item: str
    s: float
    user: str
    nick: str


class SubfileOut(TypedDict):
    """key None (sub and fmt too): Jellyfin's own subtitle again."""

    type: Literal["subfile"]
    item: str
    sub: int | None
    key: str | None
    fmt: str | None
    user: str
    nick: str


class ClockOut(TypedDict):
    """c: the page's own number back, s: the server's clock in ms."""

    type: Literal["clock"]
    c: float
    s: int


class RoomMetaOut(TypedDict):
    type: Literal["room-meta"]
    meta: RoomMeta
    user: str


class RoomDeletedOut(TypedDict):
    type: Literal["room-deleted"]
    user: str


class ShowsOut(TypedDict):
    type: Literal["shows"]
    shows: list[ShowWire]


class CopyPrefOut(TypedDict):
    type: Literal["copy-pref"]
    streamOnly: bool


class CopyUser(TypedDict):
    """What someone's page holds of what the room plays (hub.CopyState).

    state "away": their connection just died while the room plays on, and there are no amounts.
    """

    user: str
    name: str
    item: str | None
    mode: str
    state: str
    eta: int | None
    ahead: NotRequired[int]
    held: NotRequired[int]
    budget: NotRequired[int]


class CopyStatesOut(TypedDict):
    type: Literal["copy-states"]
    users: list[CopyUser]


class TimelineOut(TimelineWire):
    type: Literal["timeline"]
    now: int
    waitingFor: list[Waiting]


class TlWaitingOut(TypedDict):
    type: Literal["tl-waiting"]
    rev: int
    waitingFor: list[Waiting]


class CallStateOut(CallView):
    type: Literal["call-state"]


class Probe(TypedDict):
    """The relay probe's socket, and the ticket that opens it (relayprobe.py)."""

    path: str
    ticket: str


class CallOkOut(TypedDict):
    """relay: relayed pairs only."""

    type: Literal["call-ok"]
    id: str
    peers: list[str]
    ice: NotRequired[list[IceServer]]
    relay: NotRequired[bool]
    probe: NotRequired[Probe]


class CallErrorOut(TypedDict):
    type: Literal["call-error"]
    reason: Literal["bad-id", "id-taken"]


# `from` is a keyword, so these can't be classes. It is the call id of the page it comes from.
RtcOut = TypedDict("RtcOut", {"type": Literal["rtc"], "from": str, "kind": str, "data": Json})
PhotoReqOut = TypedDict(
    "PhotoReqOut",
    {
        "type": Literal["call-photo-req"],
        "from": str,
        "rid": str,
        "user": str,
        "nick": str,
        "p2p": NotRequired[bool],
    },
)
PhotoPartOut = TypedDict(
    "PhotoPartOut", {"type": Literal["call-photo-part"], "from": str, "rid": str, "seq": int, "data": str}
)
PhotoEndOut = TypedDict(
    "PhotoEndOut",
    {"type": Literal["call-photo-end"], "from": str, "rid": str, "w": int, "h": int, "p2p": NotRequired[bool]},
)
PhotoNoOut = TypedDict("PhotoNoOut", {"type": Literal["call-photo-no"], "from": str, "rid": str, "reason": str})


type ServerMessage = (
    JoinedOut
    | ErrorOut
    | MsgOut
    | ReactOut
    | ProfileOut
    | PresentOut
    | TypingOut
    | EmotesOut
    | StickerOut
    | UnstickerOut
    | StickerNoOut
    | GifsOut
    | MyGifsOut
    | GifGoneOut
    | GifSearchOut
    | SuboffsetOut
    | SubfileOut
    | ClockOut
    | RoomMetaOut
    | RoomDeletedOut
    | ShowsOut
    | CopyPrefOut
    | CopyStatesOut
    | TimelineOut
    | TlWaitingOut
    | CallStateOut
    | CallOkOut
    | CallErrorOut
    | RtcOut
    | PhotoReqOut
    | PhotoPartOut
    | PhotoEndOut
    | PhotoNoOut
)


def dump(m: ServerMessage) -> str:
    return json.dumps(m)
