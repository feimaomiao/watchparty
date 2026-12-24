"""/admin's Jellyfin-administrator sign-in against a REAL Jellyfin.

identity.jellyfin_admin_login, identity.jellyfin_is_admin and the /admin routes on top of them: HTTP Basic,
and the browser's session from /admin/session. The pytest suite injects a fake Jellyfin; this is the check that the real one
answers as that code expects, and that the sign-in leaves no session behind.
Not in run-tests.sh: .github/workflows/e2e.yml runs it. It needs the throwaway Jellyfin (throwaway_jellyfin.sh: wp-alice, an
administrator, and wp-bob) or any Jellyfin with those two accounts.
Usage (repo root): .venv/bin/python tests/e2e_jellyfin/admin_login.py
  WP_SPTEST_URL (default: this checkout's own throwaway), WP_E2E_JF_PW (default: the throwaway's).
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from collections.abc import Mapping
from typing import Literal, TypedDict, overload

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))

from aiohttp import web

from watchparty import config as cfgmod
from watchparty import identity, keys
from watchparty.app import create_app

_found = subprocess.run(
    ["node", os.path.join(os.path.dirname(os.path.abspath(__file__)), "instance.js")], stdout=subprocess.PIPE, text=True
)
if _found.returncode:
    sys.exit(_found.returncode)  # it has said why
URL = _found.stdout.strip()
PW = os.environ.get("WP_E2E_JF_PW", "wp-e2e-test")
SETUP = 'MediaBrowser Client="wp-e2e", Device="admin-login-check", DeviceId="wp-e2e-admin-login", Version="1.0"'
fails: list[str] = []


class SignIn(TypedDict):
    AccessToken: str


class Device(TypedDict, total=False):
    Id: str
    Name: str


class Devices(TypedDict, total=False):
    Items: list[Device]


class Session(TypedDict, total=False):
    DeviceId: str
    DeviceName: str


type Body = Mapping[str, object] | None


def ck(name: str, ok: bool, info: object = None) -> None:
    print(("ok   " if ok else "FAIL ") + name + ("" if info is None else " " + json.dumps(info)))
    if not ok:
        fails.append(name)


@overload
def jf(
    path: Literal["/Users/AuthenticateByName"], token: str | None = None, body: Body = None
) -> tuple[int, SignIn | None]: ...
@overload
def jf(path: Literal["/Devices"], token: str | None = None, body: Body = None) -> tuple[int, Devices | None]: ...
@overload
def jf(path: Literal["/Sessions"], token: str | None = None, body: Body = None) -> tuple[int, list[Session] | None]: ...
@overload
def jf(path: str, token: str | None = None, body: Body = None) -> tuple[int, object]: ...
def jf(path: str, token: str | None = None, body: Body = None) -> tuple[int, object]:
    """The test's own Jellyfin client (never the code under test) -> (status, parsed JSON or None)."""
    hdr = {"Authorization": SETUP + (', Token="%s"' % token if token else ""), "Content-Type": "application/json"}
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data=data, headers=hdr, method="POST" if body is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, None


def session(base: str, token: str | None = None, body: Body = None) -> tuple[int, str]:
    """POST /admin/session as the pages do -> (status, the cookie it set as a browser sends it back)."""
    hdr = {"Content-Type": "application/json"}
    if token:
        hdr["X-Jellyfin-Token"] = token
    req = urllib.request.Request(base + "/admin/session", json.dumps(body or {}).encode(), hdr, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, (r.headers.get("Set-Cookie") or "").split(";")[0]
    except urllib.error.HTTPError as e:
        return e.code, (e.headers.get("Set-Cookie") or "").split(";")[0]


def get(url: str, name: str | None = None, word: str | None = None, cookie: str | None = None) -> int:
    hdr = {}
    if name is not None:
        hdr["Authorization"] = "Basic " + base64.b64encode(("%s:%s" % (name, word)).encode()).decode()
    if cookie:
        hdr["Cookie"] = cookie
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=hdr), timeout=15) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


