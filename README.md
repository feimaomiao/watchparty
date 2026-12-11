# watchparty

Watch Jellyfin together: chat, stickers, 7TV emotes and a voice/video call beside the movie, in
**party rooms**, watchparty's own synced player, where each viewer's browser downloads what's next so
a slow link doesn't stall the party. One small Python (aiohttp) server on one port serves it all;
state is JSON beside the config (no database). It is a standalone app beside Jellyfin: nothing is
installed into Jellyfin itself.

**How to use it** is on the server itself, at `/help.html` (linked from the homepage and every room):
rooms, watching together, subtitles, downloads, chat and calls. This README is for whoever hosts it.

## How it works

- **Party rooms** are this server's own pages: the homepage at `/` and rooms at `/room/<id>`, each
  with its chat socket (`/ws`). Jellyfin is the library, the streams and the sign-in (Quick Connect);
  the room's browser talks to Jellyfin directly, and the server asks Jellyfin who each viewer's token
  belongs to.
- **Calls** go browser to browser (WebRTC); the server only introduces the callers. That is the one
  way a call connects, whatever the server sits behind, and a STUN server is built in, so there is
  nothing to install or open for them.
- Everything (socket, files, config, admin) is on one origin.

## Quickstart (Docker)

```bash
docker compose up -d
```

