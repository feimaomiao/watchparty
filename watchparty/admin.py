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


# The admin page's Calls section: filled from /admin/calls.json every 10 s. Injected as a
# format() VALUE (not part of the template), so its braces need no doubling. Every name and
# string from the data goes in with textContent — nicknames are user-controlled.
_ADMIN_CALLS = r"""
<h2>Calls</h2>
<style>
 #calls{width:min(1040px,96vw);margin-left:calc(50% - min(520px,48vw))}   /* wider than the form: the stats table */
 #calls table{border-collapse:collapse;width:100%;font-size:12.5px;margin:6px 0 14px}
 #calls th,#calls td{border-bottom:1px solid #2a2a33;padding:4px 6px;text-align:left;white-space:nowrap}
 #calls th{color:#aaa;font-weight:600} #calls .scroll{overflow-x:auto}
 #calls .muted{color:#888} #calls .bad{color:#f87171} #calls .ok{color:#4ade80} #calls .warn{color:#fbbf24}
 #calls h3{font-size:14px;margin:14px 0 4px}
</style>
<div id="calls"><span class="muted">Loading…</span></div>
<script>
(function(){
 var box=document.getElementById('calls');
 function el(tag,text,cls){var e=document.createElement(tag);if(text!=null)e.textContent=String(text);if(cls)e.className=cls;return e;}
 function table(head,rows){var w=el('div',null,'scroll'),t=el('table'),tr=el('tr');
   head.forEach(function(h){tr.appendChild(el('th',h));});t.appendChild(tr);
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
 function people(p){return Object.keys(p).map(function(u){var q=p[u],x=u+(q.cam?' 📷':'');
   if(q.reconnects)x+=' ↻'+q.reconnects; if(q.drops)x+=' ✕'+q.drops; return x;}).join(', ');}
 function render(j){
   box.textContent='';
   if(j.writeFailing)box.appendChild(el('p','⚠ telemetry.jsonl is not writable: history will not survive a restart.','bad'));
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


def render_admin(cfg, cache, ice_status=""):
    return """<!doctype html><html><head><meta charset="utf-8"><title>Watch Party — Admin</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 100 100%27%3E%3Ctext y=%27.9em%27 font-size=%2790%27%3E%F0%9F%8D%BF%3C/text%3E%3C/svg%3E">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 body{{background:#16161a;color:#eee;font:14px/1.4 system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem}}
 label{{display:block;margin:14px 0 4px;font-weight:600}}
 input[type=text],input[type=number],textarea{{width:100%;box-sizing:border-box;padding:8px;border-radius:6px;
   border:1px solid #444;background:#111;color:#eee;font:inherit}}
 textarea{{resize:vertical}} .row{{display:flex;gap:8px;align-items:center}} .row input[type=checkbox]{{width:auto}}
 button{{margin-top:18px;padding:9px 16px;border:0;border-radius:6px;background:#3b82f6;color:#fff;cursor:pointer;font:inherit}}
 #preview span{{font-size:22px;margin-right:4px}} #msg{{margin-top:12px}}
 .snip{{background:#111;border:1px solid #333;border-radius:6px;padding:8px;display:block;white-space:pre-wrap;word-break:break-all}}
 .top{{margin:-8px 0 0;font-size:13px}} .top a{{color:#9cc2ff}}
</style></head><body>
<h1>Watch Party — Admin</h1>
<p class="top"><a href="./">Home page</a> · <a href="help.html" target="_blank" rel="noopener">The viewers' guide</a> (what the people watching see: rooms, downloads, chat, calls)</p>
<form id="adminForm">
<label>Instance name</label><input id="instanceName" type="text" value="{name}">
<label>Reaction emoji (space-separated)</label><input id="reactionSet" type="text" value="{reactions}">
<div id="preview"></div>
<label>7TV emotes</label>
<div class="row"><input id="sevenEnabled" type="checkbox" {seven_checked}><span>enabled (off: no 7TV emotes anywhere, rooms' own sets too)</span></div>
<label>Default emote-set IDs (one per line, up to 20 — top line wins on name conflicts; use <code>global</code> for the built-in 7TV set). SyncPlay chats use these, and so does every party room that hasn't picked its own in Edit room.</label>
<textarea id="sevenSetIds" rows="4" placeholder="global">{seven_setids}</textarea>
<button id="refreshEmotes" type="button" style="background:#6b7280">Refresh emotes</button>
<div style="font-size:12px;opacity:.7;margin-top:6px">{status}</div>
<div id="refreshMsg" style="margin-top:8px"></div>
<label>History size (messages kept per room)</label><input id="historySize" type="number" min="1" max="500" value="{history}">
<label>Calls: STUN servers (one per line, up to 4; empty = none)</label>
<textarea id="callStun" rows="2" placeholder="stun:stun.cloudflare.com:3478">{call_stun}</textarea>
<div style="font-size:12px;opacity:.7;margin-top:6px">Calls go browser to browser; this server only introduces the callers. A STUN server tells each caller's browser its public address, so two people behind home routers can connect; it carries no sound or picture. With none, calls connect on a tailnet or a LAN only, and nothing outside is contacted.</div>
<div style="font-size:12px;opacity:.7;margin-top:6px">{ice_status}</div>
<div class="row" style="margin-top:10px"><input id="relayProbe" type="checkbox" {probe_checked}><span>Measure a relay through this server during calls — each caller's page also sends voice-sized test packets through this server (about 64 kbps each way) and reports how late they come back, beside the call's own numbers (Calls below, <code>relay*</code> in telemetry)</span></div>
<label>Party copies</label>
<div class="row"><input id="partyCopies" type="checkbox" {copies_checked}><span>In party rooms, let viewers download a movie ahead and play their copy instead of streaming it; Jellyfin's own pages always stream (desktop Chrome/Edge over HTTPS; uses each viewer's Jellyfin download permission)</span></div>
<div style="font-size:12px;opacity:.7;margin-top:6px">Most movies need converting for the browser (picture copied, sound to AAC). While a viewer downloads a conversion, Jellyfin holds a full-size temporary copy on this server (a 4K movie is 50–80 GB), so only one conversion runs at a time; the copy is deleted when that download ends.</div>
<label>Jellyfin address for party rooms (as viewers' browsers reach it, e.g. https://jellyfin.example.ts.net; empty = no rooms)</label><input id="jellyfinPublicUrl" type="text" value="{jf_public}">
<label>Party room kept after everyone leaves (minutes)</label><input id="roomGraceMin" type="number" min="2" max="10080" value="{room_grace}">
<div style="font-size:12px;opacity:.7;margin-top:6px">A party room's chat and where the movie was stay this long once the last viewer leaves; a link opened later starts fresh (from Jellyfin's resume position).</div>
<button id="save" type="button">Save</button>
</form>
<div id="msg"></div>
{calls}
<h2>Loader snippet</h2>
<p>Paste this into the <b>JavaScript-Injector</b> plugin (it runs entries as JavaScript — this is a JS loader, not an HTML &lt;script&gt; tag):</p>
<div class="snip" id="snippet"></div>
<script>
 var $=function(id){{return document.getElementById(id)}};
 function renderPreview(){{
   $('preview').innerHTML='';
   $('reactionSet').value.trim().split(/\\s+/).forEach(function(e){{
     if(!e)return; var s=document.createElement('span'); s.textContent=e; $('preview').appendChild(s);
   }});
 }}
 $('reactionSet').addEventListener('input',renderPreview); renderPreview();
 var base=location.origin+location.pathname.replace(/\\/admin$/,'');
 $('snippet').textContent="(function(){{if(window.__wpChatLoaded)return;window.__wpChatLoaded=true;"+
   "window.__WATCHPARTY_BASE="+JSON.stringify(base)+";var s=document.createElement('script');"+
   "s.src=window.__WATCHPARTY_BASE+'/chat-overlay.js';s.async=true;document.head.appendChild(s);}})();";
 $('save').addEventListener('click',function(){{
   var payload={{instanceName:$('instanceName').value,
     reactionSet:$('reactionSet').value.trim().split(/\\s+/).filter(Boolean),
     sevenTv:{{enabled:$('sevenEnabled').checked,setIds:$('sevenSetIds').value.split('\\n').map(function(s){{return s.trim();}}).filter(Boolean)}},
     historySize:parseInt($('historySize').value,10),
     callStun:$('callStun').value.split('\\n').map(function(s){{return s.trim();}}).filter(Boolean),
     relayProbe:$('relayProbe').checked,
     partyCopies:$('partyCopies').checked,
     roomGraceMin:parseInt($('roomGraceMin').value,10),
     jellyfinPublicUrl:$('jellyfinPublicUrl').value.trim()}};
   fetch('',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify(payload)}})
     .then(function(r){{return r.json().then(function(j){{return {{ok:r.ok,j:j}}}})}})
     .then(function(res){{ $('msg').textContent=res.ok?'Saved.':('Error: '+(res.j.error||'failed'));
       $('msg').style.color=res.ok?'#4ade80':'#f87171'; }});
 }});
 $('refreshEmotes').addEventListener('click',function(){{
   fetch(location.pathname.replace(/\\/$/,'')+'/refresh-emotes',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:'{{}}'}}).then(function(r){{return r.json();}}).then(function(j){{
     $('refreshMsg').textContent=j.ok?(j.changed?('Updated to rev '+j.emoteRev+' — '+j.count+' emotes; live viewers already have it.'):(j.count+' emotes, unchanged.')):'Refresh failed';
     $('refreshMsg').style.color=j.ok?'#4ade80':'#f87171';
   }}).catch(function(){{ $('refreshMsg').textContent='Refresh failed'; $('refreshMsg').style.color='#f87171'; }});
 }});
</script></body></html>""".format(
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
