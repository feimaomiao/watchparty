"""The /admin page (server-rendered HTML) and its JSON. Who gets in: a Jellyfin administrator, with
their Jellyfin name and password (asked of Jellyfin, so it follows Jellyfin's own permissions), and
anyone with WATCHPARTY_ADMIN_PASSWORD when that is set."""

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import time
from collections import deque
from aiohttp import web
from watchparty import config as cfgmod
from watchparty import wire

from watchparty.call import calls as callsmod
from watchparty.chat.emotepoll import refresh_emotes
from watchparty.room.rooms import PAGE_HEADERS

log = logging.getLogger("watchparty")

# A Jellyfin sign-in that was verified is not asked of Jellyfin again while the page keeps using it
# (the browser sends it with every request: Basic auth), so Jellyfin's activity log gets one line a
# visit, not one a request. Unused for ADMIN_LOGIN_IDLE_S, or ADMIN_LOGIN_MAX_S old, it is asked
# again: a changed password or a lost administrator role shows by then.
ADMIN_LOGIN_IDLE_S = 900
ADMIN_LOGIN_MAX_S = 12 * 3600
ADMIN_LOGINS_MAX = 64

# Wrong sign-ins, per address (wire.client_ip: behind a public tunnel a stranger's guesses must not
# lock the owner out): the first ADMIN_FREE_TRIES are free, then each one locks that address for
# twice as long (1 s, 2 s, 4 s ... ADMIN_LOCK_MAX_S). A lock turns away the right password too until
# it ends (it can't be told apart: that's the point); a right one afterwards starts the count again,
# and so do ADMIN_FAIL_FORGET_S without a wrong one.
# The backstop, for guesses spread over many addresses: past ADMIN_ALL_FAILS wrong passwords in
# ADMIN_ALL_WINDOW_S from everyone together, the check locks for ADMIN_ALL_LOCK_S for every address
# that hasn't signed in since the server started. One address alone can't reach it (its own lock
# holds it to ~15 tries in the window), and the owner's own address is never held by it.
ADMIN_FREE_TRIES = 5
ADMIN_LOCK_MAX_S = 300
ADMIN_FAIL_FORGET_S = 900
ADMIN_ALL_FAILS = 50
ADMIN_ALL_WINDOW_S = 600
ADMIN_ALL_LOCK_S = 600
ADMIN_ADDRS_MAX = 4096  # addresses remembered (a bound against a flood of them)


def _now():
    return time.monotonic()  # (tests move it; asyncio's own clock is time.monotonic too)


def new_admin_fails():
    """app["admin_fails"]: {by: {address: {n, last, until}}, all: [when of each recent wrong one],
    until: the backstop's lock, good: addresses that signed in}."""
    return {"by": {}, "all": deque(), "until": 0.0, "good": set()}


def new_admin_logins():
    """app["admin_logins"]: {key: this run's secret for the hashes, ok: {keyed hash of a name and
    password: [verified at, last used]}, pending: {hash: the check in flight}}. Never the credentials."""
    return {"key": os.urandom(32), "ok": {}, "pending": {}}


async def _jellyfin_login(app, name, word):
    """A Jellyfin name + password at /admin: (verdict, fresh). verdict True / False / None (Jellyfin
    can't be asked); fresh = Jellyfin was asked just now (a verified sign-in still in use isn't)."""
    logins, now = app["admin_logins"], _now()
    key = hmac.new(logins["key"], (name + "\0" + word).encode("utf-8"), hashlib.sha256).hexdigest()
    hit = logins["ok"].get(key)
    if hit is not None:
        if now - hit[1] <= ADMIN_LOGIN_IDLE_S and now - hit[0] <= ADMIN_LOGIN_MAX_S:
            hit[1] = now
            return True, False
        del logins["ok"][key]
    task = logins["pending"].get(key)
    if task is None:  # (a page load is several requests at once: one question to Jellyfin)
        task = logins["pending"][key] = asyncio.ensure_future(app["admin_login"](name, word))
        task.add_done_callback(lambda _t: logins["pending"].pop(key, None))
    try:
        verdict = await asyncio.shield(task)
    except Exception:
        return None, True
    fresh = key not in logins["ok"]
    if verdict is True and fresh:
        if len(logins["ok"]) >= ADMIN_LOGINS_MAX:
            logins["ok"].clear()
        logins["ok"][key] = [now, now]
    return (verdict if verdict is None else bool(verdict)), fresh


async def _admin_state(request):
    app = request.app
    pw, login = app["admin_pw"], app["admin_login"]
    if not pw and login is None:
        return "disabled"
    hdr = request.headers.get("Authorization", "")
    if hdr.startswith("Basic "):
        state, now, ip = app["admin_fails"], _now(), wire.client_ip(request)
        fails = state["by"].get(ip)
        if fails is not None and now < fails["until"]:
            return "locked"
        if now < state["until"] and ip not in state["good"]:
            return "locked"
        try:
            supplied = base64.b64decode(hdr[6:]).decode("utf-8", "replace")
        except Exception:
            supplied = ""
        name, word = supplied.split(":", 1) if ":" in supplied else ("", supplied)
        # bytes: compare_digest raises TypeError on a str with non-ASCII characters
        ok = bool(pw) and hmac.compare_digest(word.encode("utf-8"), pw.encode("utf-8"))
        if not ok and login is not None and name and word:
            ok, fresh = await _jellyfin_login(app, name, word)
            if ok is None:
                return "unavailable"  # not a wrong sign-in: nothing is counted
            if ok and fresh:
                log.info("admin: Jellyfin administrator %s signed in from %s", wire._clean_field(name, 64), ip)
            fails = state["by"].get(ip)  # (other requests ran meanwhile)
        if ok:
            state["by"].pop(ip, None)
            if len(state["good"]) < ADMIN_ADDRS_MAX:
                state["good"].add(ip)
            return "ok"
        if fails is None or now - fails["last"] > ADMIN_FAIL_FORGET_S:
            fails = {"n": 0, "last": now, "until": 0.0}
        if ip not in state["by"] and len(state["by"]) >= ADMIN_ADDRS_MAX:
            _forget_addrs(state["by"], now)
        state["by"][ip] = fails
        fails["n"] += 1
        fails["last"] = now
        if fails["n"] > ADMIN_FREE_TRIES:
            lock = min(ADMIN_LOCK_MAX_S, 2 ** min(fails["n"] - ADMIN_FREE_TRIES - 1, 9))
            fails["until"] = now + lock
            log.warning("admin: %d wrong sign-ins in a row from %s; locked for %d s", fails["n"], ip, lock)
        recent = state["all"]
        recent.append(now)
        while recent and now - recent[0] > ADMIN_ALL_WINDOW_S:
            recent.popleft()
        if len(recent) > ADMIN_ALL_FAILS and now >= state["until"]:
            state["until"] = now + ADMIN_ALL_LOCK_S
            recent.clear()
            log.warning(
                "admin: more than %d wrong passwords in %d s from %d addresses; locked for %d s "
                "(except addresses that signed in)",
                ADMIN_ALL_FAILS,
                ADMIN_ALL_WINDOW_S,
                len(state["by"]),
                ADMIN_ALL_LOCK_S,
            )
    return "unauth"


