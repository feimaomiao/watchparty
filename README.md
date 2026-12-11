# watchparty

Watch Jellyfin together: chat, stickers, 7TV emotes and a voice/video call beside the movie, either
over Jellyfin's own SyncPlay or in **party rooms**, watchparty's own synced player, where each
viewer's browser downloads what's next so a slow link doesn't stall the party. One small Python
(aiohttp) server on one port serves it all; state is JSON beside the config (no database).

**How to use it** is on the server itself, at `/help.html` (linked from the homepage and every room):
rooms, watching together, subtitles, downloads, chat and calls. This README is for whoever hosts it.

## How it works

- **On Jellyfin's pages**, a loader (JavaScript-Injector plugin, snippet from `/admin`) injects
  `chat-overlay.js`. It finds the page's SyncPlay group and opens a chat socket (`/ws`) for it.
- **Party rooms** are this server's own pages: the homepage at `/` and rooms at `/room/<id>`.
  Jellyfin is only the library and the sign-in (Quick Connect); the room's browser talks to Jellyfin
  directly.
- **Calls** go browser to browser (WebRTC); the server only introduces the callers. That is the one
  way a call connects, whatever the server sits behind, and a STUN server is built in, so there is
  nothing to install or open for them.
- Everything (socket, files, config, admin) is on one origin. The overlay finds its base from the URL it
  was loaded from, so a sub-path works without configuration.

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
click; otherwise the page asks you to sign in with Jellyfin. `WATCHPARTY_ADMIN_PASSWORD` is
only for a server run with `WATCHPARTY_JELLYFIN_AUTH=off`, where there is no Jellyfin to ask.

State lives in the `watchparty-config` named volume. For a host directory instead, put
`WATCHPARTY_DATA=./data` in `.env` and `mkdir data && chown 1000:1000 data` (the container runs as
uid 1000; not needed on Docker Desktop / OrbStack). Other compose-only settings in `.env`:
`WATCHPARTY_HOST_PORT` (default `8770`) and `TZ` (log timestamps). Jellyfin is expected at
`http://host.docker.internal:8096` (`WATCHPARTY_JELLYFIN_URL`).

