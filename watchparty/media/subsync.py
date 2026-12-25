"""The party room's subtitle sync: one subtitle track aligned to the sound track picked, by ffsubsync."""

from __future__ import annotations

import asyncio
import collections
import gzip
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import tempfile
import time
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Literal, NamedTuple, NotRequired, TypedDict

from aiohttp import ClientError, ClientSession, ClientTimeout, web

from watchparty import identity, keys
from watchparty.identity import _TOKEN_RE
from watchparty.jsonfile import write_json
from watchparty.wire import _ITEM_ID_RE, BadBody, read_json_object

if TYPE_CHECKING:
    from watchparty.jsonfile import Json

log = logging.getLogger("watchparty")


# ---- /subsync: does this subtitle match this sound? ----
# The room asks once a subtitle has played a while (web/src/room/player/sub-timing.ts). ffmpeg reads the original
# through Jellyfin (/Items/{id}/Download with the viewer's own token) and writes
# the picked track as 16 kHz mono WAV (in an mkv the whole file is read: 37 s for a 3.6 GB 2160p
# episode on the test host, 14-20 s for a 1080p one); ffsubsync lines the subtitle up with the speech in
# it (~2 s) and writes the result. Measured against the library sweep's speech-checked offsets
# (an audit of real episodes): Show B S01E04 -46.58 s for -46.80, Show A S01E05 on its Japanese track
# -15.64 for -15.64 -- but Show A S01E02 -9.59 x0.999 for -7.11 x0.993, so it's offered, never applied
# by itself. Always aligned from Jellyfin's SRT of the subtitle: the same subtitle as ASS came out
# +60 x0.96 (the cap: nonsense), and an answer at the cap is refused. An ASS subtitle's synced file
# is Jellyfin's ASS with ffsubsync's change applied to its times (shift_ass: out = scale * in +
# offset, which a fit of its SRT output confirms to 1 ms). One job at a time, niced: it reads the
# file someone is watching. Results
# (offset, speed, fit, the synced file) are kept beside config.json, keyed by item, media source,
# subtitle, track and format, so a page that asks again -- or the next viewer -- gets the answer.
# A subtitle of ANOTHER episode gets an offset too (mismatch; a multi-part series, 2026-12-16: the
# downloads counted half-hours, the files stories, so S01E16's held E28's lines: -59.29 s x0.96).
SUBSYNC_BODY_MAX = 2048
# a subtitle file larger than this isn't one. Fansub Show A S2 ASS tracks are 17 MB (64k events, all
# but ~260 of them frame-by-frame OP/ED karaoke), their SRT 8.4 MB: 8 MiB refused them (2026-11-10)
SUB_MAX_BYTES = 32 * 1024 * 1024
SRT_MIN_CUE_S = 0.2  # shorter SRT cues are karaoke/typesetting frames, not speech (trim_srt)
SUBSYNC_KEEP = 400  # results kept (oldest dropped with their files)
SUBSYNC_QUEUE_MAX = 6  # jobs waiting at once, server-wide
SUBSYNC_RETRY_S = 600  # a failed job is asked again only after this
DECODE_TIMEOUT_S = 600
WAV_BYTES_S = 32000  # a second of decode_cmd's WAV (16 kHz, mono, 16-bit)
SYNC_TIMEOUT_S = 300
MAX_OFFSET_S = 60  # ffsubsync's default and Bazarr's guard; two-part files can need more
# mismatch: measured 2026-12-17 (multi-part seasons, whose downloads hold other episodes' lines).
# Those fit 0.04-0.23, right ones 0.18-0.50, but two the library audit confirmed by speech (Show A S04E01
# -11.9 s, S04E07 +21.9 s) only 0.08-0.11, at x1.000. No cutoff parts them, so it takes a poor fit, a
# long move AND a change of speed: that refuses 23 of the 32 wrong ones, and none of the right ones.
FIT_MIN = 0.16
FIT_MOVE_S = 3
FMTS = ("srt", "ass")
_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{24}$")
_FILE_RE = re.compile(r"^([A-Za-z0-9_-]{24})\.(srt|ass)$")
_OFFSET_RE = re.compile(r"offset seconds:\s*(-?\d+(?:\.\d+)?)")
_SCALE_RE = re.compile(r"framerate scale factor:\s*(\d+(?:\.\d+)?)")
_SCORE_RE = re.compile(r"\bscore:\s*(-?\d+(?:\.\d+)?)")
_ERR_TAIL = 600