def _forget_addrs(by, now):
    """Make room: drop addresses that are neither locked nor recent, else the oldest half."""
    stale = [a for a, f in by.items() if f["until"] <= now and now - f["last"] > ADMIN_FAIL_FORGET_S]
    for a in stale:
        del by[a]
    if len(by) >= ADMIN_ADDRS_MAX:
        for a in sorted(by, key=lambda a: by[a]["last"])[: len(by) // 2]:
            del by[a]


def _lock_left(request):
    state, now = request.app["admin_fails"], _now()
    f = state["by"].get(wire.client_ip(request))
    return max(f["until"] if f is not None else 0.0, state["until"]) - now


def _who(app):
    """Who may sign in, for the browser's prompt and the refusals."""
    if app["admin_login"] is None:
        return "the admin password"
    return "a Jellyfin administrator's name and password" + (", or the admin password" if app["admin_pw"] else "")


async def _admin_guard(request):
    """Return an error Response if not authorized, else None."""
    state = await _admin_state(request)
    if state == "disabled":
        return web.Response(
            status=503,
            text="Admin disabled: with WATCHPARTY_JELLYFIN_AUTH off, set WATCHPARTY_ADMIN_PASSWORD to enable it.",
        )
    if state == "locked":
        wait = max(1, int(_lock_left(request) + 0.999))
        return web.Response(
            status=429, headers={"Retry-After": str(wait)}, text="Too many wrong sign-ins: try again in %d s." % wait
        )
    if state == "unavailable":
        return web.Response(
            status=503,
            headers={"Retry-After": "5"},
            text="Jellyfin can't be reached to check this sign-in. Try again in a moment.",
        )
    if state != "ok":
        who = _who(request.app)
        return web.Response(
            status=401,
            headers={"WWW-Authenticate": 'Basic realm="watchparty: %s"' % who},
            text="Sign in with %s." % who,
        )
    return None


async def admin_get(request):
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    return web.Response(
        text=render_admin(
            request.app["config"],
            request.app["emotes"],
            ice_status=callsmod.ice_status(request.app["config"], request.app["turn"]),
        ),
        content_type="text/html",
        headers=PAGE_HEADERS,
    )


async def admin_post(request):
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    # CSRF posture: aiohttp's request.json() ignores Content-Type, so without this check a
    # cross-site HTML form (which can only send text/plain, application/x-www-form-urlencoded,
    # or multipart/form-data without triggering a CORS preflight) could reach this handler.
    # Requiring application/json forces a preflight, and /admin returns no CORS headers, so
    # the browser blocks the cross-site request before it ever lands here.
    if request.content_type != "application/json":
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "invalid JSON"}, status=400)
    # A form that predates a field (an admin tab left open across a deploy) omits its key; keep the
    # current value rather than let the defaults merge reset it.
    if isinstance(data, dict) and "callStun" not in data:  # the calls' STUN servers
        data["callStun"] = request.app["config"].get("callStun", cfgmod.DEFAULTS["callStun"])
    if isinstance(data, dict) and "relayProbe" not in data:  # and the relay probe
        data["relayProbe"] = request.app["config"].get("relayProbe", False)
    if isinstance(data, dict) and "partyCopies" not in data:  # and for party copies
        data["partyCopies"] = request.app["config"].get("partyCopies", True)
    if isinstance(data, dict) and "roomGraceMin" not in data:  # and for party rooms
        data["roomGraceMin"] = request.app["config"].get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])
    if isinstance(data, dict) and "jellyfinPublicUrl" not in data:
        data["jellyfinPublicUrl"] = request.app["config"].get("jellyfinPublicUrl", "")
    cfg, err = cfgmod.validate_config(data)
    if err:
        return web.json_response({"error": err}, status=400)
    cfg["emoteRev"] = request.app["config"].get("emoteRev", 0)  # form doesn't submit it; keep current
    before = json.dumps(request.app["config"].get("sevenTv"), sort_keys=True)
    try:
        cfgmod.save_config(request.app["config_path"], cfg)
    except OSError as e:
        # Same posture as refresh_emotes' save, but nothing is applied: a live config the
        # file doesn't hold would silently revert at the next restart.
        log.warning("admin save: cannot write config (%s); nothing applied", e)
        return web.json_response({"error": f"could not save config: {e.strerror or e}"}, status=500)
    # A successful save means the on-disk file is valid again by construction -- clear the
    # rejected-at-startup flag so refresh_emotes resumes persisting emoteRev. Do this before
    # the possible refresh_emotes() call below, or that refresh would still see the stale
    # flag and skip its own (now-safe) save.
    state = request.app["config_state"]
    state["on_disk_ok"] = True
    state["warned_unpersisted"] = False
    request.app["config"].clear()
    request.app["config"].update(cfg)  # live apply (Hub holds the same dict)
    # Editing set IDs should take effect now, not at the next poll.
    if json.dumps(cfg["sevenTv"], sort_keys=True) != before:
        await refresh_emotes(request.app)
    return web.json_response({"ok": True})


async def admin_calls_json(request):
    """The admin page's Calls section (fetched by the page every few seconds)."""
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    hub = request.app["hub"]
    return web.json_response(hub.calllog.view(hub.calls.rosters()), headers={"Cache-Control": "no-store"})