That one container is the whole install: chat, party rooms and calls need nothing beside it (no TURN
server, no media server, no extra ports). The container binds port 8770. Put it behind a tailnet,
VPN or reverse proxy, not on a public port
(see [Exposing it](#exposing-it-tailnet-reverse-proxy-cloudflare-tunnel)).

Settings are at `/admin`, for **Jellyfin's administrators** and nobody else (the server asks
Jellyfin, so there is nothing to set up): signed in on the homepage as one, you are in with one
click; otherwise the page asks you to sign in with Jellyfin. An admin password is only for a
server with Jellyfin sign-in turned off, where there is no Jellyfin to ask.

State lives in the `watchparty-config` named volume. For a host directory instead, put
`WATCHPARTY_DATA=./data` in `.env` and `mkdir data && chown 1000:1000 data` (the container runs as
uid 1000; not needed on Docker Desktop / OrbStack). Other compose-only settings in `.env`:
`WATCHPARTY_HOST_PORT` (default `8770`) and `TZ` (log timestamps). Everything else is a setting
in `/admin` ([Settings](#settings)). The server finds Jellyfin by itself: at the address you give
in `/admin`, or, where the container can't reach that one (a tailnet name often can't be resolved
in Docker), at `http://host.docker.internal:8096` if the Jellyfin there is the same server.

**Wire numbers in telemetry (macOS + Tailscale, optional, off in Docker):** what the wire carried to
each viewer, as `net` rows in `telemetry.jsonl` (docs/telemetry.md). Mount
`~/Library/Group Containers/<team>.io.tailscale.ipn.macos` read-only at `/tailscale` in a
`docker-compose.override.yml` and tick **Wire numbers from Tailscale** in `/admin` → **Advanced**. That
directory is another app's data: macOS will ask (or silently refuse) to let your Docker runtime read
it, so grant it at the Mac. Where Tailscale is elsewhere, `config.json` says so (below).

## Settings

Every setting but ffmpeg's and Tailscale's whereabouts (below) is in `/admin` and kept in
`config.json` in the state volume; they apply as soon as they are saved. The server reads no
environment variables of its own. Passwords, tokens and secrets are never shown back: `/admin` says
only whether one is set, and a new one replaces it (an empty field with **Clear** removes it). The
admin password is kept only as a hash.

Three things are command-line flags instead, since they are needed before the settings can be
read (the Docker image sets all three):

| Flag | Default | Docker image |
| --- | --- | --- |
| `--config PATH` | `config.json` next to the server script | `/config/config.json` |
| `--host ADDR` | `127.0.0.1` | `0.0.0.0` |
| `--port N` | `8770` | `8770` |

Beside `config.json` the server keeps `profiles.json` (each person's name and color),
`history.json` (chat, and each party room's state), `telemetry.jsonl` (playback telemetry rows),
`watchparty.log` (its log, 20 MB with 5 old ones kept, so a deploy that recreates the container
keeps it) and `copies/` (the copy cache).

A few settings are only in `config.json`, read at start: things the server runs, reads a token from
or sends one to, so `/admin`, which every Jellyfin administrator can open, only shows ffmpeg's and
refuses a change to any of them.

- `"ffmpeg"`: the command or path of the ffmpeg it runs for the subtitle timing check (the Docker
  image has it; empty: no check).
- `"tailscaleBin"`, `"tailscaleProofGlob"`, `"tailscaleApiHost"`: where the Tailscale for the wire
  numbers is, when not in the usual place (empty: the macOS app's, or in a container the proof at
  `/tailscale/sameuserproof-*` and the LocalAPI at `host.docker.internal`).

A setting in `config.json` that fails its check (a hand edit) is at its default, and the log says
which; the others are kept.

**Locked out of `/admin`** (Jellyfin can't be reached, or no administrator can sign in): stop the
server and in `config.json` set `"jellyfinAuth": false` and `"adminPassword": "a new one"`. The
server hashes a password typed there at its next start; sign in to `/admin` with it, set Jellyfin
right, and turn Jellyfin sign-in back on. A Jellyfin reinstalled from scratch is a new server to
this one (it pins Jellyfin's server Id, so that no other Jellyfin can answer for it): save its
address again in `/admin`, or empty `"jellyfinId"` in `config.json`.

**Upgrading from a version before 2026-12-11:** these were environment variables
(`WATCHPARTY_*`), and the server no longer reads them. Set the ones you had once in `/admin`:
`WATCHPARTY_JELLYFIN_URL` is the Jellyfin page's **Address this server uses** (needed only if the
server can't find Jellyfin by itself), `WATCHPARTY_JELLYFIN_AUTH` and `WATCHPARTY_ADMIN_PASSWORD`
are on the same page, `WATCHPARTY_NTFY_*` are on **Notifications**, `WATCHPARTY_TURN_*` and
`WATCHPARTY_ICE_URLS` under **Calls → Relay (TURN)**, `WATCHPARTY_COPY_CACHE_*` on **Party rooms**,
`WATCHPARTY_EMOTE_POLL_SEC` on **Chat** (now in minutes), `WATCHPARTY_CLIENT_IP_HEADER` on
**Advanced**, `WATCHPARTY_NET_SAMPLER` is **Advanced → Wire numbers from Tailscale**, and
`WATCHPARTY_FFMPEG` and `WATCHPARTY_TAILSCALE_BIN` / `_TS_PROOF_GLOB` / `_TS_LOCALAPI_HOST` are
`"ffmpeg"` and `"tailscaleBin"` / `"tailscaleProofGlob"` / `"tailscaleApiHost"` in `config.json`. One still set is named in the
log at start. The files that had their own variables (`WATCHPARTY_PROFILES`,
`WATCHPARTY_HISTORY`, `WATCHPARTY_TELEMETRY`, `WATCHPARTY_LOG`) are always beside `config.json`.

## Upgrading from the Jellyfin-page overlay

Until 2026-12-11 the chat could also be injected into Jellyfin's own pages (a loader in the
**JavaScript-Injector** plugin). That mode is gone: rooms are the only place the chat and calls run.
Remove the watchparty entry from Jellyfin → Dashboard → JavaScript Injector (and the
JavaScript-Injector and File Transformation plugins, if nothing else uses them). A Jellyfin tab that
still loads the old loader gets nothing from it; one running an older cached copy is refused by the
server until it is reloaded.

## Configure (`/admin`)

The page has the permissions of Jellyfin's own dashboard: Jellyfin's administrators get in, and
nobody else. An administrator finds a **Server settings** link to it in the side panel (the menu,
on the homepage and in a room) and at the end of Settings, and is in with that one click: the page uses the Jellyfin
sign-in the browser already has on this site. A browser without one gets a sign-in page like
Jellyfin's own: a Jellyfin administrator's name and password (the server checks them with Jellyfin
and does not keep them), or **Use Quick Connect** once party rooms have their Jellyfin address (on
a first setup they don't yet, so the first sign-in is by name and password). Changes apply live.

It is laid out like Jellyfin's own dashboard: a menu on the left, a page per subject. **Save** on any
page saves all of them; a dot in the menu marks a page with changes not saved yet, and a value the
server refuses is shown under its own field.

- **Dashboard**: what is set up (rooms on or off, party copies, emotes, how calls connect), and the
  **Calls** tables: who is in a call now and the calls so far.
- **General**: the **server name**.
- **Jellyfin**:
  - **Jellyfin address**: Jellyfin as viewers' browsers reach it. Party rooms and the homepage are
    off until it's set. Jellyfin must have **Quick Connect** on and allow cross-origin requests (its
    default). On saving, your browser checks that it reaches Jellyfin there and the server notes
    that Jellyfin's id; the server then uses the same address, or, if it can't reach it (in Docker),
    finds the same Jellyfin at `http://host.docker.internal:8096` or `http://127.0.0.1:8096`. The
    page says which address it uses. **Address this server uses** (folded) sets that one instead,
    for a Jellyfin that is somewhere else to the server. A save that would leave the server unable
    to reach Jellyfin, so that nobody could sign in, is refused.
  - **Sign in with Jellyfin** (on by default; turned off only in `config.json`, see
    [Security](#security)), and the **Admin password**, the way into `/admin` while it is off.
- **Party rooms**:
  - **Keep an empty room for** (default 240 minutes; named rooms stay until deleted).
  - **Allow party copies**: on or off for everyone (downloads ahead in party rooms).
  - **Copy cache**: the disk for converted party copies (default 40 GB, least recently read go
    first; `0` = off, and each viewer's tab then fetches its own conversion from Jellyfin), and
    **Delete a cached copy unread for** (default 30 days; `0` = only the size limit).
- **Chat**:
  - **Reactions** (the emoji under each message) and **Messages kept per room**.
  - **7TV emotes**: an ordered list of set ids (`global` for 7TV's own), first wins on a name
    clash; party rooms may pick their own in Edit room. **Refresh emotes** fetches now; the status
    line says whether the server reaches 7tv.io. **Check 7TV every** (default 20
    minutes).
- **Calls**:
  - **STUN servers**, one per line: how two callers' browsers find a way to each other. A public
    one is built in (`stun:stun.cloudflare.com:3478`); empty = none, and calls then connect on a
    tailnet or a LAN only.
  - **Measure a relay through this server during calls**: off by default; see
    [Should calls go through the server?](#should-calls-go-through-the-server-the-relay-probe)
  - **Relay (TURN)**: optional; see [A relay for strict networks](#a-relay-for-strict-networks-optional).
- **Notifications**: an [ntfy](https://ntfy.sh) server's address (as this server reaches it, e.g.
  `http://host.docker.internal:2586`), topic (default `watchparty`) and access token, for a message
  per party copy this server converts. Empty address: none.
- **Advanced**:
  - **Viewer address header**: the header with each viewer's address, its last entry (default
    `X-Forwarded-For`; `CF-Connecting-IP` behind a Cloudflare Tunnel), for the logs, telemetry
    rows and the sign-in lock.
  - **ffmpeg**: shown only (set in `config.json`, above).
  - **Wire numbers from Tailscale**: Tailscale's byte counts per viewer beside the players' telemetry
    (off; [above](#quickstart-docker)).

## Exposing it (tailnet, reverse proxy, Cloudflare Tunnel)

Viewers' browsers need HTTPS to this server and, for party rooms, to Jellyfin. That is all the setup
there is, and it is the same whichever way you provide it: a tailnet (Tailscale Serve), a reverse
proxy, or a tunnel (Cloudflare Tunnel, ngrok and the like). Nothing else has to be opened, forwarded
or installed, for calls either:

| Part | How it travels |
| --- | --- |
| Chat, stickers, emotes, the pages' files | One WebSocket (`/ws`, pinged every 20 s) plus plain HTTPS, through your proxy or tunnel. |
| Party rooms, homepage, Quick Connect | HTTPS. The room's browser also talks to Jellyfin directly (the address in `/admin`), so Jellyfin must be reachable the same way. |
| Party copies, subtitles | HTTPS (the server sends headers at once and streams). Check your tunnel's terms on video, below. |
| Calls | Signaling rides the chat WebSocket. Sound and picture go browser to browser, not through this server or your tunnel, so they work the same behind all of them (below). |
| Wire numbers in telemetry | Tailscale only; leave **Wire numbers from Tailscale** off. |

- **Give it its own hostname.** The server's routes are at `/`, so a proxy serving a sub-path must strip
  the prefix (Tailscale Serve's `--set-path` does; Cloudflare Tunnel's path rules don't).
- **Keep Jellyfin sign-in on in public** (`/admin` → Jellyfin). Then everything that acts or reads something
  private needs a Jellyfin sign-in; open to anyone are only the web files, the room page,
  `/config.json`, `/emotes.json`, `/healthz` and the write-only, rate-limited `/telemetry`.
- **`/admin` on a public hostname** is one more place where a Jellyfin password can be tried, as
  Jellyfin's own sign-in page is: each try is passed on to Jellyfin, so a limit on failed sign-ins
  set there counts it too. Wrong sign-ins also lock out the address they come from here (taken from
  **Viewer address header** in `/admin` → Advanced, so set that to a header your proxy sets
  itself); someone already
  signed in is not turned away by such a lock.
- **Cloudflare Tunnel:** put Access (or any login) on `/admin` only, since on the whole hostname it
  stands between viewers and their rooms. Set **Viewer address header** to `CF-Connecting-IP`. Turn
  Rocket Loader off and make sure the `.js` files aren't cached (`cf-cache-status` not `HIT`).
  Cloudflare's terms limit serving video through its CDN on Free/Pro/Business plans; party copies
  are multi-GB video, so turn **Party copies** off in `/admin` or read the terms first.

### How calls connect

The server only introduces the callers; their browsers then send sound and picture straight to each
other, encrypted end to end. To find a way through home routers each browser asks a STUN server what
its public address is: one is built in (`stun:stun.cloudflare.com:3478`, changed or emptied in
`/admin`). It sees an address, never the call. On a tailnet or a LAN the browsers also offer their
own addresses and use whichever path answers best. Each person uploads once per other person, which
suits the small groups this is made for.

### A relay for strict networks (optional)

Most pairs connect directly and need nothing here. A pair needs a relay (TURN) only when no direct
path exists between them: both behind strict NATs, or a network that blocks UDP (some offices,
campuses and phone carriers). Without one that pair stays on "Connecting…"; everyone else in the
call is unaffected, and two people on the same tailnet never need one. If it happens to someone in
your group, set one of these in `/admin` → Calls → **Relay (TURN)**; the server then hands each signed-in caller the relay's address and
short-lived credentials in the call join:

| Relay | Set | Notes |
| --- | --- | --- |
| Cloudflare Realtime TURN | **Cloudflare TURN key ID** and **API token** (a TURN key, created in the Cloudflare dashboard or its API) | Nothing to host. The server asks Cloudflare for credentials per caller (cached while more than half their lifetime, **A credential lasts**, is left). Billed by the GB relayed; see Cloudflare's pricing for the free allowance. Wins over a server of your own. |
| Your own TURN server (e.g. coturn with `use-auth-secret`) | **Your own TURN server** (its addresses, one per line, e.g. `turn:turn.example.com:3478` and `turns:turn.example.com:5349`) and **Its shared secret** (its `static-auth-secret`) | REST credentials made here (`<expiry>:<user>`, HMAC-SHA1). It needs ports of its own open to the internet; a tunnel can't carry them. |

A failed request to Cloudflare never fails the join: that call goes without the relay, and the
server asks again a minute later (`/admin` shows the last error). `callstats` rows record which
kind of path each pair took (`cand=relay` when through TURN). With Jellyfin sign-in off relay
credentials are never handed out.

### Should calls go through the server? (the relay probe)

A call that went through this server, over the HTTPS address every setup already has, would need no
STUN and no relay at all. But that address carries only HTTP and WebSockets (true of a Cloudflare
Tunnel hostname and of Tailscale Serve), so sound and picture would ride TCP, where one lost packet
holds back everything behind it. A direct call rides UDP, which skips the lost packet and carries
on. On a clean link the difference is small; on a bad one it is a blip against a freeze.

Which of those your viewers' links are can be measured before anything is built on it. Tick
**Measure a relay through this server during calls** on `/admin`'s Calls page. While it is on, each caller's
page also sends voice-sized test packets (160 bytes every 20 ms, about 64 kbps each way) over a
WebSocket to this server (`/probe/ws`), which sends each straight back. Every 30 s the page sums
up how they came back, and the numbers ride its `callstats` rows beside the call's own:

| Field | Meaning |
| --- | --- |
| `relayP50`, `relayP95`, `relayP99`, `relayMax` | The round trip to this server and back, in ms: the typical packet, the worst 5%, the worst 1%, the worst one. |
| `relayGapMs` | The longest wait between two packets coming back. 20 is perfect; 1000 or more is a voice cutting out. |
| `relayLate` | Packets that took 150 ms longer than the typical one: a voice would have skipped them. |
| `relayLost`, `relayReopens` | Packets that never came back, and how often the socket went silent for 2 s and was opened again. |
| `relayN` | Packets that came back in those 30 s (1500 when none is missing). |

The **Relay probe** column of the Calls table on `/admin`'s Dashboard shows it per person (typical / worst 1%, and
any long gap) next to the direct call's round trip. A call between two people through the server
would take about one's `relayP50` plus the other's: compare that sum with the pair's `rttMs`, and
`relayP99` and `relayGapMs` with how the call felt that night. The probe changes nothing about the
call itself; leave it off when you aren't measuring.

## Security

- **Who a chat socket is comes from Jellyfin.** The hello carries the page's Jellyfin token; the server
  asks Jellyfin `/Users/Me` and pins that account to the socket, whatever name the hello claims. No
  token, a rejected one, or Jellyfin unreachable: the hello is refused. Verdicts are cached a minute by
  token hash; tokens are never logged or stored. People sharing a Jellyfin login are one identity.
- Jellyfin sign-in turned off (`"jellyfinAuth": false` in `config.json` on the server, never from
  `/admin`, which can only turn it back on) trusts the name each browser asserts instead: anyone can
  then pose as anyone (nickname, color, call slot). Only for a server that can't reach Jellyfin's
  API, on a private network.
- A token or secret kept in `/admin` goes only to the address it was saved with: a save that changes
  the ntfy server, or your own TURN server, needs it typed again (or cleared).
- `/admin` is for whoever Jellyfin calls an administrator. A browser signs in to it with the Jellyfin
  token it already holds for this site (the homepage's Quick Connect sign-in, which the sign-in
  page's **Use Quick Connect** also goes through), or with a name and password typed into `/admin`'s
  sign-in page (checked with Jellyfin's `/Users/AuthenticateByName`,
  then that session is signed out), so only ever over HTTPS. Either opens a session: a cookie
  (`HttpOnly`, `SameSite=Strict`, `Secure` on HTTPS, gone when the browser closes) whose id the
  server keeps only as a hash, in memory. A token's session lasts 15 minutes and the open page
  renews it with the token (each renewal under a new id), so an administrator role taken away in
  Jellyfin ends it within that time; a typed sign-in lasts until it is unused for 15 minutes, 12 hours at most. Signing out on
  the homepage ends it, and so does a server restart. The server stores no name, password or token.
  A script can send a Jellyfin administrator's name and password as HTTP Basic instead (no
  challenge is sent, so send it with the first request: `curl -u`). The page's writes also need
  `Content-Type: application/json` (a CSRF barrier).
- **Calls and your address.** A call is browser to browser, so the people you call can learn your
  public IP address (as in any peer-to-peer call), and each browser asks the STUN server in `/admin`
  for it. Sound and picture are encrypted end to end between the browsers; neither the STUN server
  nor this server can read them. To keep calls inside a tailnet or a LAN, empty the STUN list:
  browsers then offer only their own addresses, and no outside server is contacted.
- There is deliberately no moderation (no deleting messages, muting or clearing rooms): the trust
  model is a private group on a private network.

## More

- [`docs/development.md`](docs/development.md): setup, the pre-commit hook, every test layer and
  manual end-to-end check, and the file layout.
- [`docs/telemetry.md`](docs/telemetry.md): telemetry rows, server log lines, emote polling, and how
  party copies work on the server (conversion slot, copy cache, ntfy notices).
- `web/help.html`: the viewers' guide, served at `/help.html`.
