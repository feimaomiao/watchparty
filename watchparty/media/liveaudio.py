"""Party copies' live audio: another sound track of the original, from ffmpeg, beside a copy."""

import asyncio
import logging
import os
import secrets
import time
from aiohttp import web

from watchparty.media.copies import COPY_SLOT_BODY_MAX, _SLOT_CORS, _TICKET_RE, _slot_json
from watchparty import identity
from watchparty.identity import _TOKEN_RE
from watchparty.wire import _CTRL_CHARS, _ITEM_ID_RE, read_json_object

log = logging.getLogger("watchparty")


# ---- /copies/audio: another audio track of the original, live, beside a party copy ----
# A copy holds one audio track (Jellyfin's converter maps one), and Chrome can't switch tracks
# inside a file anyway: picking another language makes jellyfin-web ask for a new stream. On a copy
# the overlay then keeps the copy's picture and plays the picked track from here, kept in step with
# it (web/local-copy.js; spike numbers in scripts/spikes/live-audio). ffmpeg reads the original
# through Jellyfin (/Items/{id}/Download with the viewer's own token, so their download permission
# applies) and sends one track as ADTS AAC stereo. In an mkv the audio is interleaved with the
# picture, so ffmpeg reads the WHOLE file from the seek point on: -readrate holds that near real
# time (after a short burst to start) instead of racing through the disks. The <audio> URL carries
# a ticket, not the token (URLs end up in access logs); one ffmpeg per ticket: a new request (a
# seek) ends the one before.
FFMPEG = os.environ.get("WATCHPARTY_FFMPEG", "ffmpeg")
AUDIO_TICKET_TTL_S = 6 * 3600
AUDIO_TICKETS_MAX = 256
AUDIO_TICKETS_PER_USER = 8  # past it, the user's own oldest goes (one account can't fill the server's)
AUDIO_MAX = 6  # live tracks at once, server-wide
AUDIO_READRATE = "1.25"  # x real time: headroom for SyncPlay's speed-ups
AUDIO_BURST_S = "10"
AUDIO_FIRST_S = 20  # no sound this long after the start: ffmpeg is stuck, end it
AUDIO_POLL_S = 5  # how often a silent stream checks the listener is still there
AUDIO_ERR_TAIL = 600  # bytes of ffmpeg's stderr kept for the log


def find_ffmpeg(name=FFMPEG):
    """-> the ffmpeg command prefix (a list) when ffmpeg is installed, else None (no live audio)."""
    import shutil

    path = shutil.which(name)
    return [path] if path else None


def audio_cmd(prefix, token, item, pos, start, burst=True):
    cmd = list(prefix) + [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-headers",
        "X-Emby-Token: %s\r\n" % token,
        "-readrate",
        AUDIO_READRATE,
    ]
    if burst:
        cmd += ["-readrate_initial_burst", AUDIO_BURST_S]
    return cmd + [
        "-ss",
        "%.3f" % start,
        "-i",
        "%s/Items/%s/Download" % (identity.JELLYFIN_URL, item),
        "-map",
        "0:a:%d" % pos,
        "-vn",
        "-ac",
        "2",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-f",
        "adts",
        "pipe:1",
    ]


def _audio_prune(app, now):
    tickets = app["audio_tickets"]
    for k in [k for k, t in tickets.items() if t["exp"] <= now and t["proc"] is None]:
        del tickets[k]


async def copies_audio_ticket(request):
    """Book a ticket for one item's live tracks: {token, item} (text/plain JSON, like /copies/slot)."""
    app = request.app
    if not app["config"].get("partyCopies", True) or not app["audio_cmd"]:
        return _slot_json({"ok": False, "error": "off"}, 403)
    data, bad = await read_json_object(request, COPY_SLOT_BODY_MAX)
    if bad:
        return _slot_json({"ok": False, "error": bad[0]}, bad[1])
    item = str(data.get("item") or "").lower()
    token = data.get("token")
    if not _ITEM_ID_RE.match(item) or not (isinstance(token, str) and _TOKEN_RE.match(token)):
        return _slot_json({"ok": False, "error": "item" if not _ITEM_ID_RE.match(item) else "auth"}, 400)
    user, why = await app["hub"].ident.user(token, data.get("user"), "someone")
    if why:
        return _slot_json({"ok": False, "error": why}, identity.refusal_status(why))
    now = time.monotonic()
    _audio_prune(app, now)
    mine = [k for k, x in app["audio_tickets"].items() if x["user"] == user]  # (oldest first: dict order)
    if len(mine) >= AUDIO_TICKETS_PER_USER:
        idle = [
            k
            for k in mine
            if app["audio_tickets"][k]["proc"] is None or app["audio_tickets"][k]["proc"].returncode is not None
        ]
        old = app["audio_tickets"].pop((idle or mine)[0])
        _audio_kill(old["proc"])
    if len(app["audio_tickets"]) >= AUDIO_TICKETS_MAX:
        return _slot_json({"ok": False, "error": "busy"}, 503)
    ticket = secrets.token_urlsafe(18)
    app["audio_tickets"][ticket] = {
        "user": user,
        "token": token,
        "item": item,
        "exp": now + AUDIO_TICKET_TTL_S,
        "proc": None,
    }
    return _slot_json({"ok": True, "ticket": ticket, "ttl": AUDIO_TICKET_TTL_S})


