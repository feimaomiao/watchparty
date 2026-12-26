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
from watchparty.identity import _TOKEN_RE, Refused
from watchparty.jsonfile import write_json
from watchparty.wire import _ITEM_ID_RE, BadBody, read_json_object

if TYPE_CHECKING:
    from watchparty.jsonfile import Json

log = logging.getLogger("watchparty")


SUBSYNC_BODY_MAX = 2048
SUB_MAX_BYTES = 32 * 1024 * 1024
SRT_MIN_CUE_S = 0.2
SUBSYNC_KEEP = 400
SUBSYNC_QUEUE_MAX = 6
SUBSYNC_RETRY_S = 600
DECODE_TIMEOUT_S = 600
WAV_BYTES_S = 32000
SYNC_TIMEOUT_S = 300
MAX_OFFSET_S = 60  # ffsubsync's default and Bazarr's guard; two-part files can need more
FIT_MIN_PER_FRAME = 0.16
MISMATCH_MIN_OFFSET_S = 3
MISMATCH_MIN_SCALE_CHANGE = 0.0005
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
    offset: float
    scale: float
    fit: float | None
    data: bytes


class Kept(TypedDict):
    key: str
    offset: float
    scale: float
    fit: NotRequired[float | None]
    fmt: str
    at: int


type SubsyncIndex = dict[str, Kept]


class JobReply(TypedDict):
    ok: bool
    state: NotRequired[Literal["queued", "running", "done", "failed"]]
    error: NotRequired[str | None]
    offset: NotRequired[float]
    scale: NotRequired[float]
    key: NotRequired[str]
    fmt: NotRequired[str]


class Job(TypedDict):
    state: Literal["queued", "running", "failed"]
    user: str
    why: NotRequired[str]
    at: NotRequired[float]


class SyncArgs(NamedTuple):
    token: str
    item: str
    msid: str
    sub: int
    pos: int
    fmt: str


type Runner = Callable[[str, str, str, int, int, str], Awaitable[Synced]]


class Sync(NamedTuple):
    run: Runner
    store: SubsyncStore


class SyncState(TypedDict):
    sync: Sync | None
    jobs: dict[str, Job]
    lock: asyncio.Lock
    tasks: set[asyncio.Task[None]]


class SubsyncError(Exception):
    def __init__(self, why: str, detail: str = "") -> None:
        super().__init__(why)
        self.why, self.detail = why, detail


_SRT_TIME_RE = re.compile(r"(\d+):(\d\d):(\d\d)[,.](\d{1,3})\s*-->\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})")


def trim_srt(body: bytes) -> bytes:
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
    o, s = _OFFSET_RE.findall(text or ""), _SCALE_RE.findall(text or "")
    if not o or not s:
        return None
    return round(float(o[-1]), 3), round(float(s[-1]), 4)


def parse_fit(text: str, seconds: float) -> float | None:
    """The score ffsubsync gave its answer, per 10 ms frame of the sound, or None when its log has none.

    The raw score adds up frame by frame, so it grows with the length.
    """
    s = _SCORE_RE.findall(text or "")
    return round(float(s[-1]) / (seconds * 100), 3) if s and seconds > 0 else None


def mismatch(offset: float, scale: float, fit: float | None) -> bool:
    return (
        fit is not None
        and fit < FIT_MIN_PER_FRAME
        and abs(offset) >= MISMATCH_MIN_OFFSET_S
        and abs(scale - 1) >= MISMATCH_MIN_SCALE_CHANGE
    )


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
        if isinstance(e, asyncio.CancelledError):
            raise
        raise SubsyncError("timeout", why) from e
    text = out.decode("utf-8", "replace")
    if proc.returncode != 0:
        raise SubsyncError(why, text[-_ERR_TAIL:])
    return text


def real_runner(tools: Tools) -> Runner:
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
        # Always the SRT: ffsubsync gave nonsense (+60 s x0.96) for the same subtitle as ASS.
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
            shutil.rmtree(tmp, ignore_errors=True)

    return run


def _kept(v: Json) -> Kept | None:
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
    if run is None:
        tools = find_tools(ffmpeg)
        run = real_runner(tools) if tools else None
    sync = None
    if run is not None:
        try:
            sync = Sync(run, SubsyncStore(path).load())
        except OSError as e:
            log.warning("subtitle sync off: can't use %s (%s)", path, e)
    app[keys.SUBSYNC] = {"sync": sync, "jobs": {}, "lock": asyncio.Lock(), "tasks": set()}
    app[keys.SUBS_GZ] = collections.OrderedDict()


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
            rec = sync.store.put(src, float(got["offset"]), float(got["scale"]), args.fmt, got["data"], got.get("fit"))
            ss["jobs"].pop(src, None)
            log.info(
                "subsync user=%s item=%s sub=%d a=%d -> %+.2f s x%.4f fit=%s in %.0f s",
                job["user"],
                args.item,
                args.sub,
                args.pos,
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
                args.item,
                args.sub,
                args.pos,
                e.why,
                (e.detail or "").strip()[-300:],
            )
        except Exception as e:
            job.update(state="failed", why="error", at=time.monotonic())
            log.exception("subsync item=%s: %s", args.item, e)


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
    user = await app[keys.HUB].ident.user(token, data.get("user"), "someone")
    if isinstance(user, Refused):
        return _json({"ok": False, "error": user.why}, user.status)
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
        task = asyncio.ensure_future(_job(app, sync, src, job, SyncArgs(token, item, msid, sub, pos, fmt)))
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
        if not os.path.exists(path):
            return web.Response(status=404)
        return web.Response(status=304, headers=_sub_headers(etag))
    try:
        body = await asyncio.get_running_loop().run_in_executor(None, _read_file, path)
    except OSError:
        return web.Response(status=404)
    return await _sub_response(request, "file:" + m.group(0), body, etag=etag)


# Jellyfin serves Stream.ass whole and uncompressed, with no Cache-Control or ETag. Each request still goes to
# Jellyfin with the viewer's token, which decides who may read it; only the gzip is kept.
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
    """GET /subs/<item>/<msid>/<sub>.<fmt>: one subtitle track from Jellyfin, gzipped.

    The X-WP-Token header must be a signed-in viewer's: Jellyfin serves subtitle streams to any token. Its 401/403/404
    come back as they are.
    """
    mi = request.match_info
    item, msid, sub, fmt = mi.get("item", "").lower(), mi.get("msid", "").lower(), mi.get("sub", ""), mi.get("fmt", "")
    if not (_ITEM_ID_RE.match(item) and _ITEM_ID_RE.match(msid) and _SUBS_SUB_RE.match(sub) and fmt in SUBS_FMTS):
        return web.Response(status=404)
    token = request.headers.get("X-WP-Token", "")
    if not _TOKEN_RE.match(token):
        return web.Response(status=401)
    user = await request.app[keys.HUB].ident.user(token, None, "someone")
    if isinstance(user, Refused):
        return web.Response(status=user.status)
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
