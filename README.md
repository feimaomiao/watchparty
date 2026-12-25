# watchparty

[![CI](https://github.com/feimaomiao/watchparty/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/feimaomiao/watchparty/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Image: ghcr.io/feimaomiao/watchparty](https://img.shields.io/badge/image-ghcr.io%2Ffeimaomiao%2Fwatchparty-2496ED?logo=docker&logoColor=white)](https://github.com/feimaomiao/watchparty/pkgs/container/watchparty)
[![Python 3.13](https://img.shields.io/badge/python-3.13-3776AB?logo=python&logoColor=white)](.python-version)
[![Jellyfin: tested on 10.10.0 to 12.4](https://img.shields.io/badge/Jellyfin-tested%20on%2010.10.0%20to%2012.4-00A4DC?logo=jellyfin&logoColor=white)](https://jellyfin.org)

Watch Jellyfin together. Jellyfin is the library, the streams and the sign-in; watchparty is a small
server beside it (Python, one port, JSON state, no database) with its own party rooms. Nothing is
installed into Jellyfin.

## What it looks like

![A room playing a movie: the picture with its subtitles, the call's cameras and the chat beside it](docs/screenshots/watching.jpg)

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/home.jpg" alt="The homepage: the room with people in it shown large with a Join button, and every room listed beside it"><br><b>The homepage</b>: who's in which room, and what they're watching.</td>
    <td width="50%" valign="top"><img src="docs/screenshots/lobby.jpg" alt="A room before it starts: the movie's title and description, who is here, and the room's movies and shows"><br><b>A room's lobby</b>: press play once everyone is here.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/downloads.jpg" alt="The room's Shows: which episodes and movies this browser has downloaded, and how much storage they use"><br><b>Downloads ahead</b>: what each browser already holds.</td>
    <td width="50%" valign="top"><img src="docs/screenshots/call.jpg" alt="A video call filling the screen, with the chat beside it"><br><b>Pure call</b>: the movie pauses and the call takes the screen.</td>
  </tr>
</table>

The films are open movies: [_Sintel_](https://durian.blender.org/) (© copyright Blender Foundation |
www.sintel.org, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)) and the three
[_Caminandes_](https://www.caminandes.com/) episodes, _Llama Drama_ (Caminandes, www.caminandes.com,
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)), _Gran Dillama_ (Blender Foundation,
www.caminandes.org, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)) and _Llamigos_
(Blender Institute, caminandes.com, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Their
posters and backgrounds here are frames from the films. The people on the call are stock photos from
[Unsplash](https://unsplash.com) and [Pexels](https://www.pexels.com), and the chat is staged
([how they're made](docs/screenshots/staging/README.md)).

## Features

- **Party rooms**: a synced player. Everyone can play, pause and seek; a start waits until every
  player is ready, and the room pauses for someone who drops.
- **Shows and movies**: a room holds shows (each starting where you choose) and movies; episodes move
  on by themselves, with Skip Intro / Recap / Credits where Jellyfin knows them.
- **Downloads ahead (party copies)**: each browser downloads what the room plays next, so a slow link
  doesn't stall the party. Movies come in parts. The server keeps a cache of converted copies.
- **Subtitles**: text, ASS and PGS; room-wide timing and (for text ones) look, and a check against the speech that offers a
  fix.
- **Chat**: reactions, replies, stickers, 7TV emotes (per room if you like), GIFs (each room's,
  each person's own for every room, and a [KLIPY](https://klipy.com) search if you set a key), mentions.
- **Colors**: each room picks its own accent and background, live for everyone in it; light or dark is each
  viewer's choice.
- **Voice and video call**: browser to browser (WebRTC), encrypted end to end, with voice isolation
  and the movie turned down while someone talks.
- **Who can join**: anyone signed in, or only the people you pick (hidden from everyone else).
- **Sign-in** with Jellyfin's Quick Connect; Played and Continue Watching stay right in Jellyfin.
- **`/admin`** for Jellyfin's administrators: every setting, applied as soon as it is saved.

The viewers' guide is on the server at `/help.html`.

## Quickstart (Docker)

```bash
git clone https://github.com/feimaomiao/watchparty.git
cd watchparty
docker compose pull
docker compose up -d
```

This runs the published image (`ghcr.io/feimaomiao/watchparty`, amd64 and arm64). To update, run the
last two commands again. To build it from this checkout instead: `docker compose up -d --build`.

You get `:latest`, the newest build of `main`, released or not. To choose what you run, put
`WATCHPARTY_VERSION` in `.env` and run the same two commands:

| `WATCHPARTY_VERSION=` | What you run |
| --- | --- |
| `latest` (the default) | The newest build of `main`. |
| `1.2` | The newest 1.2.x [release](https://github.com/feimaomiao/watchparty/releases). |
| `1.2.3` | That release, and nothing else. |
| `sha-<commit>` | One build of `main`. |

Then open <http://127.0.0.1:8770/admin>, sign in with a Jellyfin administrator's name and password,
and set the **Jellyfin address**: the one viewers open Jellyfin at from their own devices (Jellyfin
needs Quick Connect on). Rooms are off until it is set.

- Jellyfin must be 10.10.0 or newer. Tested on 10.10.0, 10.10.7, 10.11.11, 12.0 and 12.4. With 10.9 a
  room can get stuck after a jump to near the end of a video, and with 10.8 or older nobody can sign in.
- On a first start the server looks for Jellyfin only at `:8096` on its own host. If yours is
  elsewhere, before `docker compose up` put `WATCHPARTY_DATA=./data` in `.env` and
  `{"jellyfinServerUrl": "http://<jellyfin>:8096"}` in `data/config.json`.
- On Linux and in WSL a container can't reach a Jellyfin that listens on `127.0.0.1` only (or is
  published as `127.0.0.1:8096:8096`): let it listen on all interfaces, its default.
- On Windows, use Docker Desktop or Docker in WSL. WSL stops, and the server with it, soon after its
  last session closes: keep one open.
- Compose publishes port 8770 on the host's loopback only; put a proxy, tunnel or tailnet in front
  ([Self-hosting](#self-hosting)).
- State is the `watchparty-config` volume. In `.env`: `WATCHPARTY_DATA=./data` for a host directory
  (owned by uid 1000), `WATCHPARTY_VERSION` (above), `WATCHPARTY_HOST_PORT`, `TZ`.
- The server finds Jellyfin itself: at the Jellyfin address, else the same Jellyfin at
  `http://host.docker.internal:8096` or `http://127.0.0.1:8096`. Set **Address this server uses**
  in `/admin` only when it finds none.

## Self-hosting

Every setup needs the same thing: viewers' browsers reach this server **and Jellyfin** over HTTPS
(Jellyfin must allow cross-origin requests, its default). Calls need nothing more: no open ports, no
media server.

| Situation | What to do |
| --- | --- |
| **Friends on a tailnet** (simplest) | `tailscale serve --bg http://127.0.0.1:8770`, and Jellyfin on the tailnet over HTTPS too. Calls connect directly between tailnet members. |
| **Public, behind a reverse proxy** (Caddy, nginx…) | Give it its own hostname (routes are at `/`; a sub-path must be stripped). Pass WebSocket upgrades, and request bodies up to 8 MB (GIFs people add; nginx: `client_max_body_size 8m;`). Set **Viewer address header** to a header your proxy sets. A proxy on another host needs `"8770:8770"` in `docker-compose.yml`. |
| **Public, Cloudflare Tunnel** | As above, with **Viewer address header** = `CF-Connecting-IP`. Put Access on `/admin` only (paths `admin` and `admin/*`). Rocket Loader isn't needed: if a page misbehaves, turn it off first. Cloudflare's terms limit video on its CDN: read them first. With Jellyfin behind the tunnel too, the movies themselves go through Cloudflare; turning party copies off keeps only this server's copies out of it. |
| **LAN or tailnet only, nothing outside** | In `/admin`, empty **STUN servers** (Calls) and turn **7TV emotes** off (Chat); leave the KLIPY key, the relay and the ntfy notices unset. Then nothing outside is contacted. |
| **Callers on strict networks** (some offices, campuses, carriers) | Add a relay in `/admin` → Calls → **Relay (TURN)** ([below](#a-relay-for-strict-networks)). |
| **No Docker** | With [uv](https://docs.astral.sh/uv/) and [Node.js](https://nodejs.org/) 22.18 or newer (of 24, 24.2), which builds the pages: `uv sync --no-dev`, `npm install --omit=dev`, `npm run build`, then `uv run --no-dev watchparty_server.py --config <dir>/config.json` (`--host`, default `127.0.0.1`; `--port`, default `8770`). Run the first three again after every update (the server says so if its pages are old). The subtitle check also needs `ffmpeg` and `ffsubsync` on the `PATH`. Keep it running with your system's service manager (systemd, launchd, Windows Task Scheduler). On Windows keep `<dir>` inside your user folder: `config.json` holds secrets, and there the folder decides who can read it. |

### A relay for strict networks

Most callers connect directly. A pair with no direct path (both behind strict NATs, or UDP blocked)
needs a TURN relay; everyone else is unaffected. Set one in `/admin` → Calls → **Relay (TURN)**:

- **Cloudflare Realtime TURN**: a **Cloudflare TURN key ID** and **API token**. Nothing to host;
  billed per GB relayed.
- **Your own TURN server** (e.g. coturn with `use-auth-secret`): its addresses and **Its shared
  secret**. It needs its own ports open; a tunnel can't carry them.

**Always use the relay** sends every call through it, so callers never learn each other's addresses,
at the cost of the extra trip and the relay's bandwidth. It applies only while a relay is handed out
(set up, Jellyfin sign-in on, the Cloudflare request worked); otherwise calls connect directly. **Measure a relay through this server during
calls** only measures what a server-relayed call would feel like ([docs/telemetry.md](docs/telemetry.md)).

### GIF search

With a [KLIPY](https://klipy.com) app key in `/admin` → Chat → **GIF search**, people in a room can search
KLIPY for a GIF to post or stick on the movie. There is none until you set one, and none while Jellyfin sign-in is off.

- **Everyone who signs in here can read the key**: KLIPY wants each viewer's own browser to ask it, so the pages
  get it. Make one for this server alone. A new key here stops the old one being handed out; whoever has
  the old one can use it until you end it at KLIPY.
- A test key allows 100 searches an hour, everyone's together.
- Each room says how strict KLIPY's own rating should be (**Settings → This room**). It only filters searches.

What KLIPY sees is [below](#what-it-records-and-who-it-contacts).

## Settings

Everything is in `/admin`, kept in `config.json` beside the server's other files (`profiles.json`,
`history.json`, `telemetry.jsonl`, `watchparty.log`, `copies/`, `pictures/`, `gifs/`, `profile-gifs/`).
Secrets are write-only (pages in a room get the [KLIPY key](#gif-search)). Only these are set in
`config.json` by hand, read at start: `ffmpeg` (the subtitle check's ffmpeg; empty: no check) and
`jellyfinAuth` (see [Security](#security)). Every key and its default is documented in
[`watchparty/config.py`](watchparty/config.py).

**Locked out of `/admin`** (Jellyfin unreachable, or no administrator can sign in): stop the server,
set `"jellyfinAuth": false` and `"adminPassword": "<new one>"` in `config.json`, start it, sign in
with that password, fix Jellyfin, and turn Jellyfin sign-in back on. A Jellyfin reinstalled from
scratch is a new server: save its address again, or empty `"jellyfinId"`.

## Security

- Every chat socket and request that reads or changes anything private is checked with Jellyfin: the
  page's token decides who someone is. This server never logs or stores a token. The browser keeps its
  own, and some stream addresses it asks **Jellyfin** for carry it (`ApiKey=`), as in Jellyfin's own web
  player: if a proxy in front of Jellyfin logs whole addresses, leave the query out.
- `/admin` is for Jellyfin's administrators only: a session cookie from the browser's own Jellyfin
  sign-in, or a name and password checked with Jellyfin (scripts: HTTP Basic). Wrong tries lock out
  their address, told by **Viewer address header**: the proxy must set that header or add to it, and viewers
  must not be able to reach the port around the proxy, or a guesser can claim any address.
- `"jellyfinAuth": false` (only in `config.json`) trusts the name each browser claims: anyone can pose
  as anyone. Only for a private network with no Jellyfin to ask. Other sites' pages are refused the chat
  socket then, so a proxy must pass the `Host` header on (or set `X-Forwarded-Host`).
- Calls are browser to browser, so callers can learn each other's public IP address (unless **Always
  use the relay** is on and a relay is handed out). Neither this server nor the STUN/TURN server can read a call.
- Account pictures are shrunk in the browser to a small JPEG (the original, and any location in it, is
  never sent) and kept in `pictures/`. Anyone with a picture's long random address can open it without
  signing in.
- GIFs added to a room are kept in `gifs/` unchanged, any information inside the file included. Only people
  let into the room are told of them and can add one, but anyone with a GIF's long random address can open
  it without signing in. They are deleted when they are removed, or with their room.
- GIFs people keep for themselves are in `profile-gifs/`, unchanged too. The list goes to its owner alone, and
  only they can post or remove one; the rooms they post one in get its address, which opens as above. They are
  deleted when their owner removes them, or with a profile long unused (the server keeps the 500 last seen).
  A browser that has shown one may still hold a copy.
- There is no moderation: the trust model is a private group.

Found a hole? [SECURITY.md](SECURITY.md) says how to report it privately.

## What it records, and who it contacts

Nothing is sent to this project's authors. On your own server, beside `config.json`:

- `telemetry.jsonl` (5 MB, then one older file): how playback, downloads and calls went. Rows name the
  viewer, their device and IP address, and what they watched.
- `watchparty.log` (20 MB files, rotated): the same events, with each request's address (told by **Viewer
  address header**) and browser.
- `history.json` and `profiles.json`: each room's last messages and the list of its GIFs, with who added
  each; names, colors, pictures and the list of each person's own GIFs.

There is no switch for it yet: tell your viewers. [docs/telemetry.md](docs/telemetry.md) describes the rows.

With the default settings, viewers' browsers also contact Cloudflare's STUN server (in a call) and
7TV's image server (for emotes, as a room opens), which see their IP addresses; this server asks 7TV for the
emote sets.

With a KLIPY key set, browsers contact KLIPY too, and this server never does. KLIPY sees the words and the IP
address of whoever searches, and the IP address of everyone who is shown a GIF picked there, in the chat, its history
or as a sticker. It gets no name and no address of this server's pages.

## More

- [`docs/architecture.md`](docs/architecture.md): system topology, WebSocket/HTTP protocols, browser module contracts, and design notes.
- [`docs/development.md`](docs/development.md): running locally, tests, pre-commit hooks, CI, and file layout.
- [`docs/telemetry.md`](docs/telemetry.md): telemetry rows, log lines, party copies on the server.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): bug reports and pull requests.
- [`AGENTS.md`](AGENTS.md): coding rules and verification guide for contributors and coding agents.

## License

[MIT](LICENSE). The libraries and fonts vendored into `web/` keep their own licenses (Apache-2.0, MIT,
BSD, LGPL-2.1+, OFL-1.1 and others): see the `web/*-NOTICE.txt` files.
React and the other npm packages built into the pages have theirs in `packages-NOTICE.txt`, which the build makes and the
server serves. The Docker image also builds
FFmpeg (LGPL-2.1+) and installs ffsubsync (MIT) and its dependencies.

Not affiliated with Jellyfin or 7TV.