**The dashboard's wire numbers (macOS + Tailscale, optional, off in Docker):** mount
`~/Library/Group Containers/<team>.io.tailscale.ipn.macos` read-only at `/tailscale` in a
`docker-compose.override.yml` and set `WATCHPARTY_NET_SAMPLER=on`. That directory is another app's
data: macOS will ask (or silently refuse) to let your Docker runtime read it, so grant it at the Mac.

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `WATCHPARTY_PORT` | `8770` | |
| `WATCHPARTY_HOST` | `127.0.0.1` | The Docker image sets `0.0.0.0`. |
| `WATCHPARTY_CONFIG` | `./config.json` next to the server script | The Docker image sets `/config/config.json`. |
| `WATCHPARTY_PROFILES` | `profiles.json` beside `WATCHPARTY_CONFIG` | Per-user nickname + color. The Docker image sets `/config/profiles.json`. |
| `WATCHPARTY_ADMIN_PASSWORD` | empty | Used only with `WATCHPARTY_JELLYFIN_AUTH=off`, where it is the way into `/admin` (empty then disables admin: `/admin` returns 503). Otherwise `/admin` is for Jellyfin's administrators and this is ignored (the server says so in its log at start). |
| `WATCHPARTY_EMOTE_POLL_SEC` | `1200` | Seconds between 7TV emote-set refreshes. |
| `WATCHPARTY_TELEMETRY` | `telemetry.jsonl` beside `WATCHPARTY_CONFIG` | Playback telemetry sink (stall / sample / net / play / copy / copyevent / copies / storage / page / jserror rows). |
| `WATCHPARTY_LOG` | `watchparty.log` beside `WATCHPARTY_CONFIG` | The server's log, also kept in this file (20 MB, 5 old ones kept) so a deploy, which recreates the container and `docker logs` with it, keeps it. Empty: `docker logs` only. |
| `WATCHPARTY_JELLYFIN_URL` | `http://127.0.0.1:8096` (compose: `http://host.docker.internal:8096`) | Where the server verifies Jellyfin tokens: who each chat socket is, and admins for `/live.json` (the dashboard widget). |
| `WATCHPARTY_JELLYFIN_AUTH` | `on` | `off` trusts the user name each browser asserts instead of verifying its Jellyfin sign-in (for a server that can't reach Jellyfin's API; see Security). |
| `WATCHPARTY_TAILSCALE_BIN` | macOS app CLI path | `tailscale` binary for the wire sampler; unset/absent = no wire numbers, everything else works. |
| `WATCHPARTY_NET_SAMPLER` | `on` (compose: `off`) | `off` disables the wire sampler entirely. |
| `WATCHPARTY_TS_PROOF_GLOB` | macOS Group Containers path (compose: `/tailscale/sameuserproof-*`) | Where to find Tailscale's LocalAPI `sameuserproof-<port>-<token>` file. |
| `WATCHPARTY_TS_LOCALAPI_HOST` | `127.0.0.1` (compose: `host.docker.internal`) | Host the LocalAPI is reached at from this process. |
| `WATCHPARTY_NTFY_URL` | empty | An [ntfy](https://ntfy.sh) server's base URL (e.g. `http://host.docker.internal:2586`) for party-copy notices; empty = none. |
| `WATCHPARTY_NTFY_TOKEN` | empty | Bearer token for that server (one allowed to publish to the topic). |
| `WATCHPARTY_NTFY_TOPIC` | `watchparty` | Topic the notices go to. |
| `WATCHPARTY_FFMPEG` | `ffmpeg` | ffmpeg for party copies' live audio (the Docker image includes it); not found (or `none`) = no live audio. |
| `WATCHPARTY_COPY_CACHE_GB` | `40` | Disk for the copy cache (converted party copies, kept in `copies/` beside the config, least recently read first). `0` = off: each viewer's tab fetches its own conversion from Jellyfin. |
| `WATCHPARTY_COPY_CACHE_DAYS` | `30` | A cached conversion nobody read for this long is deleted (`0` = only the size limit). |
| `WATCHPARTY_HISTORY` | `history.json` beside `WATCHPARTY_CONFIG` | Chat history and each party room's state, kept across restarts. |
| `WATCHPARTY_TURN_KEY_ID`, `WATCHPARTY_TURN_KEY_TOKEN` | empty | Optional: a Cloudflare Realtime TURN key and its API token, a relay for the networks where a call can't connect directly (see [A relay for strict networks](#a-relay-for-strict-networks-optional)). Wins over the next two. |
| `WATCHPARTY_ICE_URLS` | empty | Optional: `turn:` / `turns:` URLs of your own TURN server (and any more `stun:` ones), comma-separated. The STUN server every call uses is set in `/admin`, not here. |
| `WATCHPARTY_TURN_SECRET` | empty | The shared secret of your own TURN server (coturn `static-auth-secret`), for the `turn:` URLs above. |
| `WATCHPARTY_TURN_TTL` | `86400` | Seconds a TURN credential lasts (at least 600). |
| `WATCHPARTY_CLIENT_IP_HEADER` | `X-Forwarded-For` | The header with the viewer's address (its last entry), for logs and `/live.json`. `CF-Connecting-IP` behind Cloudflare. |

## Wire it into Jellyfin

Needs Jellyfin 10.10+ with the **JavaScript-Injector** and **File Transformation** plugins.

1. Open `https://your-server/admin`, sign in as a Jellyfin administrator, and on its **General** page
   copy the **loader snippet**.
2. Jellyfin → Dashboard → JavaScript Injector: add an entry, paste it, set
   `RequiresAuthentication = false`, save.
3. Once, in your browser: DevTools → Application → Service Workers → **Unregister** Jellyfin's, then
   reload.

Paste the snippet as is: it's JavaScript. An HTML `<script src>` tag there is a syntax error that
silently breaks every injected script. Jellyfin's service worker caches the overlay, so viewers need
one hard reload after an update.

## Configure (`/admin`)

The page has the permissions of Jellyfin's own dashboard: Jellyfin's administrators get in, and
nobody else. An administrator finds a **Server settings** link to it in the homepage's side panel
and at the bottom of the chat's Settings, and is in with that one click: the page uses the Jellyfin
sign-in the browser already has on this site. A browser without one gets a sign-in page like
Jellyfin's own: a Jellyfin administrator's name and password (the server checks them with Jellyfin
and does not keep them), or **Use Quick Connect** once party rooms have their Jellyfin address (on
a first setup they don't yet, so the first sign-in is by name and password). Changes apply live.

It is laid out like Jellyfin's own dashboard: a menu on the left, a page per subject. **Save** on any
page saves all of them; a dot in the menu marks a page with changes not saved yet, and a value the
server refuses is shown under its own field.

- **Dashboard**: what is set up (rooms on or off, party copies, emotes, how calls connect), and the
  **Calls** tables: who is in a call now and the calls so far.
- **General**: the **server name**, and the **loader snippet** for Jellyfin's own player
  ([Wire it into Jellyfin](#wire-it-into-jellyfin)).
- **Party rooms**:
  - **Jellyfin address**: Jellyfin as viewers' browsers reach it. Rooms are off until it's set.
    Jellyfin must have **Quick Connect** on and allow cross-origin requests (its default).
  - **Keep an empty room for** (default 240 minutes; named rooms stay until deleted).
  - **Allow party copies**: on or off for everyone (downloads ahead in party rooms).
- **Chat**:
  - **Reactions** (the emoji under each message) and **Messages kept per room**.
  - **7TV emotes**: an ordered list of set ids (`global` for 7TV's own), first wins on a name
    clash; party rooms may pick their own in Edit room. **Refresh emotes** fetches now; the status
    line says whether the server reaches 7tv.io.
- **Calls**:
  - **STUN servers**, one per line: how two callers' browsers find a way to each other. A public
    one is built in (`stun:stun.cloudflare.com:3478`); empty = none, and calls then connect on a
    tailnet or a LAN only.
  - **Measure a relay through this server during calls**: off by default; see
    [Should calls go through the server?](#should-calls-go-through-the-server-the-relay-probe)

## Exposing it (tailnet, reverse proxy, Cloudflare Tunnel)

Viewers' browsers need HTTPS to this server and, for party rooms, to Jellyfin. That is all the setup
there is, and it is the same whichever way you provide it: a tailnet (Tailscale Serve), a reverse
proxy, or a tunnel (Cloudflare Tunnel, ngrok and the like). Nothing else has to be opened, forwarded
or installed, for calls either:

| Part | How it travels |
| --- | --- |
| Chat, stickers, emotes, the overlay's files | One WebSocket (`/ws`, pinged every 20 s) plus plain HTTPS, through your proxy or tunnel. |
| Party rooms, homepage, Quick Connect | HTTPS. The room's browser also talks to Jellyfin directly (the address in `/admin`), so Jellyfin must be reachable the same way. |
| Party copies, live audio, subtitles | HTTPS (the server sends headers at once and streams). Check your tunnel's terms on video, below. |
| Calls | Signaling rides the chat WebSocket. Sound and picture go browser to browser, not through this server or your tunnel, so they work the same behind all of them (below). |
| Wire numbers on the dashboard | Tailscale only; leave `WATCHPARTY_NET_SAMPLER` off. |

- **Give it its own hostname.** The server's routes are at `/`, so a proxy serving a sub-path must strip
  the prefix (Tailscale Serve's `--set-path` does; Cloudflare Tunnel's path rules don't).
- **Keep `WATCHPARTY_JELLYFIN_AUTH=on` in public.** Then everything that acts or reads something
  private needs a Jellyfin sign-in; open to anyone are only the web files, the room page,
  `/config.json`, `/emotes.json`, `/healthz` and the write-only, rate-limited `/telemetry`.
- **`/admin` on a public hostname** is one more place where a Jellyfin password can be tried, as
  Jellyfin's own sign-in page is: each try is passed on to Jellyfin, so a limit on failed sign-ins
  set there counts it too. Wrong sign-ins also lock out the address they come from here (taken from
  `WATCHPARTY_CLIENT_IP_HEADER`, so set that to a header your proxy sets itself); someone already
  signed in is not turned away by such a lock.
- **Cloudflare Tunnel:** put Access (or any login) on `/admin` only, since on the whole hostname it
  breaks the overlay's cross-origin fetches. Set `WATCHPARTY_CLIENT_IP_HEADER=CF-Connecting-IP`. Turn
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
your group, set one of these; the server then hands each signed-in caller the relay's address and
short-lived credentials in the call join:

| Relay | Set | Notes |
| --- | --- | --- |
| Cloudflare Realtime TURN | `WATCHPARTY_TURN_KEY_ID`, `WATCHPARTY_TURN_KEY_TOKEN` (a TURN key, created in the Cloudflare dashboard or its API) | Nothing to host. The server asks Cloudflare for credentials per caller (cached while more than half their `WATCHPARTY_TURN_TTL` is left). Billed by the GB relayed; see Cloudflare's pricing for the free allowance. |
| Your own TURN server (e.g. coturn with `use-auth-secret`) | `WATCHPARTY_ICE_URLS` (e.g. `turn:turn.example.com:3478,turns:turn.example.com:5349`), `WATCHPARTY_TURN_SECRET` (its `static-auth-secret`) | REST credentials made here (`<expiry>:<user>`, HMAC-SHA1). It needs ports of its own open to the internet; a tunnel can't carry them. |

A failed request to Cloudflare never fails the join: that call goes without the relay, and the
server asks again a minute later (`/admin` shows the last error). `callstats` rows record which
kind of path each pair took (`cand=relay` when through TURN). With `WATCHPARTY_JELLYFIN_AUTH=off`
relay credentials are never handed out.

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
- `WATCHPARTY_JELLYFIN_AUTH=off` trusts the name each browser asserts instead: anyone can then pose as
  anyone (nickname, color, call slot). Only for a server that can't reach Jellyfin's API, on a private
  network.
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
- [`docs/telemetry.md`](docs/telemetry.md): telemetry rows, server log lines, the admin dashboard
  widget, abr-lite, emote polling, and how party copies work on the server (conversion slot, copy
  cache, live audio, ntfy notices).
- `web/help.html`: the viewers' guide, served at `/help.html`.