async def admin_refresh_emotes(request):
    """Poll 7TV now. Live viewers get the new map over the WebSocket if it changed --
    this is the manual escape hatch for "I just added an emote and don't want to wait
    for the poll"."""
    guard = await _admin_guard(request)
    if guard is not None:
        return guard
    if request.content_type != "application/json":  # the same CSRF barrier as admin_post
        return web.json_response({"error": "Content-Type must be application/json"}, status=415)
    changed = await refresh_emotes(request.app)
    cache = request.app["emotes"]
    return web.json_response(
        {"ok": True, "emoteRev": cache.rev, "changed": changed, "count": len(cache.merged), "error": cache.last_error}
    )


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _ago(seconds):
    s = int(max(0, seconds))
    if s < 90:
        return "%ds" % s
    if s < 5400:
        return "%dm" % (s // 60)
    return "%dh" % (s // 3600)


def _emote_status(cache):
    """One-line health summary for the admin page. This is also how we confirm after a
    deploy that the server can actually reach 7tv.io."""
    parts = ["%d emotes loaded (rev %d)" % (len(cache.merged), cache.rev)]
    if cache.rooms:
        parts.append(
            "%d room%s with %s own sets"
            % (len(cache.rooms), "" if len(cache.rooms) == 1 else "s", "its" if len(cache.rooms) == 1 else "their")
        )
    parts.append("last refreshed %s ago" % _ago(time.time() - cache.last_ok) if cache.last_ok else "never refreshed")
    if cache.last_error:
        parts.append("last error: " + cache.last_error)
    return " · ".join(parts)


# The page is laid out and dressed as Jellyfin's own dashboard (measured on 10.11's: its dark theme's
# colors, the drawer with its group titles, a page per group of settings, a label over each field and
# its description under it, one wide Save), so an administrator coming from Jellyfin's dashboard reads
# it the same way. The CSS and the scripts are format() VALUES (not part of the template), so their
# braces need no doubling.
_ADMIN_CSS = r"""
@font-face{font-family:"Material Icons";font-style:normal;font-weight:400;font-display:block;
 src:url("material-icons.woff2") format("woff2")}
.mi{font-family:"Material Icons";font-weight:400;font-style:normal;font-size:24px;line-height:1;letter-spacing:normal;
 text-transform:none;display:inline-block;white-space:nowrap;direction:ltr;-webkit-font-smoothing:antialiased;
 font-feature-settings:"liga";vertical-align:middle;flex:none;width:1em;overflow:hidden}
:root{--bg:#101010;--paper:#202020;--field:#292929;--accent:#00a4dc;--accent-rgb:0,164,220;
 --text:rgba(255,255,255,.87);--body:rgba(255,255,255,.8);--dim:rgba(255,255,255,.7);--line:rgba(255,255,255,.12);
 --bad:#f2b8b5;--warn:#ffc107;--ok:#81c784;--drawer:240px}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--body);font:14.88px/1.35 "Noto Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
body{margin:0;min-height:100vh}
a{color:var(--accent)}
code{font:.92em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
[hidden]{display:none!important}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
/* the drawer: Jellyfin's, a title over each group */
.drawer{position:fixed;inset:0 auto 0 0;width:var(--drawer);background:var(--paper);overflow-y:auto;z-index:30;
 display:flex;flex-direction:column;padding-bottom:16px}
.brand{display:flex;align-items:center;gap:14px;padding:14px 16px;color:#fff;text-decoration:none;min-height:76px}
.brand .mi{font-size:26px;width:40px;height:40px;line-height:40px;text-align:center;border-radius:8px;
 background:rgba(var(--accent-rgb),.2);color:var(--accent)}
.brand b{display:block;font-size:18.6px;font-weight:500;line-height:1.25;overflow-wrap:anywhere}
.brand small{display:block;font-size:13px;color:var(--dim)}
.sub{font-size:13px;font-weight:500;color:var(--dim);line-height:48px;padding:0 16px}
.nav{display:flex;align-items:center;gap:12px;padding:11px 16px;color:#fff;text-decoration:none;min-height:46px}
.nav:hover{background:rgba(255,255,255,.08)}
.nav[aria-current="page"]{background:rgba(var(--accent-rgb),.2)}
.nav .mi:first-child{margin-right:0}
.nav .ext{font-size:16px;margin-left:auto;color:var(--dim)}
.nav .dot{width:8px;height:8px;border-radius:50%;background:var(--warn);margin-left:auto;display:none}
.nav.changed .dot{display:block}
.drawer .grow{flex:1}
/* the bar over the page: back to the home page (as Jellyfin's back arrow leaves its dashboard) */
.bar{position:sticky;top:0;z-index:20;height:48px;display:flex;align-items:center;gap:4px;padding:0 12px;
 margin-left:var(--drawer);background:var(--bg)}
.bar .sp{flex:1}
.ib{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:50%;border:0;
 background:none;color:#fff;cursor:pointer;text-decoration:none}
.ib:hover{background:rgba(255,255,255,.08)}
#menu{display:none}
#unsaved{font-size:13px;color:var(--warn);padding:0 8px}
main{margin-left:var(--drawer);padding:0 24px 64px 15px}
.page{max-width:54em}
.page.wide{max-width:none}
h1{font-size:26.8px;font-weight:400;line-height:1.2;margin:0 0 20px;color:var(--body)}
h2{font-size:22.3px;font-weight:400;line-height:1.2;margin:1.6em 0 .8em;color:var(--body)}
h3{font-size:16px;font-weight:500;margin:1.4em 0 .5em;color:var(--text)}
.lede{color:var(--dim);margin:-10px 0 22px;max-width:54em}
/* a field: its label over it, what it does under it (Jellyfin's inputContainer / fieldDescription) */
.field{margin-bottom:1.8em}
.field>label{display:block;color:var(--dim);margin-bottom:.25em}
input[type=text],input[type=url],input[type=number],textarea{display:block;width:100%;font:inherit;font-size:110%;
 color:var(--body);background:var(--field);border:2px solid var(--field);border-radius:.2em;padding:.4em .25em;outline:0}
textarea{resize:vertical;line-height:1.4;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:100%}
input:focus,textarea:focus{border-color:var(--accent)}
[aria-invalid="true"]{border-color:var(--bad)!important}
.desc{color:var(--dim);margin-top:.25em}
.desc+.desc{margin-top:.6em}
.err{color:var(--bad);margin-top:.35em}
.err:empty{display:none}
/* a checkbox: the box, its label beside it, its description under the label */
.check{margin-bottom:1.8em}
.check label{display:flex;align-items:center;gap:.75em;color:var(--body);cursor:pointer;min-height:1.83em}
.check input{appearance:none;-webkit-appearance:none;flex:none;width:1.83em;height:1.83em;margin:0;cursor:pointer;
 border:.14em solid rgba(255,255,255,.8);border-radius:.14em;background:none;position:relative}
.check input:checked{background:var(--accent);border-color:var(--accent)}
.check input:checked::after{content:"";position:absolute;left:32%;top:10%;width:28%;height:56%;
 border:solid rgba(0,0,0,.87);border-width:0 .18em .18em 0;transform:rotate(45deg)}
.check .desc{margin-left:2.58em}
/* buttons: Jellyfin's Save is as wide as the form */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;font:inherit;font-weight:700;cursor:pointer;
 border:0;border-radius:4px;padding:8px 22px;min-height:42px;background:var(--accent);color:rgba(0,0,0,.87);text-decoration:none}
.btn:hover{filter:brightness(1.1)}
.btn[disabled]{opacity:.5;cursor:default;filter:none}
.btn.block{display:flex;width:100%;margin-top:.5em}
.btn.plain{background:rgba(255,255,255,.12);color:#fff;font-weight:500;min-height:36px;padding:6px 16px}
.btn .mi{font-size:20px}
.note{margin-top:.6em;min-height:1.35em}
.note.ok{color:var(--ok)} .note.bad{color:var(--bad)}
/* what something is doing now: Jellyfin's info alert */
.alert{display:flex;gap:12px;align-items:flex-start;padding:10px 16px;border-radius:4px;margin:0 0 1.8em;
 background:rgba(var(--accent-rgb),.12);color:#b8e7fb}
.alert .mi{font-size:22px;color:var(--accent)}
.alert.warn{background:rgba(255,193,7,.12);color:#ffe9a6}
.alert.warn .mi{color:var(--warn)}
.alert a{color:inherit}
.paper{background:var(--paper);border-radius:4px;padding:16px}
.kv{display:grid;grid-template-columns:minmax(7em,11em) minmax(0,1fr);gap:10px 16px;margin:0}
.kv dt{font-weight:700;color:var(--text)} .kv dd{margin:0;overflow-wrap:anywhere}
.snip{display:block;background:var(--field);border-radius:.2em;padding:.7em;white-space:pre-wrap;word-break:break-all;
 font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--body);margin-bottom:.6em}
#preview{font-size:22px;letter-spacing:4px;min-height:1.4em;margin-top:.3em}
/* the calls' tables */
#callsNow table{border-collapse:collapse;width:100%;font-size:13px}
#callsNow th,#callsNow td{border-bottom:1px solid var(--line);padding:8px 10px;text-align:left;white-space:nowrap}
#callsNow tr:last-child td{border-bottom:0}
#callsNow th{color:var(--dim);font-weight:500}
#callsNow .scroll{overflow-x:auto;background:var(--paper);border-radius:4px;margin:6px 0 14px}
#callsNow p{margin:6px 0 14px}
#callsNow .muted{color:var(--dim)} #callsNow .bad{color:var(--bad)} #callsNow .ok{color:var(--ok)} #callsNow .warn{color:var(--warn)}
/* saved: Jellyfin's toast */
#toast{position:fixed;left:16px;bottom:16px;z-index:50;background:#303030;color:#fff;padding:1em 1.5em;border-radius:.15em;
 box-shadow:0 4px 12px rgba(0,0,0,.5);transform:translateY(200%);visibility:hidden;
 transition:transform .3s ease-out,visibility 0s .3s}
#toast.on{transform:none;visibility:visible;transition:transform .3s ease-out}
#scrim{display:none}
@media (max-width:840px){
 .drawer{transform:translateX(-100%);visibility:hidden;transition:transform .2s ease-out,visibility 0s .2s;box-shadow:0 0 24px rgba(0,0,0,.6)}
 body.nav-open .drawer{transform:none;visibility:visible;transition:transform .2s ease-out}
 body.nav-open #scrim{display:block;position:fixed;inset:0;z-index:25;background:rgba(0,0,0,.5)}
 .bar,main{margin-left:0}
 main{padding:0 16px 64px}
 #menu{display:inline-flex}
 .kv{grid-template-columns:1fr;gap:2px 0} .kv dd{margin-bottom:10px}
}
@media (prefers-reduced-motion:reduce){.drawer,#toast{transition:none}}
"""

# The Dashboard page's calls: filled from /admin/calls.json every 10 s. Every name and string from
# the data goes in with textContent (nicknames are user-controlled).
_ADMIN_CALLS = r"""
<h2>Calls</h2>
<div id="callsNow"><span class="muted">Loading…</span></div>
<script>
(function(){
 var box=document.getElementById('callsNow');
 function el(tag,text,cls){var e=document.createElement(tag);if(text!=null)e.textContent=String(text);if(cls)e.className=cls;return e;}
 function table(head,rows){var w=el('div',null,'scroll'),t=el('table'),tr=el('tr');
   head.forEach(function(h){var th=el('th',h);th.scope='col';tr.appendChild(th);});t.appendChild(tr);
   rows.forEach(function(r){var row=el('tr');r.forEach(function(c){var td=el('td');
     if(c&&typeof c==='object'&&c.t!==undefined){td.textContent=c.t;td.className=c.c||'';}else td.textContent=c==null?'—':String(c);
     row.appendChild(td);});t.appendChild(row);});w.appendChild(t);return w;}
 function ago(t,now){var s=Math.max(0,Math.round(now-t));return s<90?s+' s ago':s<5400?Math.round(s/60)+' min ago':Math.round(s/3600)+' h ago';}
 function dur(s){s=Math.round(s);return s<60?s+' s':s<3600?Math.floor(s/60)+' min':Math.floor(s/3600)+' h '+Math.round(s%3600/60)+' min';}
 function when(t){return new Date(t*1000).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});}
 function ms(v,warn,bad){return v==null?null:{t:v+' ms',c:v>=bad?'bad':v>=warn?'warn':''};}
 // the relay probe (relayprobe.py): this viewer's round trip through the server, typical / worst 1%, and the longest silence
 function relay(r){if(r.relayP50==null)return null;var g=r.relayGapMs||0;
   return {t:r.relayP50+' / '+r.relayP99+' ms'+(g>=300?' · gap '+g+' ms':''),c:g>=1000||r.relayP99>=400?'bad':g>=300||r.relayP99>=150?'warn':''};}
 function skew(v){if(v==null)return null;var a=Math.abs(v);return {t:a<20?'in sync':'voice '+a+' ms '+(v>0?'ahead':'behind'),c:a>=400?'bad':a>=150?'warn':''};}
 function people(p){return Object.keys(p).map(function(u){var q=p[u],x=u+(q.cam?' (camera)':'');
   if(q.reconnects)x+=' · '+q.reconnects+(q.reconnects===1?' reconnect':' reconnects');
   if(q.drops)x+=' · '+q.drops+(q.drops===1?' drop':' drops'); return x;}).join(', ');}
 function render(j){
   box.textContent='';
   if(j.writeFailing)box.appendChild(el('p','telemetry.jsonl is not writable: history will not survive a restart.','bad'));
   box.appendChild(el('h3','Now'));
   if(!j.live.length)box.appendChild(el('p','No call right now.','muted'));
   j.live.forEach(function(s){
     box.appendChild(el('p','Call running '+dur(s.durationS)+' · peak '+s.peak+' · joins '+s.joins+' · reconnects '+s.reconnects+' · drops '+s.drops+(s.afterRestart?' · started right after a server restart':''),''));
     box.appendChild(table(['Person','Camera','Mic','State'],s.roster.map(function(m){
       return [m.nick?m.nick+' ('+m.user+')':m.user,m.cam?'on':'off',m.mic?'on':{t:'muted',c:'warn'},m.grace?{t:'reconnecting',c:'warn'}:{t:'connected',c:'ok'}];})));
     if(s.pairs.length)box.appendChild(table(['From → to','Call RTT','Chat RTT','Relay probe','In','Out','Loss','Jitter','Lip sync','Receiving','Sending','Path','Layout','Voice iso','Updated'],
       s.pairs.map(function(r){return [r.user+' → '+r.peer,ms(r.rttMs,150,400),ms(r.chatRttMs,150,400),relay(r),
         r.inKbps!=null?r.inKbps+' kbps':null,r.outKbps!=null?r.outKbps+' kbps':null,
         r.lossPct!=null?{t:r.lossPct+'%',c:r.lossPct>=5?'bad':r.lossPct>=1?'warn':''}:null,
         r.jitterMs!=null?r.jitterMs+' ms':null,skew(r.avSkewMs),r.inH?r.inH+'p'+(r.inFps?' @'+Math.round(r.inFps):''):'—',
         r.outH?r.outH+'p'+(r.outFps?' @'+Math.round(r.outFps):''):'—',
         r.cand?(r.cand==='relay'||r.candRemote==='relay'?{t:'relayed',c:'warn'}:{t:'direct ('+r.cand+'/'+(r.candRemote||'?')+')',c:''}):null,
         (r.chat||'?')+' chat · '+(r.video||'?')+' video',r.voiceIso||'off',ago(r.t,j.now)];})));
     else box.appendChild(el('p','No connection stats yet (the first report comes 30 s into the call).','muted'));
   });
   box.appendChild(el('h3','Recent calls'));
   if(!j.recent.length)box.appendChild(el('p','None yet.','muted'));
   else box.appendChild(table(['Started','Length','People','Peak','Joins','Reconnects','Drops','Note'],j.recent.map(function(s){
     return [when(s.start),dur(s.durationS),people(s.people),s.peak,s.joins,s.reconnects,s.drops?{t:s.drops,c:'warn'}:0,
       s.cut?{t:'cut by a server restart',c:'warn'}:s.afterRestart?'started just after a restart (may continue an earlier call)':''];})));
   box.appendChild(el('h3','Layouts in use'));
   var lu=Object.keys(j.layoutUsage);
   box.appendChild(lu.length?table(['Chat · video','People'],lu.map(function(k){return [k,j.layoutUsage[k]];})):el('p','No reports yet.','muted'));
   box.appendChild(el('h3','Events'));
   box.appendChild(j.events.length?table(['When','Person','Event','How','Error'],j.events.map(function(e){
     return [ago(e.t,j.now),e.user,/fail|error/.test(e.ev)?{t:e.ev,c:'bad'}:e.ev==='join-fallback'?{t:e.ev,c:'warn'}:e.ev,e.method,e.detail||e.err];})):el('p','None.','muted'));
 }
 function load(){fetch(location.pathname.replace(/\/$/,'')+'/calls.json',{cache:'no-store'})
   .then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(render)
   .catch(function(e){box.textContent='';box.appendChild(el('p','Could not load call data ('+e.message+').','bad'));});}
 load(); setInterval(load,10000);
})();
</script>
"""

# The pages (one shown at a time, by the address's #page), the form's Save (every page's fields in one
# POST: an edit left on another page is saved too, and the drawer marks the pages with unsaved edits),
# and what the server refuses shown under the field it names.
_ADMIN_JS = r"""
(function(){
 var $=function(id){return document.getElementById(id)};
 var PAGES=['dashboard','general','rooms','chat','calls'], TITLES={dashboard:'Dashboard',general:'General',rooms:'Party rooms',chat:'Chat',calls:'Calls'};
 var lines=function(id){return $(id).value.split('\n').map(function(s){return s.trim();}).filter(Boolean);};
 // each setting: the key the server knows it by, the page it is on, the field an error about it goes under
 var FIELDS={
   instanceName:{page:'general',el:'instanceName',label:'Server name',get:function(){return $('instanceName').value;}},
   reactionSet:{page:'chat',el:'reactionSet',label:'Reactions',get:function(){return $('reactionSet').value.trim().split(/\s+/).filter(Boolean);}},
   sevenTv:{page:'chat',el:'sevenSetIds',label:'Emote sets',get:function(){return {enabled:$('sevenEnabled').checked,setIds:lines('sevenSetIds')};}},
   historySize:{page:'chat',el:'historySize',label:'Messages kept per room',get:function(){return parseInt($('historySize').value,10);}},
   callStun:{page:'calls',el:'callStun',label:'STUN servers',get:function(){return lines('callStun');}},
   relayProbe:{page:'calls',el:'relayProbe',label:'The relay probe',get:function(){return $('relayProbe').checked;}},
   partyCopies:{page:'rooms',el:'partyCopies',label:'Party copies',get:function(){return $('partyCopies').checked;}},
   roomGraceMin:{page:'rooms',el:'roomGraceMin',label:'Keep an empty room for',get:function(){return parseInt($('roomGraceMin').value,10);}},
   jellyfinPublicUrl:{page:'rooms',el:'jellyfinPublicUrl',label:'Jellyfin address',get:function(){return $('jellyfinPublicUrl').value.trim();}}
 };
 function payload(){
   return {instanceName:FIELDS.instanceName.get(),
     reactionSet:FIELDS.reactionSet.get(),
     sevenTv:FIELDS.sevenTv.get(),
     historySize:FIELDS.historySize.get(),
     callStun:FIELDS.callStun.get(),
     relayProbe:FIELDS.relayProbe.get(),
     partyCopies:FIELDS.partyCopies.get(),
     roomGraceMin:FIELDS.roomGraceMin.get(),
     jellyfinPublicUrl:FIELDS.jellyfinPublicUrl.get()};
 }
 // ---- pages ----
 // the drawer over a narrow page: shut with focus inside it (a link was picked), focus goes to its button
 function nav(open){
   var had=!open&&document.body.classList.contains('nav-open')&&$('drawer').contains(document.activeElement);
   document.body.classList.toggle('nav-open',!!open); $('menu').setAttribute('aria-expanded',open?'true':'false');
   if(had)$('menu').focus();
 }
 var shown=null;
 function show(){
   var want=location.hash.slice(1); if(PAGES.indexOf(want)<0)want='dashboard';
   if(want===shown)return; shown=want;
   PAGES.forEach(function(p){
     $('page-'+p).hidden=p!==want;
     var a=$('nav-'+p); if(p===want)a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current');
   });
   document.title=TITLES[want]+' · '+document.body.getAttribute('data-name')+' server';
   nav(false);
   window.scrollTo(0,0);
 }
 window.addEventListener('hashchange',show); show();
 $('menu').addEventListener('click',function(){nav(!document.body.classList.contains('nav-open'));});
 $('scrim').addEventListener('click',function(){nav(false);});
 document.addEventListener('keydown',function(e){
   if(e.key==='Escape'&&document.body.classList.contains('nav-open')){nav(false);$('menu').focus();}
 });
 // ---- what is saved, and what isn't yet ----
 var saved=payload();
 function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
 function changedPages(){
   var now=payload(),out={};
   Object.keys(FIELDS).forEach(function(k){if(!same(now[k],saved[k]))out[FIELDS[k].page]=true;});
   return out;
 }
 function mark(){
   var ch=changedPages(),any=Object.keys(ch).length>0;
   PAGES.forEach(function(p){$('nav-'+p).classList.toggle('changed',!!ch[p]);});
   $('unsaved').hidden=!any;
   return any;
 }
 $('adminForm').addEventListener('input',mark);
 $('adminForm').addEventListener('change',mark);
 window.addEventListener('beforeunload',function(e){if(mark()){e.preventDefault();e.returnValue='';}});
 // the dashboard's summary, from what is saved
 function summary(){
   $('sumName').textContent=saved.instanceName;
   var r=$('sumRooms'); r.textContent='';
   if(saved.jellyfinPublicUrl)r.textContent='On, with Jellyfin at '+saved.jellyfinPublicUrl;
   else{r.appendChild(document.createTextNode('Off: no Jellyfin address is set. '));
     var a=document.createElement('a');a.href='#rooms';a.textContent='Set it under Party rooms';r.appendChild(a);}
   $('sumCopies').textContent=saved.partyCopies?'Allowed in party rooms':'Not allowed: everything streams';
   $('roomsOff').hidden=!!saved.jellyfinPublicUrl;
   document.body.setAttribute('data-name',saved.instanceName);
   $('brandName').textContent=saved.instanceName;
 }
 summary();
 // the two lines the server writes (the emotes it has, how callers connect), again after a save
 function refreshStatus(){
   return fetch(location.pathname,{cache:'no-store'}).then(function(r){return r.ok?r.text():'';}).then(function(html){
     if(!html)return; var doc=new DOMParser().parseFromString(html,'text/html');
     ['emoteStatus','iceStatus','sumEmotes','sumCalls'].forEach(function(id){var n=doc.getElementById(id);if(n)$(id).textContent=n.textContent;});
   }).catch(function(){});
 }
 // ---- save ----
 var toastT=null;
 function toast(text){var t=$('toast');t.textContent=text;t.classList.add('on');clearTimeout(toastT);toastT=setTimeout(function(){t.classList.remove('on');},3300);}
 function clearErrors(){
   Object.keys(FIELDS).forEach(function(k){var f=$(FIELDS[k].el),e=$(FIELDS[k].el+'Err');
     f.removeAttribute('aria-invalid'); if(e)e.textContent='';});
   [].forEach.call(document.querySelectorAll('.saveNote'),function(n){n.textContent='';n.className='note saveNote';});
 }
 // the server names the setting first ("historySize must be ..."): said under that field, in its own words
 function showError(msg){
   var key=String(msg).split(/[ .]/)[0],f=FIELDS[key];
   if(!f){[].forEach.call(document.querySelectorAll('.saveNote'),function(n){n.textContent="Couldn't save: "+msg;n.className='note saveNote bad';});return;}
   var text=f.label+String(msg).slice(String(msg).indexOf(' '));
   if(location.hash.slice(1)!==f.page){location.hash='#'+f.page;show();}
   var field=$(f.el),e=$(f.el+'Err');
   field.setAttribute('aria-invalid','true'); if(e)e.textContent=text;
   [].forEach.call(document.querySelectorAll('.saveNote'),function(n){n.textContent="Not saved: "+text;n.className='note saveNote bad';});
   field.focus();
 }
 function save(){
   var btns=document.querySelectorAll('.save'),body=payload();
   clearErrors();
   [].forEach.call(btns,function(b){b.disabled=true;});
   fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
     .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}},function(){return {ok:false,j:{error:'the server answered '+r.status}}})})
     .then(function(res){
       if(!res.ok){showError(res.j.error||'failed');return;}
       saved=body; mark(); summary(); toast('Settings saved.'); refreshStatus();
     },function(){showError('the server could not be reached');})
     .then(function(){[].forEach.call(btns,function(b){b.disabled=false;});});
 }
 $('adminForm').addEventListener('submit',function(e){e.preventDefault();save();});
 // a field's error goes once it is edited
 Object.keys(FIELDS).forEach(function(k){var f=$(FIELDS[k].el);
   f.addEventListener('input',function(){f.removeAttribute('aria-invalid');var e=$(FIELDS[k].el+'Err');if(e)e.textContent='';});});
 // ---- chat: the reactions as they will look; 7TV, asked again now ----
 function renderPreview(){
   var p=$('preview');p.textContent='';
   FIELDS.reactionSet.get().forEach(function(e){p.appendChild(document.createTextNode(e+' '));});
 }
 $('reactionSet').addEventListener('input',renderPreview); renderPreview();
 $('refreshEmotes').addEventListener('click',function(){
   var b=this,m=$('refreshMsg'); b.disabled=true; m.textContent='Asking 7TV…'; m.className='note';
   fetch(location.pathname.replace(/\/$/,'')+'/refresh-emotes',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(function(r){return r.json();}).then(function(j){
     m.textContent=j.ok?(j.changed?('Updated to rev '+j.emoteRev+': '+j.count+' emotes. Viewers already have them.'):(j.count+' emotes, unchanged.')):'Refresh failed.';
     m.className='note '+(j.ok?'ok':'bad'); refreshStatus();
   }).catch(function(){m.textContent='Refresh failed.';m.className='note bad';}).then(function(){b.disabled=false;});
 });
 // ---- general: the loader for Jellyfin's own pages ----
 var base=location.origin+location.pathname.replace(/\/admin\/?$/,'');
 $('snippet').textContent="(function(){if(window.__wpChatLoaded)return;window.__wpChatLoaded=true;"+
   "window.__WATCHPARTY_BASE="+JSON.stringify(base)+";var s=document.createElement('script');"+
   "s.src=window.__WATCHPARTY_BASE+'/chat-overlay.js';s.async=true;document.head.appendChild(s);})();";
 $('copySnippet').addEventListener('click',function(){
   var b=this,done=function(ok){$('copyMsg').textContent=ok?'Copied.':'Select the text above and copy it.';$('copyMsg').className='note '+(ok?'ok':'');};
   (navigator.clipboard?navigator.clipboard.writeText($('snippet').textContent):Promise.reject()).then(function(){done(true);},function(){
     var r=document.createRange();r.selectNodeContents($('snippet'));var s=getSelection();s.removeAllRanges();s.addRange(r);done(false);});
 });
})();
"""

_ADMIN_HTML = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Server settings · {name}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 100 100%27%3E%3Ctext y=%27.9em%27 font-size=%2790%27%3E%F0%9F%8D%BF%3C/text%3E%3C/svg%3E">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>{css}</style></head><body data-name="{name}">
<nav class="drawer" id="drawer" aria-label="Server settings">
 <a class="brand" href="#dashboard"><span class="mi" aria-hidden="true">theaters</span><span><b id="brandName">{name}</b><small>Watch Party server</small></span></a>
 <div class="sub">Server</div>
 <a class="nav" id="nav-dashboard" href="#dashboard"><span class="mi" aria-hidden="true">dashboard</span>Dashboard</a>
 <a class="nav" id="nav-general" href="#general"><span class="mi" aria-hidden="true">settings</span>General<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-rooms" href="#rooms"><span class="mi" aria-hidden="true">weekend</span>Party rooms<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-chat" href="#chat"><span class="mi" aria-hidden="true">chat</span>Chat<span class="dot" title="Unsaved changes"></span></a>
 <a class="nav" id="nav-calls" href="#calls"><span class="mi" aria-hidden="true">call</span>Calls<span class="dot" title="Unsaved changes"></span></a>
 <div class="sub">Watch Party</div>
 <a class="nav" href="./"><span class="mi" aria-hidden="true">home</span>Home page</a>
 <a class="nav" href="help.html" target="_blank" rel="noopener" title="What the people watching see: rooms, downloads, chat, calls (a new tab)"><span class="mi" aria-hidden="true">help_outline</span>Viewers' guide<span class="mi ext" aria-hidden="true">open_in_new</span></a>
</nav>
<div id="scrim"></div>
<header class="bar">
 <button class="ib" id="menu" type="button" aria-label="Menu" aria-controls="drawer" aria-expanded="false"><span class="mi" aria-hidden="true">menu</span></button>
 <a class="ib" href="./" title="Back to the home page" aria-label="Back to the home page"><span class="mi" aria-hidden="true">arrow_back</span></a>
 <span class="sp"></span>
 <span id="unsaved" role="status" hidden>Unsaved changes</span>
</header>
<main>
<section class="page wide" id="page-dashboard">
 <h1>Dashboard</h1>
 <div class="alert warn" id="roomsOff" hidden><span class="mi" aria-hidden="true">warning</span><span>Party rooms are off: this server has no Jellyfin address for viewers' browsers yet. <a href="#rooms">Set it under Party rooms.</a></span></div>
 <dl class="paper kv" style="max-width:54em">
  <dt>Server name</dt><dd id="sumName">{name}</dd>
  <dt>Party rooms</dt><dd id="sumRooms"></dd>
  <dt>Party copies</dt><dd id="sumCopies"></dd>
  <dt>Emotes</dt><dd id="sumEmotes">{status}</dd>
  <dt>Calls</dt><dd id="sumCalls">{ice_status}</dd>
 </dl>
 {calls}
</section>
<form id="adminForm" novalidate autocomplete="off">
<section class="page" id="page-general" hidden>
 <h1>General</h1>
 <div class="field"><label for="instanceName">Server name</label><input id="instanceName" type="text" maxlength="64" value="{name}" aria-describedby="instanceNameDesc instanceNameErr">
  <div class="desc" id="instanceNameDesc">The title of the home page and of the chat.</div><div class="err" id="instanceNameErr" role="alert"></div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
 <h2>Chat and calls in Jellyfin's own player</h2>
 <p class="lede" style="margin-top:0">Party rooms need nothing installed. To also have the chat and the call beside Jellyfin's own player, for its SyncPlay groups, paste this loader into Jellyfin's <b>JavaScript Injector</b> plugin. The plugin runs its entries as JavaScript: this is a loader, not an HTML &lt;script&gt; tag.</p>
 <code class="snip" id="snippet"></code>
 <button class="btn plain" id="copySnippet" type="button"><span class="mi" aria-hidden="true">content_copy</span>Copy</button><div class="note" id="copyMsg" role="status"></div>
</section>
<section class="page" id="page-rooms" hidden>
 <h1>Party rooms</h1>
 <div class="field"><label for="jellyfinPublicUrl">Jellyfin address</label><input id="jellyfinPublicUrl" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://jellyfin.example.ts.net" value="{jf_public}" aria-describedby="jellyfinPublicUrlDesc jellyfinPublicUrlErr">
  <div class="desc" id="jellyfinPublicUrlDesc">The address viewers' browsers reach Jellyfin at: a room's page talks to Jellyfin directly. Party rooms and the home page are off while this is empty.</div><div class="err" id="jellyfinPublicUrlErr" role="alert"></div></div>
 <div class="field"><label for="roomGraceMin">Keep an empty room for (minutes)</label><input id="roomGraceMin" type="number" min="2" max="10080" value="{room_grace}" aria-describedby="roomGraceMinDesc roomGraceMinErr">
  <div class="desc" id="roomGraceMinDesc">A room's chat and its place in the movie stay this long after the last viewer leaves. A link opened later starts fresh, from Jellyfin's resume position.</div><div class="err" id="roomGraceMinErr" role="alert"></div></div>
 <h2>Downloads</h2>
 <div class="check"><label><input id="partyCopies" type="checkbox" {copies_checked} aria-describedby="partyCopiesDesc">Allow party copies</label>
  <div class="desc" id="partyCopiesDesc">In a party room, a viewer's browser downloads what the room will watch ahead and plays its own copy instead of streaming. Desktop Chrome or Edge over HTTPS; each viewer needs Jellyfin's download permission. Jellyfin's own pages always stream.</div>
  <div class="desc">Most movies are converted for the browser (picture copied, sound to AAC). While a viewer downloads a conversion, Jellyfin holds a full-size temporary copy on this server (50–80 GB for a 4K movie), so one conversion runs at a time; that copy is deleted when the download ends.</div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
<section class="page" id="page-chat" hidden>
 <h1>Chat</h1>
 <div class="field"><label for="reactionSet">Reactions</label><input id="reactionSet" type="text" autocomplete="off" value="{reactions}" aria-describedby="reactionSetDesc reactionSetErr">
  <div id="preview" aria-hidden="true"></div>
  <div class="desc" id="reactionSetDesc">The emoji offered under each message, separated by spaces: 1 to 24.</div><div class="err" id="reactionSetErr" role="alert"></div></div>
 <div class="field"><label for="historySize">Messages kept per room</label><input id="historySize" type="number" min="1" max="500" value="{history}" aria-describedby="historySizeDesc historySizeErr">
  <div class="desc" id="historySizeDesc">What someone joining later sees of the chat so far: 1 to 500.</div><div class="err" id="historySizeErr" role="alert"></div></div>
 <h2>7TV emotes</h2>
 <div class="check"><label><input id="sevenEnabled" type="checkbox" {seven_checked} aria-describedby="sevenEnabledDesc">Enable 7TV emotes</label>
  <div class="desc" id="sevenEnabledDesc">Off: no 7TV emotes anywhere, rooms' own sets included.</div></div>
 <div class="field"><label for="sevenSetIds">Default emote sets</label><textarea id="sevenSetIds" rows="4" placeholder="global" spellcheck="false" aria-describedby="sevenSetIdsDesc sevenSetIdsErr">{seven_setids}</textarea>
  <div class="desc" id="sevenSetIdsDesc">One set ID per line, up to 20. The top line wins when two sets share an emote's name; <code>global</code> is 7TV's built-in set. SyncPlay chats use these, and so does every party room that hasn't picked its own in Edit room.</div><div class="err" id="sevenSetIdsErr" role="alert"></div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
 <h2>Emotes loaded now</h2>
 <p class="desc" id="emoteStatus" style="margin:0 0 .8em">{status}</p>
 <button class="btn plain" id="refreshEmotes" type="button" title="Ask 7TV now instead of waiting for the next check"><span class="mi" aria-hidden="true">refresh</span>Refresh emotes</button><div class="note" id="refreshMsg" role="status"></div>
</section>
<section class="page" id="page-calls" hidden>
 <h1>Calls</h1>
 <div class="alert"><span class="mi" aria-hidden="true">info</span><span id="iceStatus">{ice_status}</span></div>
 <div class="field"><label for="callStun">STUN servers</label><textarea id="callStun" rows="2" placeholder="stun:stun.cloudflare.com:3478" spellcheck="false" aria-describedby="callStunDesc callStunErr">{call_stun}</textarea>
  <div class="desc" id="callStunDesc">One per line, up to 4. Calls go browser to browser; this server only introduces the callers. A STUN server tells each caller's browser its public address, so two people behind home routers can connect; it carries no sound or picture. With none, calls connect on a tailnet or a LAN only, and nothing outside is contacted.</div><div class="err" id="callStunErr" role="alert"></div></div>
 <div class="check"><label><input id="relayProbe" type="checkbox" {probe_checked} aria-describedby="relayProbeDesc">Measure a relay through this server during calls</label>
  <div class="desc" id="relayProbeDesc">Each caller's page also sends voice-sized test packets through this server (about 64 kbps each way) and reports how late they come back, beside the call's own numbers: the Relay probe column on the Dashboard, <code>relay*</code> in telemetry. It carries no call.</div></div>
 <button class="btn block save" type="submit">Save</button><div class="note saveNote" role="alert"></div>
</section>
</form>
</main>
<div id="toast" role="status" aria-live="polite"></div>
<script>{js}</script></body></html>"""


def render_admin(cfg, cache, ice_status=""):
    return _ADMIN_HTML.format(
        css=_ADMIN_CSS,
        js=_ADMIN_JS,
        name=_esc(cfg["instanceName"]),
        reactions=_esc(" ".join(cfg["reactionSet"])),
        seven_checked=("checked" if cfg["sevenTv"]["enabled"] else ""),
        seven_setids=_esc("\n".join(cfg["sevenTv"]["setIds"])),
        history=int(cfg["historySize"]),
        status=_esc(_emote_status(cache)),
        call_stun=_esc("\n".join(cfg.get("callStun", []))),
        ice_status=_esc(ice_status),
        probe_checked=("checked" if cfg.get("relayProbe") else ""),
        copies_checked=("checked" if cfg.get("partyCopies") else ""),
        room_grace=int(cfg.get("roomGraceMin", cfgmod.DEFAULTS["roomGraceMin"])),
        jf_public=_esc(cfg.get("jellyfinPublicUrl", "")),
        calls=_ADMIN_CALLS,
    )