class Tools(TypedDict):
    ffmpeg: str
    ffsubsync: str


class Synced(TypedDict):
    """A job's answer. fit: ffsubsync's score per 10 ms of sound (parse_fit), data: the synced file."""

    offset: float
    scale: float
    fit: float | None
    data: bytes


class Kept(TypedDict):
    """An answer as index.json keeps it. key: its file's name; fit is absent from ones kept before 2026-12-17."""

    key: str
    offset: float
    scale: float
    fit: NotRequired[float | None]
    fmt: str
    at: int


type SubsyncIndex = dict[str, Kept]  # index.json (SubsyncStore)


class JobReply(TypedDict):
    """What POST /subsync answers. The rest of a Kept: once it is done."""

    ok: bool
    state: NotRequired[Literal["queued", "running", "done", "failed"]]
    error: NotRequired[str | None]
    offset: NotRequired[float]
    scale: NotRequired[float]
    key: NotRequired[str]
    fmt: NotRequired[str]


class Job(TypedDict):
    """A job not done yet. why and at (monotonic): a failed one's."""

    state: Literal["queued", "running", "failed"]
    user: str
    why: NotRequired[str]
    at: NotRequired[float]


type SyncArgs = tuple[str, str, str, int, int, str]  # (token, item, msid, sub, pos, fmt)
type Runner = Callable[[str, str, str, int, int, str], Awaitable[Synced]]


class Sync(NamedTuple):
    """How subtitles are synced here, and where the answers are kept."""

    run: Runner
    store: SubsyncStore


class SyncState(TypedDict):
    """app[keys.SUBSYNC]. sync: None where there is none. jobs: by the store's key."""

    sync: Sync | None
    jobs: dict[str, Job]
    lock: asyncio.Lock
    tasks: set[asyncio.Task[None]]


class SubsyncError(Exception):
    """A job that ended without an answer; .why is the short reason the room shows."""

    def __init__(self, why: str, detail: str = "") -> None:
        super().__init__(why)
        self.why, self.detail = why, detail


_SRT_TIME_RE = re.compile(r"(\d+):(\d\d):(\d\d)[,.](\d{1,3})\s*-->\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})")


def trim_srt(body: bytes) -> bytes:
    """An SRT without its cues shorter than SRT_MIN_CUE_S.

    Those are what a fansub's karaoke and typesetting become in SRT (one cue per frame, tens of thousands),
    which isn't speech for ffsubsync to line up. Anything it can't read as cues is returned as it came.
    """
    try:
        text = body.decode("utf-8-sig")
    except (UnicodeDecodeError, AttributeError):
        return body
    blocks, kept, dropped = re.split(r"\r?\n\s*\r?\n", text.strip()), [], 0
    for b in blocks:
        m = _SRT_TIME_RE.search(b)
        if m:
            g = [int(x) for x in m.groups()]
            t0 = g[0] * 3600 + g[1] * 60 + g[2] + int(m.group(4).ljust(3, "0")) / 1000
            t1 = g[4] * 3600 + g[5] * 60 + g[6] + int(m.group(8).ljust(3, "0")) / 1000
            if t1 - t0 < SRT_MIN_CUE_S:
                dropped += 1
                continue
        kept.append(b)
    if not dropped or not kept:
        return body
    return ("\n\n".join(kept) + "\n").encode("utf-8")


def find_tools(ffmpeg: str = "ffmpeg") -> Tools | None:
    """-> {ffmpeg, ffsubsync} paths when both are installed, else None (the room offers no sync).

    `ffmpeg`: config ffmpeg ("" or "none": none).
    """
    ff = shutil.which(ffmpeg) if ffmpeg and ffmpeg != "none" else None
    fs = shutil.which("ffsubsync")
    return {"ffmpeg": ff, "ffsubsync": fs} if ff and fs else None