async def main() -> int:
    identity.JELLYFIN_URL = URL
    loop = asyncio.get_running_loop()
    st, me = jf("/Users/AuthenticateByName", body={"Username": "wp-alice", "Pw": PW})
    if st != 200 or me is None:
        print("no Jellyfin with wp-alice at %s (status %s): start tests/e2e_jellyfin/throwaway_jellyfin.sh" % (URL, st))
        return 2
    token = me["AccessToken"]

    login = identity.jellyfin_admin_login
    ck("an administrator's name and password: yes", await login("wp-alice", PW) is True)
    ck("the same name with a wrong password: no", await login("wp-alice", PW + "x") is False)
    ck("a real user who is no administrator: no", await login("wp-bob", PW) is False)
    ck("a name Jellyfin doesn't know: no", await login("wp-nobody", PW) is False)
    ck("an empty password: no", await login("wp-alice", "") is False)

    # the check signs its own session out again: Jellyfin keeps no device or session of it
    _, devices = jf("/Devices", token)
    ours = [d.get("Name") for d in (devices or {}).get("Items", []) if d.get("Id") == "watchparty-admin"]
    ck("no device entry (access token) is left in Jellyfin", ours == [], ours)
    _, sessions = jf("/Sessions", token)
    live = [s.get("DeviceName") for s in sessions or [] if s.get("DeviceId") == "watchparty-admin"]
    ck("no session is left in Jellyfin", live == [], live)
    st, _ = jf("/Users/Me", token)
    ck("the administrator's own other sessions are untouched", st == 200, st)

    # a Jellyfin that can't be asked is None (a 503 at /admin, never a wrong sign-in)
    identity.JELLYFIN_URL = "http://127.0.0.1:9"
    ck("an unreachable Jellyfin: can't say", await login("wp-alice", PW) is None)
    identity.JELLYFIN_URL = URL

    # the /admin route itself, on a real server wired the way make_app wires it
    with tempfile.TemporaryDirectory() as d:
        cfg, why = cfgmod.validate_config({})
        assert cfg is not None, why
        app = create_app(
            cfg,
            os.path.join(d, "config.json"),
            "",
            admin_login=identity.jellyfin_admin_login,
            identity_check=identity.jellyfin_whoami,
        )
        runner = web.AppRunner(app)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        base = "http://127.0.0.1:%d" % runner.addresses[0][1]
        ask = lambda *a: loop.run_in_executor(None, lambda: get(base + "/admin", *a))
        ck("/admin with no sign-in asks for one", await ask() == 401)
        ck("/admin opens for the administrator", await ask("wp-alice", PW) == 200)
        ck("...and again without asking Jellyfin (the sign-in is in use)", await ask("wp-alice", PW) == 200)
        ck("/admin refuses the viewer", await ask("wp-bob", PW) == 401)
        ck("/admin refuses a wrong password", await ask("wp-alice", "nope") == 401)
        identity.JELLYFIN_URL = "http://127.0.0.1:9"
        ck("Jellyfin down: a 503 for a sign-in not seen before", await ask("wp-bob", PW) == 503)
        ck("...while the one in use still opens it", await ask("wp-alice", PW) == 200)
        identity.JELLYFIN_URL = URL

        # the browser's way in: a session for the Jellyfin sign-in it already has, or one typed into the page
        def ses(token: str | None = None, body: Body = None) -> asyncio.Future[tuple[int, str]]:
            return loop.run_in_executor(None, lambda: session(base, token, body))

        def page(cookie: str) -> asyncio.Future[int]:
            return loop.run_in_executor(None, lambda: get(base + "/admin", cookie=cookie))

        _, bob = jf("/Users/AuthenticateByName", body={"Username": "wp-bob", "Pw": PW})
        st, cookie = await ses(token=token)
        ck("an administrator's own Jellyfin token opens a session", st == 200 and cookie.startswith("wp_admin="), st)
        ck("...and /admin opens with its cookie", await page(cookie) == 200)
        st, none = await ses(token=(bob or {}).get("AccessToken"))
        ck("a viewer's token opens none (no administrator: 403)", st == 403 and not none, st)
        st, none = await ses(token="0" * 32)
        ck("a token that is nobody's opens none (a sign-in that has ended: 401)", st == 401 and not none, st)
        st, typed = await ses(body={"name": "wp-alice", "password": PW})
        ck("a name and password typed into the page open one", st == 200 and await page(typed) == 200, st)
        st, none = await ses(body={"name": "wp-bob", "password": PW})
        ck("...a viewer's don't", st == 401 and not none, st)
        identity.JELLYFIN_URL = "http://127.0.0.1:9"
        app[keys.ADMIN_CACHE].clear()  # (a verdict is kept for a minute)
        st, none = await ses(token=token)
        ck("Jellyfin down: a 503 for the token, and no session", st == 503 and not none, st)
        ck("...while the session already open still works", await page(cookie) == 200)
        identity.JELLYFIN_URL = URL
        if bob:
            jf("/Sessions/Logout", bob["AccessToken"], body={})
        await runner.cleanup()

    print("%d FAILED" % len(fails) if fails else "admin sign-in against Jellyfin: all ok")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
