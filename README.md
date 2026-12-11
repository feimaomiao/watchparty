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
- **Calls** go browser to browser (WebRTC mesh), or through a LiveKit server when routed; the server
  only relays the setup.
- Everything (socket, files, config, admin) is on one origin. The overlay finds its base from the URL it
  was loaded from, so a sub-path works without configuration.

## Quickstart (Docker)

```bash
WATCHPARTY_ADMIN_PASSWORD=yourpassword docker compose up -d
```

The container binds port 8770. Put it behind a tailnet, VPN or reverse proxy, not on a public port
(see [Exposing it](#exposing-it-tailnet-reverse-proxy-cloudflare-tunnel)). Without
`WATCHPARTY_ADMIN_PASSWORD`, `/admin` returns 503.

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
| `WATCHPARTY_ADMIN_PASSWORD` | empty | Empty disables admin — `/admin` returns 503. |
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
| `WATCHPARTY_LIVEKIT_URL` | `http://127.0.0.1:7880` (compose: `http://host.docker.internal:7880`) | The LiveKit server calls can be routed through (`/admin` → Route calls through this server). Its signaling is proxied at `/sfu`. |
| `WATCHPARTY_LIVEKIT_KEY`, `WATCHPARTY_LIVEKIT_SECRET` | empty | LiveKit API key and secret; either empty = no routing, calls stay direct. |
| `WATCHPARTY_SFU_TOKEN_TTL` | `600` | Seconds a LiveKit join token lasts (join and reconnect only; LiveKit refreshes a connected client's token). |
| `WATCHPARTY_TURN_KEY_ID`, `WATCHPARTY_TURN_KEY_TOKEN` | empty | A Cloudflare Realtime TURN key and its API token: STUN/TURN for direct calls (see [Calls over the internet](#calls-over-the-internet)). Wins over the next two. |
| `WATCHPARTY_ICE_URLS` | empty | `stun:` / `turn:` / `turns:` URLs, comma-separated, for direct calls. Alone: STUN only. |
| `WATCHPARTY_TURN_SECRET` | empty | The shared secret of your own TURN server (coturn `static-auth-secret`), for the `turn:` URLs above. |
| `WATCHPARTY_TURN_TTL` | `86400` | Seconds a TURN credential lasts (at least 600). |
| `WATCHPARTY_CLIENT_IP_HEADER` | `X-Forwarded-For` | The header with the viewer's address (its last entry), for logs and `/live.json`. `CF-Connecting-IP` behind Cloudflare. |

## Wire it into Jellyfin

Needs Jellyfin 10.10+ with the **JavaScript-Injector** and **File Transformation** plugins.

1. Open `https://your-server/admin` and copy the **loader snippet**.
2. Jellyfin → Dashboard → JavaScript Injector: add an entry, paste it, set
   `RequiresAuthentication = false`, save.
3. Once, in your browser: DevTools → Application → Service Workers → **Unregister** Jellyfin's, then
   reload.

Paste the snippet as is: it's JavaScript. An HTML `<script src>` tag there is a syntax error that
silently breaks every injected script. Jellyfin's service worker caches the overlay, so viewers need
one hard reload after an update.

## Configure (`/admin`)

Changes apply live. The page (password-gated) sets:

- **Instance name**, **reaction emoji**, **history size** (messages kept per room).
- **7TV emote sets**: an ordered list of set ids (`global` for 7TV's own), first wins on a name
  clash; party rooms may pick their own in Edit room. **Refresh emotes** fetches now; the status line
  says whether the server reaches 7tv.io.
- **Jellyfin address for party rooms**: Jellyfin as viewers' browsers reach it. Rooms are off until
  it's set. Jellyfin must have **Quick Connect** on and allow cross-origin requests (its default).
- **Party room kept after everyone leaves** (default 240 minutes; named rooms stay until deleted).
- **Party copies** on or off for everyone (downloads ahead in party rooms).
- **Route calls through this server** (LiveKit; see [Calls over the internet](#calls-over-the-internet)).

## Exposing it (tailnet, reverse proxy, Cloudflare Tunnel)

Viewers' browsers need HTTPS to this server and, for party rooms, to Jellyfin. On a tailnet
(Tailscale Serve) everything works. Through a public proxy or tunnel, everything but calls works as
is:

| Part | Over a public tunnel |
| --- | --- |
| Chat, stickers, emotes, the overlay's files | Works. One WebSocket (`/ws`, pinged every 20 s) plus plain HTTPS. |
| Party rooms, homepage, Quick Connect | Works, if Jellyfin is public too: the room's browser talks to Jellyfin directly (the address in `/admin`). |
| Party copies, live audio, subtitles | Work (HTTPS; the server sends headers at once and streams). Check your tunnel's terms on video, below. |
| Calls through LiveKit | Work once LiveKit's media ports are open to the internet (below). Signaling goes through the tunnel (`/sfu` is a WebSocket); media can't, a tunnel only carries HTTP. |
| Calls (direct) | Need STUN/TURN set up (below); without it most pairs off a tailnet don't connect. They are also what a routed call falls back to. |
| Wire numbers on the dashboard | Tailscale only; leave `WATCHPARTY_NET_SAMPLER` off. |

- **Give it its own hostname.** The server's routes are at `/`, so a proxy serving a sub-path must strip
  the prefix (Tailscale Serve's `--set-path` does; Cloudflare Tunnel's path rules don't).
- **Keep `WATCHPARTY_JELLYFIN_AUTH=on` in public.** Then everything that acts or reads something
  private needs a Jellyfin sign-in; open to anyone are only the web files, the room page,
  `/config.json`, `/emotes.json`, `/healthz` and the write-only, rate-limited `/telemetry`. Wrong
  `/admin` passwords lock out the address they come from (taken from `WATCHPARTY_CLIENT_IP_HEADER`,
  so set that to a header your proxy sets itself).
- **Cloudflare Tunnel:** put Access (or any login) on `/admin` only, since on the whole hostname it
  breaks the overlay's cross-origin fetches. Set `WATCHPARTY_CLIENT_IP_HEADER=CF-Connecting-IP`. Turn
  Rocket Loader off and make sure the `.js` files aren't cached (`cf-cache-status` not `HIT`).
  Cloudflare's terms limit serving video through its CDN on Free/Pro/Business plans; party copies
  are multi-GB video, so turn **Party copies** off in `/admin` or read the terms first.

### Calls over the internet

A tunnel carries HTTP and WebSockets, not call media, so calls take their own path. Two pieces,
best used together:

**1. Through LiveKit on this server** (each person uploads once, whoever is in the call). LiveKit
runs beside watchparty (not in this repo: `brew install livekit`, its Docker image, or a binary);
watchparty proxies its signaling at `/sfu`, so the signaling port stays private, and only its media
ports face the internet. A minimal `livekit.yaml`:

```yaml
port: 7880 # signaling: watchparty's /sfu reaches it; keep it private
rtc:
  tcp_port: 7881 # media over TCP (networks that block UDP)
  udp_port: 7882 # media over UDP, one port for everyone
  use_external_ip: true # advertise the public address (found with STUN)
keys:
  APIyourkey: your-secret-at-least-32-characters-long
```

- On the router, forward **TCP 7881** and **UDP 7882** to the host. Behind CGNAT (no public IPv4
  of your own) this can't work: rely on the second piece.
- LiveKit checks the address STUN found by reaching itself on it, which fails on a router without
  NAT loopback: then set `rtc.node_ip` to your public address with `use_external_ip: false` (and
  keep it current if your ISP changes it), or see `skip_external_ip_validation` in LiveKit's
  sample config.
- Set `WATCHPARTY_LIVEKIT_URL` (default `http://127.0.0.1:7880`; Docker: `host.docker.internal`),
  `WATCHPARTY_LIVEKIT_KEY` and `_SECRET` to those keys, then tick **Route calls through this
  server** in `/admin`. Its status line says whether LiveKit answers.
- A viewer on a network that blocks both ports (some offices) needs LiveKit's own TURN over TLS
  (`turn:` in `livekit.yaml`): that wants a domain and certificate of its own on port 443, which a
  tunnel can't give it either. Otherwise their join fails and the room falls back to direct calls.

**2. STUN/TURN for direct calls.** A direct call is also the fallback whenever routing fails. Set
one of these, and the server hands each signed-in caller its ICE servers in the call join:

| Setup | Set | What callers get |
| --- | --- | --- |
| Cloudflare Realtime TURN | `WATCHPARTY_TURN_KEY_ID`, `WATCHPARTY_TURN_KEY_TOKEN` (a TURN key, created in the Cloudflare dashboard or its API) | STUN + TURN; the server asks Cloudflare for credentials per caller (cached while more than half their `WATCHPARTY_TURN_TTL` is left). Free for the first 1,000 GB relayed a month. |
| Your own TURN server (e.g. coturn with `use-auth-secret`) | `WATCHPARTY_ICE_URLS` (e.g. `stun:turn.example.com:3478,turn:turn.example.com:3478,turns:turn.example.com:5349`), `WATCHPARTY_TURN_SECRET` (its `static-auth-secret`) | STUN + TURN with REST credentials made here (`<expiry>:<user>`, HMAC-SHA1). |
| STUN only | `WATCHPARTY_ICE_URLS=stun:stun.cloudflare.com:3478` | Pairs connect through most home routers; two strict NATs still don't. |

A failed request to Cloudflare never fails the join: that call goes without TURN, and the server
asks again a minute later (`/admin` shows the last error). `callstats` rows record which kind of
path each pair took (`cand=relay` when through TURN). TURN relays rather than routes: in a direct
call each person still uploads once per other person.

## Security

- **Who a chat socket is comes from Jellyfin.** The hello carries the page's Jellyfin token; the server
  asks Jellyfin `/Users/Me` and pins that account to the socket, whatever name the hello claims. No
  token, a rejected one, or Jellyfin unreachable: the hello is refused. Verdicts are cached a minute by
  token hash; tokens are never logged or stored. People sharing a Jellyfin login are one identity.
- `WATCHPARTY_JELLYFIN_AUTH=off` trusts the name each browser asserts instead: anyone can then pose as
  anyone (nickname, color, call slot). Only for a server that can't reach Jellyfin's API, on a private
  network.
- `/admin` needs `WATCHPARTY_ADMIN_PASSWORD`; its writes also need `Content-Type: application/json`
  (a CSRF barrier).
- There is deliberately no moderation (no deleting messages, muting or clearing rooms): the trust
  model is a private group on a private network.

## More

- [`docs/development.md`](docs/development.md): setup, the pre-commit hook, every test layer and
  manual end-to-end check, and the file layout.
- [`docs/telemetry.md`](docs/telemetry.md): telemetry rows, server log lines, the admin dashboard
  widget, abr-lite, emote polling, and how party copies work on the server (conversion slot, copy
  cache, live audio, ntfy notices).
- `web/help.html`: the viewers' guide, served at `/help.html`.