def decode_cmd(ffmpeg: str, token: str, item: str, pos: int, wav: str) -> list[str]:
    return [
        "nice",
        "-n",
        "10",
        ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-headers",
        "Authorization: %s\r\n" % identity.jellyfin_auth(token),
        "-i",
        "%s/Items/%s/Download" % (identity.JELLYFIN_URL, item),
        "-map",
        "0:a:%d" % pos,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "-y",
        wav,
    ]


def sync_cmd(tools: Tools, wav: str, sub_in: str, sub_out: str) -> list[str]:
    return [
        "nice",
        "-n",
        "10",
        tools["ffsubsync"],
        wav,
        "-i",
        sub_in,
        "-o",
        sub_out,
        "--max-offset-seconds",
        str(MAX_OFFSET_S),
        "--ffmpeg-path",
        os.path.dirname(tools["ffmpeg"]),
    ]


_ASS_T = re.compile(r"^(\d+):(\d{2}):(\d{2})\.(\d{2})$")


def _ass_s(t: str) -> float:
    m = _ASS_T.match(t)
    if not m:
        raise ValueError(t)
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 100


def _ass_t(x: float) -> str:
    cs = int(round(max(0.0, x) * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    return "%d:%02d:%02d.%02d" % (h, m, cs // 100, cs % 100)


def shift_ass(text: str, scale: float, offset: float) -> str:
    """An ASS/SSA subtitle with every event's Start and End moved to scale * t + offset (not before 0)."""
    out: list[str] = []
    fields, events = None, False
    for line in text.splitlines(keepends=True):
        st = line.strip()
        if st.startswith("["):
            events, fields = st.lower() == "[events]", None
        elif events and st.lower().startswith("format:"):
            fields = [f.strip().lower() for f in st.split(":", 1)[1].split(",")]
        elif events and fields and (st.startswith("Dialogue:") or st.startswith("Comment:")):
            head, rest = line.split(":", 1)
            parts = rest.split(",", len(fields) - 1)
            for name in ("start", "end"):
                i = fields.index(name) if name in fields else -1
                if 0 <= i < len(parts):
                    lead = parts[i][: len(parts[i]) - len(parts[i].lstrip())]
                    try:
                        parts[i] = lead + _ass_t(scale * _ass_s(parts[i].strip()) + offset)
                    except ValueError:
                        pass
            line = head + ":" + ",".join(parts)
        out.append(line)
    return "".join(out)


def parse_result(text: str | None) -> tuple[float, float] | None:
    """The log of ffsubsync -> (offset seconds, speed scale), or None when it found neither."""
    o, s = _OFFSET_RE.findall(text or ""), _SCALE_RE.findall(text or "")
    if not o or not s:
        return None
    return round(float(o[-1]), 3), round(float(s[-1]), 4)


def parse_fit(text: str, seconds: float) -> float | None:
    """The fit that ffsubsync's log gives, or None.

    ffsubsync's score for the answer it settled on, per 10 ms frame of the sound (it adds up agreement frame
    by frame, so it grows with the length): None when it printed none.
    """
    s = _SCORE_RE.findall(text or "")
    return round(float(s[-1]) / (seconds * 100), 3) if s and seconds > 0 else None


def mismatch(offset: float, scale: float, fit: float | None) -> bool:
    """Whether the lines aren't this sound's (another episode's).

    A poor fit, and only after a long move and a change of speed, which is what ffsubsync does to find
    anything at all in them.
    """
    return fit is not None and fit < FIT_MIN and abs(offset) >= FIT_MOVE_S and abs(scale - 1) >= 0.0005


async def _run_proc(cmd: list[str], timeout: float, why: str) -> str:
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
        )
    except OSError as e:
        raise SubsyncError(why, str(e)) from e
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout)
    except (asyncio.TimeoutError, asyncio.CancelledError) as e:
        if proc.returncode is None:
            proc.kill()
        await proc.wait()
        if isinstance(e, asyncio.CancelledError):  # (the server stopping)
            raise
        raise SubsyncError("timeout", why) from e
    text = out.decode("utf-8", "replace")
    if proc.returncode != 0:
        raise SubsyncError(why, text[-_ERR_TAIL:])
    return text


def real_runner(tools: Tools) -> Runner:
    """The job itself: (token, item, msid, sub, pos, fmt) -> {offset, scale, fit, data (the synced file)}."""

    async def fetch(token: str, item: str, msid: str, sub: int, fmt: str) -> bytes:
        url = "%s/Videos/%s/%s/Subtitles/%d/0/Stream.%s" % (identity.JELLYFIN_URL, item, msid, sub, fmt)
        try:
            async with ClientSession(timeout=ClientTimeout(total=60)) as s:
                async with s.get(url, headers={"Authorization": identity.jellyfin_auth(token)}) as r:
                    if r.status != 200:
                        raise SubsyncError("subtitle", "Jellyfin %d" % r.status)
                    body = bytearray()  # (+= on bytes copies all of it each chunk: quadratic)
                    async for chunk in r.content.iter_chunked(65536):
                        body += chunk
                        if len(body) > SUB_MAX_BYTES:
                            break
        except (ClientError, OSError, asyncio.TimeoutError) as e:
            raise SubsyncError("subtitle", str(e) or type(e).__name__) from e
        if not body or len(body) > SUB_MAX_BYTES:
            raise SubsyncError("subtitle", "%d bytes" % len(body))
        return bytes(body)

    async def run(token: str, item: str, msid: str, sub: int, pos: int, fmt: str) -> Synced:
        loop = asyncio.get_running_loop()
        # (a fansub's SRT runs to tens of thousands of cues: parsed off the event loop)
        body = await loop.run_in_executor(None, trim_srt, await fetch(token, item, msid, sub, "srt"))
        tmp = tempfile.mkdtemp(prefix="wp-subsync-")
        try:
            sub_in, sub_out, wav = (os.path.join(tmp, n) for n in ("in.srt", "out.srt", "sound.wav"))
            with open(sub_in, "wb") as f:
                f.write(body)
            await _run_proc(decode_cmd(tools["ffmpeg"], token, item, pos, wav), DECODE_TIMEOUT_S, "sound")
            text = await _run_proc(sync_cmd(tools, wav, sub_in, sub_out), SYNC_TIMEOUT_S, "sync")
            got = parse_result(text)
            if got is None or not os.path.exists(sub_out):
                raise SubsyncError("sync", text[-_ERR_TAIL:])
            if abs(got[0]) >= MAX_OFFSET_S - 0.5:  # pinned to the cap: it found nothing it trusts
                raise SubsyncError("unsure", "offset %+.2f x%.4f" % got)
            fit = parse_fit(text, os.path.getsize(wav) / WAV_BYTES_S)
            if mismatch(*got, fit):
                raise SubsyncError("mismatch", "offset %+.2f x%.4f fit %.3f" % (*got, fit))
            if fmt == "ass":
                ass = (await fetch(token, item, msid, sub, "ass")).decode("utf-8-sig", "replace")
                shifted = await loop.run_in_executor(None, shift_ass, ass, got[1], got[0])
                data = shifted.encode("utf-8")
            else:
                with open(sub_out, "rb") as f:
                    data = f.read()
            return {"offset": got[0], "scale": got[1], "fit": fit, "data": data}
        finally:
            shutil.rmtree(tmp, ignore_errors=True)  # (the WAV: ~120 MB for an hour)

    return run


def _kept(v: Json) -> Kept | None:
    """An answer read back from index.json, or None: not one."""
    if not isinstance(v, dict):
        return None
    key, offset, scale, fmt, at = v.get("key"), v.get("offset"), v.get("scale"), v.get("fmt"), v.get("at")
    if not (isinstance(key, str) and _KEY_RE.match(key) and isinstance(fmt, str) and fmt in FMTS):
        return None
    if not (isinstance(offset, (int, float)) and isinstance(scale, (int, float))):
        return None
    rec: Kept = {"key": key, "offset": offset, "scale": scale, "fmt": fmt, "at": at if isinstance(at, int) else 0}
    if "fit" in v:
        fit = v["fit"]
        rec["fit"] = fit if isinstance(fit, (int, float)) else None
    return rec


class SubsyncStore:
    """The kept results of the subtitle sync, by job key.

    Results by job key -> {key (the file's name), offset, scale, fit, fmt, at}; files beside index.json. path
    None: in memory only (tests), files in a temp dir.
    """

    def __init__(self, path: str | None) -> None:
        self.path = path
        self.dir = path or tempfile.mkdtemp(prefix="wp-subsync-store-")
        self.recs: SubsyncIndex = {}

    def load(self) -> SubsyncStore:
        try:
            os.makedirs(self.dir, exist_ok=True)
            with open(os.path.join(self.dir, "index.json"), encoding="utf-8") as f:
                recs: Json = json.load(f)
            kept = {k: _kept(v) for k, v in recs.items()} if isinstance(recs, dict) else {}
            self.recs = {k: v for k, v in kept.items() if v is not None}
        except (OSError, ValueError):
            self.recs = {}
        return self

    def file(self, key: str, fmt: str) -> str:
        return os.path.join(self.dir, "%s.%s" % (key, fmt))

    def get(self, src: str) -> Kept | None:
        """The kept answer, or None when there is none to rely on.

        The kept answer, or None: not asked yet, or a move kept before fits were (2026-12-17), which may be a
        mismatch, so it's worked out again.
        """
        rec = self.recs.get(src)
        if rec and "fit" not in rec and mismatch(rec["offset"], rec["scale"], 0):
            return None
        return rec

    def _drop(self, src: str) -> None:
        old = self.recs.pop(src, None)
        if old:
            try:
                os.remove(self.file(old["key"], old["fmt"]))
            except OSError:
                pass

    def put(self, src: str, offset: float, scale: float, fmt: str, data: bytes, fit: float | None = None) -> Kept:
        key = secrets.token_urlsafe(18)
        with open(self.file(key, fmt), "wb") as f:
            f.write(data)
        self._drop(src)
        self.recs[src] = {"key": key, "offset": offset, "scale": scale, "fit": fit, "fmt": fmt, "at": int(time.time())}
        while len(self.recs) > SUBSYNC_KEEP:
            self._drop(next(iter(self.recs)))
        if self.path:
            write_json(os.path.join(self.dir, "index.json"), self.recs)
        return self.recs[src]


def setup(app: web.Application, run: Runner | None = None, path: str | None = None, ffmpeg: str = "ffmpeg") -> None:
    """create_app's part: run None finds ffmpeg + ffsubsync (none: no sync); path None keeps it in memory."""
    if run is None:
        tools = find_tools(ffmpeg)
        run = real_runner(tools) if tools else None
    sync = None
    if run is not None:
        try:
            sync = Sync(run, SubsyncStore(path).load())
        except OSError as e:  # (an unwritable data dir must not take the chat down)
            log.warning("subtitle sync off: can't use %s (%s)", path, e)
    app[keys.SUBSYNC] = {"sync": sync, "jobs": {}, "lock": asyncio.Lock(), "tasks": set()}
    app[keys.SUBS_GZ] = collections.OrderedDict()  # /subs: gzipped subtitles, by content hash


def _json(d: JobReply, status: int = 200) -> web.Response:
    return web.json_response(d, status=status, headers={"Cache-Control": "no-store"})


def _done(rec: Kept) -> JobReply:
    return {
        "ok": True,
        "state": "done",
        "offset": rec["offset"],
        "scale": rec["scale"],
        "key": rec["key"],
        "fmt": rec["fmt"],
    }


async def _job(app: web.Application, sync: Sync, src: str, job: Job, args: SyncArgs) -> None:
    ss = app[keys.SUBSYNC]
    async with ss["lock"]:
        job["state"], t0 = "running", time.monotonic()
        try:
            got = await sync.run(*args)
            rec = sync.store.put(src, float(got["offset"]), float(got["scale"]), args[5], got["data"], got.get("fit"))
            ss["jobs"].pop(src, None)
            log.info(
                "subsync user=%s item=%s sub=%d a=%d -> %+.2f s x%.4f fit=%s in %.0f s",
                job["user"],
                args[1],
                args[3],
                args[4],
                rec["offset"],
                rec["scale"],
                rec["fit"],
                time.monotonic() - t0,
            )
        except SubsyncError as e:
            job.update(state="failed", why=e.why, at=time.monotonic())
            log.warning(
                "subsync user=%s item=%s sub=%d a=%d failed (%s): %s",
                job["user"],
                args[1],
                args[3],
                args[4],
                e.why,
                (e.detail or "").strip()[-300:],
            )
        except Exception as e:  # (a bug must not leave the job "running" forever)
            job.update(state="failed", why="error", at=time.monotonic())
            log.exception("subsync item=%s: %s", args[1], e)


async def subsync_post(request: web.Request) -> web.Response:
    """{token, item, msid, sub, pos, fmt} -> {ok, state: queued|running|done|failed, offset, scale, key, fmt, error}.

    Asked again while it runs (the room polls): the same job's state, never a second job.
    """
    app = request.app
    ss = app[keys.SUBSYNC]
    sync = ss["sync"]
    if sync is None:
        return _json({"ok": False, "error": "off"}, 403)
    data = await read_json_object(request, SUBSYNC_BODY_MAX)
    if isinstance(data, BadBody):
        return _json({"ok": False, "error": data.error}, data.status)
    item, msid, token = str(data.get("item") or "").lower(), str(data.get("msid") or "").lower(), data.get("token")
    sub, pos, fmt = data.get("sub"), data.get("pos"), data.get("fmt")
    if not (
        _ITEM_ID_RE.match(item)
        and _ITEM_ID_RE.match(msid)
        and isinstance(fmt, str)
        and fmt in FMTS
        and isinstance(sub, int)
        and not isinstance(sub, bool)
        and 0 <= sub < 1000
        and isinstance(pos, int)
        and not isinstance(pos, bool)
        and 0 <= pos < 32
    ):
        return _json({"ok": False, "error": "body"}, 400)
    if not (isinstance(token, str) and _TOKEN_RE.match(token)):
        return _json({"ok": False, "error": "auth"}, 400)
    user, why = await app[keys.HUB].ident.user(token, data.get("user"), "someone")
    if user is None:
        return _json({"ok": False, "error": why}, identity.refusal_status(why))
    src = "%s:%s:%d:%d:%s" % (item, msid, sub, pos, fmt)
    rec = sync.store.get(src)
    if rec:
        return _json(_done(rec))
    job = ss["jobs"].get(src)
    if job and job["state"] == "failed" and time.monotonic() - job["at"] > SUBSYNC_RETRY_S:
        job = None
    if job is None:
        if sum(1 for j in ss["jobs"].values() if j["state"] == "queued") >= SUBSYNC_QUEUE_MAX:
            return _json({"ok": False, "state": "failed", "error": "busy"}, 503)
        job = ss["jobs"][src] = Job(state="queued", user=user)
        task = asyncio.ensure_future(_job(app, sync, src, job, (token, item, msid, sub, pos, fmt)))
        ss["tasks"].add(task)
        task.add_done_callback(ss["tasks"].discard)
    if job["state"] == "failed":
        return _json({"ok": False, "state": "failed", "error": job["why"]})
    return _json({"ok": True, "state": job["state"]})


def _read_file(path: str) -> bytes:
    with open(path, "rb") as f:
        return f.read()


async def subsync_file(request: web.Request) -> web.Response:
    """GET /subsync/file/<key>.<srt|ass>: a synced subtitle (the key is the capability), gzipped.

    A key names one file that never changes (a new answer gets a new key), so its ETag is the key and a
    revalidation is answered without reading the file.
    """
    m = _FILE_RE.match(request.match_info.get("name", ""))
    sync = request.app[keys.SUBSYNC]["sync"]
    if not m or sync is None:
        return web.Response(status=404)
    path = sync.store.file(m.group(1), m.group(2))
    etag = '"file-%s"' % m.group(0)
    if request.headers.get("If-None-Match") == etag:
        if not os.path.exists(path):  # (dropped since: gone, not "still yours")
            return web.Response(status=404)
        return web.Response(status=304, headers=_sub_headers(etag))
    try:
        body = await asyncio.get_running_loop().run_in_executor(None, _read_file, path)
    except OSError:
        return web.Response(status=404)
    return await _sub_response(request, "file:" + m.group(0), body, etag=etag)


# ---- /subs: a subtitle track the party room plays through libass, gzipped ----
# Jellyfin serves Stream.ass whole and uncompressed, with no Cache-Control or ETag, so the room
# fetched all of it again on every load of the item (each start, reload, Retry, track change).
# Show A S2's 17 MB ASS (see SUB_MAX_BYTES) gzips to ~2.1 MB. Each request still goes to Jellyfin
# with the viewer's own token (Jellyfin decides who may read it; it answers from its own extracted
# copy in ~20 ms); only the compression is kept, by content hash, for SUBS_GZ_KEEP files.
SUBS_FMTS = ("ass",)
SUBS_GZ_KEEP = 6
_SUBS_SUB_RE = re.compile(r"^\d{1,3}$")


def _sub_headers(etag: str) -> dict[str, str]:
    return {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, max-age=86400",
        "ETag": etag,
        "Vary": "Accept-Encoding",
    }


def _sha1_etag(body: bytes) -> str:
    return '"%s"' % hashlib.sha1(body).hexdigest()


async def _sub_response(request: web.Request, src: str, body: bytes, etag: str | None = None) -> web.Response:
    """The response that carries a subtitle.

    The subtitle body: 304 for its ETag, gzipped when the browser takes it (the gzip kept). etag None: the
    body's SHA-1 (worked out off the event loop: a subtitle can be 32 MB).
    """
    loop = asyncio.get_running_loop()
    if etag is None:
        etag = await loop.run_in_executor(None, _sha1_etag, body)
    headers = _sub_headers(etag)
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers=headers)
    if "gzip" not in request.headers.get("Accept-Encoding", ""):
        return web.Response(body=body, headers=headers)
    cache, key = request.app[keys.SUBS_GZ], (src, etag)
    gz = cache.get(key)
    if gz is None:
        gz = await loop.run_in_executor(None, gzip.compress, body, 6)
        cache[key] = gz
        while len(cache) > SUBS_GZ_KEEP:
            cache.popitem(last=False)
    else:
        cache.move_to_end(key)
    headers["Content-Encoding"] = "gzip"
    return web.Response(body=gz, headers=headers)