def _audio_kill(proc):
    if proc is not None and proc.returncode is None:
        try:
            proc.kill()
        except ProcessLookupError:
            pass


async def copies_audio(request):
    """GET ?t=<ticket>&a=<position among the file's audio streams>&start=<seconds> -> ADTS AAC."""
    app, q = request.app, request.query
    t = app["audio_tickets"].get(q.get("t", "")) if _TICKET_RE.match(q.get("t", "")) else None
    if t is None or t["exp"] <= time.monotonic():
        return web.Response(status=403, headers=_SLOT_CORS)
    try:
        pos, start = int(q.get("a", "")), float(q.get("start", "0"))
    except ValueError:
        return web.Response(status=400, headers=_SLOT_CORS)
    if not (0 <= pos < 32 and 0 <= start < 1e6):
        return web.Response(status=400, headers=_SLOT_CORS)
    _audio_kill(t["proc"])  # a seek: the stream before is done
    t["proc"] = None
    running = sum(1 for x in app["audio_tickets"].values() if x["proc"] is not None and x["proc"].returncode is None)
    if running >= AUDIO_MAX:
        return web.Response(status=503, headers=_SLOT_CORS)
    cmd = audio_cmd(app["audio_cmd"], t["token"], t["item"], pos, start, burst=app["audio_burst"])
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
    except OSError as e:  # gone since startup, or out of processes/files
        log.warning("live audio: can't start ffmpeg: %s", e)
        return web.Response(status=503, headers=_SLOT_CORS)
    t["proc"] = proc
    errs = asyncio.ensure_future(_audio_err_tail(proc.stderr))
    log.info("live audio user=%s item=%s a=%d start=%.1f", t["user"], t["item"], pos, start)
    resp = web.StreamResponse(headers=dict(_SLOT_CORS, **{"Content-Type": "audio/aac", "Cache-Control": "no-store"}))
    sent, why, t0 = 0, None, time.monotonic()
    try:
        await resp.prepare(request)
        while True:
            # a listener that left is only noticed on a write, and a silent ffmpeg never writes:
            # 2026-10-26 one sat 27 min with 0 bytes, holding a track and a read of the original
            try:
                chunk = await asyncio.wait_for(proc.stdout.read(16384), AUDIO_POLL_S)
            except asyncio.TimeoutError:
                if request.transport is None or request.transport.is_closing():
                    why = why or "the listener left"
                    break
                if not sent and time.monotonic() - t0 > AUDIO_FIRST_S:
                    why = "no sound after %d s" % AUDIO_FIRST_S
                    break
                continue
            if not chunk:
                break
            await resp.write(chunk)
            sent += len(chunk)
    except (ConnectionResetError, ConnectionError):
        pass
    finally:
        replaced = t["proc"] is not proc  # a seek: the next request ended this one
        _audio_kill(proc)
        if not replaced:
            t["proc"] = None
    if not sent and not replaced:
        try:
            rc = await asyncio.wait_for(proc.wait(), 2)
            tail = await asyncio.wait_for(errs, 2)
        except asyncio.TimeoutError:
            rc, tail = proc.returncode, ""
        log.warning(
            "live audio user=%s item=%s a=%d start=%.1f: no sound (%s)%s",
            t["user"],
            t["item"],
            pos,
            start,
            why or "ffmpeg exited %s" % rc,
            ": " + tail if tail else "",
        )
    errs.cancel()
    return resp


async def _audio_err_tail(stream):
    """-> the end of what ffmpeg said on stderr (-loglevel error: little), as one log-safe line."""
    buf = bytearray()
    while True:
        chunk = await stream.read(4096)
        if not chunk:
            break
        buf += chunk
        del buf[:-AUDIO_ERR_TAIL]
    return " | ".join(
        _CTRL_CHARS.sub("", ln).strip() for ln in buf.decode("utf-8", "replace").splitlines() if ln.strip()
    )


async def _audio_ctx(app):
    """Whether this ffmpeg takes -readrate_initial_burst (FFmpeg 6.1+), then: no ffmpeg outlives the app."""
    if app["audio_cmd"] and app["audio_burst"] is None:
        try:
            p = await asyncio.create_subprocess_exec(
                *app["audio_cmd"],
                "-hide_banner",
                "-h",
                "full",
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            out, _ = await asyncio.wait_for(p.communicate(), 10)
            app["audio_burst"] = b"readrate_initial_burst" in out
        except (OSError, asyncio.TimeoutError):
            app["audio_cmd"] = None  # can't run it: no live audio
    yield
    await _audio_shutdown(app)


async def _audio_shutdown(app):
    # on_shutdown too: aiohttp waits (up to 60 s) for open requests before the cleanup contexts run,
    # and a live track never ends by itself -- a restart would hang until Docker kills it
    for t in app["audio_tickets"].values():
        _audio_kill(t["proc"])