async def subs_file(request: web.Request) -> web.Response:
    """One subtitle track from Jellyfin, gzipped, for a signed-in viewer.

    GET /subs/<item>/<msid>/<sub>.<fmt>, the viewer's Jellyfin token in X-WP-Token: that track from Jellyfin,
    gzipped. The token must be a signed-in viewer's (Hub.ident, as /subsync): Jellyfin itself serves subtitle
    streams to any token (checked 2026-11-11). Jellyfin's 401/403/404 come back as they are.
    """
    mi = request.match_info
    item, msid, sub, fmt = mi.get("item", "").lower(), mi.get("msid", "").lower(), mi.get("sub", ""), mi.get("fmt", "")
    if not (_ITEM_ID_RE.match(item) and _ITEM_ID_RE.match(msid) and _SUBS_SUB_RE.match(sub) and fmt in SUBS_FMTS):
        return web.Response(status=404)
    token = request.headers.get("X-WP-Token", "")
    if not _TOKEN_RE.match(token):
        return web.Response(status=401)
    user, why = await request.app[keys.HUB].ident.user(token, None, "someone")
    if why:
        return web.Response(status=identity.refusal_status(why))
    url = "%s/Videos/%s/%s/Subtitles/%d/0/Stream.%s" % (identity.JELLYFIN_URL, item, msid, int(sub), fmt)
    try:
        async with ClientSession(timeout=ClientTimeout(total=60)) as s:
            async with s.get(url, headers={"Authorization": identity.jellyfin_auth(token)}) as r:
                if r.status != 200:
                    return web.Response(status=r.status if r.status in (401, 403, 404) else 502)
                buf = bytearray()  # (+= on bytes copies all of it each chunk: quadratic)
                async for chunk in r.content.iter_chunked(65536):
                    buf += chunk
                    if len(buf) > SUB_MAX_BYTES:
                        return web.Response(status=413)
    except (ClientError, OSError, asyncio.TimeoutError):
        return web.Response(status=502)
    return await _sub_response(request, "%s:%s:%s:%s" % (item, msid, sub, fmt), bytes(buf))


async def subsync_shutdown(app: web.Application) -> None:
    for t in list(app[keys.SUBSYNC]["tasks"]):
        t.cancel()
