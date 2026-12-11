# watchparty

A self-hostable, Twitch-style live text-chat overlay for Jellyfin SyncPlay. One small Python (aiohttp) server handles WebSocket connections, serves the overlay JS/CSS, exposes a `/config.json` endpoint, and provides a password-gated `/admin` page — all on one port. Chat rooms are per SyncPlay group (or per party room), keep the last N messages, and are saved to `history.json` beside the config (no database). Includes 7TV emote rendering and a picker, emoji reactions on messages, and unread-count cues on the chat button.

## How it works

```
Browser (Jellyfin web client)
  chat-overlay.js
    │
    ├─ GET  https://your-server/<base>/chat-overlay.js  ← loader drops this script tag
    ├─ GET  https://your-server/<base>/chat-overlay.css
    ├─ GET  https://your-server/<base>/config.json      ← instance config (name, …)
    ├─ GET  https://your-server/<base>/emotes.json      ← resolved 7TV emote map
    └─ WSS  https://your-server/<base>/ws               ← ephemeral chat, per SyncPlay group
```

The overlay is injected into the Jellyfin web client via the JavaScript-Injector plugin (or, on macOS, by patching the Jellyfin bundle directly). The loader snippet comes from `/admin`. Everything — WebSocket, assets, config, admin — is served from one origin on one port. `<base>` is auto-detected from the URL the overlay was loaded from (the origin, plus any sub-path you reverse-proxy under), so the overlay works whether you deploy at the root or under a sub-path like `/watchparty` without any extra configuration.

## Quickstart (Docker)

```bash
WATCHPARTY_ADMIN_PASSWORD=yourpassword docker compose up -d
```

The container binds port 8770. Expose it behind your reverse-proxy, VPN, or tailnet, not directly on a public port; see [Exposing it](#exposing-it-tailnet-reverse-proxy-cloudflare-tunnel) for what works where. Config persists in the `watchparty-config` Docker named volume — no manual `chown` needed.

Admin is disabled (the `/admin` route returns 503) unless `WATCHPARTY_ADMIN_PASSWORD` is set.

> **Prefer a host directory?** Put `WATCHPARTY_DATA=./data` in a `.env` beside `docker-compose.yml` (no compose edit needed), create the directory, and set ownership before starting:
> ```bash
> mkdir data && chown 1000:1000 data
> ```
> (The container runs as uid 1000. On Docker Desktop / OrbStack for macOS the bind mount is writable without the `chown`.)

Compose-only settings (put them in `.env`): `WATCHPARTY_DATA` (state volume or host dir), `WATCHPARTY_HOST_PORT` (loopback port on the host, default `8770`), `TZ` (log timestamps, default `UTC`). Jellyfin is expected on the Docker host at `http://host.docker.internal:8096`; override with `WATCHPARTY_JELLYFIN_URL`.

### Docker on macOS: the wire sampler (optional)

The per-peer "wire" numbers on the dashboard widget come from the macOS Tailscale app's LocalAPI, whose port + token live only in the *filename* of `~/Library/Group Containers/<team>.io.tailscale.ipn.macos/sameuserproof-<port>-<token>` (rewritten on every Tailscale restart). The container reaches the LocalAPI at `host.docker.internal`, but it has to see that file. It is therefore **off by default** in the container. To enable it, mount the directory read-only and turn it on:

```yaml
# docker-compose.override.yml
services:
  watchparty:
    volumes:
      - "${HOME}/Library/Group Containers/<team>.io.tailscale.ipn.macos:/tailscale:ro"
```
and `WATCHPARTY_NET_SAMPLER=on` in `.env`. ⚠️ That directory is another app's data. macOS privacy (TCC) will prompt to allow your Docker runtime to access it, or deny access silently. Grant that deliberately, at the Mac, before enabling this on a headless host.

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

Requires Jellyfin 10.10+ or 10.11 with the **JavaScript-Injector** and **File Transformation** plugins installed (available in the official Jellyfin plugin catalogue).

1. Open `https://your-server/admin` (you will be prompted for the admin password).
2. Copy the generated **loader snippet** from the admin page.
3. In Jellyfin → Dashboard → JavaScript Injector, add a new entry, paste the loader snippet, set `RequiresAuthentication = false`, and save.
4. In your browser, open DevTools → Application → Service Workers → **Unregister** the Jellyfin service worker, then reload the Jellyfin page. (Only needed once after installing; the service worker will re-register normally.)

**Gotcha:** JavaScript-Injector runs each entry *as JavaScript* — it injects them as a `<script src>` bundle, not as HTML. The entry from `/admin` is already the correct JS loader. Do **not** paste an HTML `<script src="…">` tag — that is a JavaScript syntax error and silently breaks the entire injector bundle (nothing loads, no visible error).

## Configure

The `/admin` page (password-gated) lets you change:

- **Instance name** — shown in the chat panel header
- **Reaction emoji** — the set of emoji available for one-click reactions
- **7TV emote sets** — an ordered list of 7TV emote-set IDs (one per line in the admin page);
  on a name conflict the set higher in the list wins. Use `global` for the built-in 7TV set.
  This is the default: SyncPlay chats use it, and so does every party room that hasn't picked
  its own sets in **Edit room** (up to 5 set ids or `7tv.app/emote-sets/…` links, in place of
  the default; anyone in the room can change them). The server fetches at most 40 room-only sets
  in all. The whole feature can be toggled on or off (off turns rooms' own sets off too). Zero-width (overlay) 7TV emotes now render
  stacked on the preceding emote. Emotes render at retina resolution on 2x displays (each
  image ships a `srcset` with 1x and 2x variants).
- **History size** — how many messages to buffer per room

Changes apply live; no server restart needed. Reaction-set changes reach clients the next time
they join a room. Emote sets are resolved **on the server**: it fetches each configured 7TV set, merges them
in order (first set wins on a name conflict), and serves the result at `/emotes.json`. A
background poll refreshes every 20 minutes (`WATCHPARTY_EMOTE_POLL_SEC`), and when the
resolved map actually changes the server bumps `emoteRev` and pushes a small
`{"type":"emotes","rev":N}` frame to every connected client, which re-fetches the map.
A party room with its own sets gets its own map at `/emotes.json?room=<id>` (falling back to the
default until its sets resolve) and its own rev, and is told only when its map changes.
**New emotes therefore appear without a page reload**, and viewers see a notice naming
what was added or removed (up to 6 names per side, then `(+N more)`). That notice stays
silent until the client already has a non-empty map, so it never fires on a client's own
first load, nor when the map goes from empty to populated after a cold start or a 7TV
outage — only on a genuine change to an established map.

The admin page's **Refresh emotes** button polls immediately instead of waiting for the
timer, and reports whether anything changed. Saving any change to the 7TV set list — adding,
reordering, removing a set, or toggling the feature on/off — also refetches at once. The
admin page shows an emote status line (count, age, last error) — useful for confirming the
server can reach 7tv.io. Browsers no longer contact 7TV or cache emote maps themselves; if
one set fails to fetch, the server keeps serving that set's last known-good contents rather
than blanking it.

## Usage

The chat button appears on the right edge of the Jellyfin window when you are in a SyncPlay group, and disappears when you leave. It goes by the page you're on, not just your account: another device or browser signed in as you (or a shared login), or a tab opened after you joined, gets no chat button, chat or call unless it joins the group itself. A reloaded tab keeps its group. Jellyfin drops a page from its SyncPlay group whenever that page's connection to Jellyfin closes (a network blip, or a reload), and its web client never rejoins; the overlay puts the page back: it reopens the connection, checks the group is still there and the page really is out, joins, and gets the server the Ready it waits for. Everyone pauses until that viewer's player is ready again (seconds on a direct stream, 10-30 s when a transcode has to restart) instead of one viewer playing on out of sync. A deliberate **Leave group** is never undone. Each rejoin is reported to `/telemetry` as a `syncplay` row (logged as `telemetry syncplay ...`). When the overlay can't tell (it loaded after Jellyfin's socket opened, or the Jellyfin web client no longer reports SyncPlay messages), it falls back to the account. While the panel is open the video, controls, and page content shrink to sit side-by-side with the chat (nothing is covered; player controls stay clickable). Hover a message to react. Use the emote picker button to browse 7TV emotes and the built-in emoticons. Unread messages are counted on the button badge when the panel is closed.

Each message is stamped with your local time at the moment it was sent; hover the timestamp to see the season/episode (e.g. `S01E05 · The Reveal`) when playing a series. Type `/nickname <name>` to set a display name separate from your Jellyfin account (`/nickname` with no argument resets it); it is display-only and, like `/color` below, stored on the server rather than per-browser. When the emote autocomplete dropdown is open, press **Tab** to accept the highlighted emote and **Enter** to send.

- **Room roster** — hover the "N here" indicator at the top of the chat to see who's in the room
  (by nickname, falling back to Jellyfin username).
- **`/color <name|hex>`** — set your own message color, e.g. `/color teal` or `/color #ff7799`.
  Nicknames and colors are stored **on the server**, keyed on your Jellyfin account, so they
  follow you to another browser or device and survive a server restart. Very dark colors are
  automatically lightened so they stay readable — the chat confirms the color the server
  actually stored. Type `/color` with no argument to reset to the default.
- **Replies** — hover a message and press `↩` to reply to it. The message you are answering
  appears as a chip above the input (`×` or Escape cancels), and your reply renders with a
  one-line quote of it; click the quote to jump to the original. The quote is captured when
  you send, so it still reads correctly long after the original has scrolled out of the
  room's history. Replying to someone pings them the way naming them does.
- **Local-time timestamps** — each message shows your local clock time; hover the timestamp to
  see the season/episode (e.g. `S01E05 · The Reveal`).
- **Typing indicator** — a line above the input shows when others are composing a message.
- **`/help`** — lists the available chat commands.
- **Notices** — what happens in the party pops up as a black notice at the bottom of the
  screen for 5 s (like the party copies' "Downloading ahead"), not as a chat line: who paused,
  resumed or jumped, renamed the room or synced the subtitles, call and pure-call events,
  photos, a SyncPlay rejoin, emote changes. Up to 4 stack. Replies to you (`/help`, nickname,
  color, "not connected", sign-in trouble, the reload offer after an update) stay in the chat.
- **Playback notices** ("paused at 12:35", "resumed at …", "jumped to …") appear when the
  video pauses, resumes, or seeks. These are
  generated client-side from your own `<video>` element and are never sent to other viewers.
  They are deliberately hard to spam: repeated events of the same kind fold into the notice
  already on screen (scrubbing the timeline shows **one** "jumped to …" that keeps updating
  rather than one per settle), and a pause that is undone within ~1.2s is treated as
  churn and never announced at all — SyncPlay corrections and buffering pause and resume
  constantly, and none of that is worth narrating.
- **Mentions** — a message containing your Jellyfin username or your `/nickname` highlights
  the row and tints the word. Matching is word-boundary aware, so "malice" does not ping Alice.
- **Message grouping** — consecutive messages from one person within 5 minutes drop the
  repeated name; hover a follow-up to see its timestamp. A changed nickname breaks the block,
  and so does a reply, which always shows its author above its quote.
- **New-messages divider** — a rule marks where you left off when the panel was closed. It
  clears once you close the panel again or send something.
- **Clickable links** — `http(s)` URLs become links (new tab, `noopener`). Only `http`/`https`
  is ever linkified, and links are built as DOM nodes, never as HTML.
- **Recently-used emotes** — the picker keeps a "Recent" row of your last 16 picks, stored
  per-browser.
- **Emoticons** — classic text emoticons render as emoji: `:)` `:(` `:D` `;)` `:P` `:O` `:/`
  `:|` `<3` `</3` `B)` `D:` `>:(` `:'(` `xD` `o_O` and the `:-)` / `=)` variants. Matching is
  whole-word and case-sensitive, so `2<3` stays arithmetic, `x:)y` stays literal, and `:P`
  and `:p` are separate keys. The **emote map wins**: if a configured 7TV set contains an
  emote literally named `:)`, that image renders instead — which is how the set's own `:3`
  and `>:3` emotes keep their artwork, and how any emoticon can be re-pointed at a real
  emote. Typing a bare `:` `;` `<` `>` `=` opens the autocomplete on the matching emoticons
  (**Tab** accepts); they also have their own section in the picker.
- **Jumbo emotes** — a message that is nothing but emotes (up to 6) renders them at ~2x.
  Emoticons count, so a bare `<3` is jumbo too.
- If the chat is disconnected when you press Enter, a "— not connected; message not sent —"
  system line appears and your typed text is left in the input so you can retry.
- In the emote picker, pressing **Enter** inserts the first match and closes the picker —
  following the grid's own order, so a matching emoticon (shown above "All emotes") wins.

Typing in the chat box does not trigger Jellyfin keyboard shortcuts (space/m/f/arrows are isolated).

**Subtitle offset up to ±5 minutes.** Jellyfin's own *Subtitle offset* (player ⚙ → Subtitle offset)
stops at ±30 s, typed values included; the overlay widens its range to ±300 s (`SUB_OFFSET_MAX` in
`web/chat-overlay.js`), for subtitles made for a cut with a different intro. Dragging gets coarser;
typing a value (then Enter) is still exact to 0.1 s.

## Voice and video call

An opt-in call among the people in a SyncPlay group, inside the chat panel.

- **Joining:** the header's **Call** button. When a call is live, it turns amber and shows the
  count (`Join · 2`). There's no participant limit: who can be in the room decides who can call. Everyone in the
  room gets a notice when someone starts the call, joins it or leaves it (no chat line, no sound;
  a leave is announced 10 s later, and not at all for someone whose connection drops and comes
  straight back). Joining asks for the microphone (required, see below) and starts
  voice-only; the camera is a separate button.
- **Layout:** while anyone's camera is on, video takes the **top half** of the panel, docked or
  popped out.
  - Tiles are stacked at 2 cameras, 2×2 at 3–4, and two scrolling columns from 5.
  - Your own camera is a small mirrored inset; voice-only people are name chips with a
    speaking dot.
  - Every tile has a picture-in-picture button for watching a camera over a full-screen movie.
  - The ⌃ button hides the video.
- **Quality:** ⚙ sets what you **send** and the most you'll **receive**, for video (Off / 360p /
  540p / 720p / 1080p) and audio (24 / 32 / 64 kbps). Settings are stored per device. 720p is
  the most you receive unless you're in pure call.
- **Pure call** (the dock's ⛶, or ⚙ → Video during a call): the call takes the main screen,
  where the movie plays, and can go up to **1080p**. It's the whole call's mode: when anyone
  switches it, **everyone in the call switches**, and everyone gets a notice saying who did.
  It stays on until someone turns it off, or the call empties. Switching it on while something
  plays pauses the group's playback (SyncPlay); switching it off never resumes it. Cameras follow your Speaker / Everyone view, you're an inset in the corner,
  and voice-only people show as name cards. The 1080p tier is 3.5 Mbps, the least that held
  1080 lines in testing, and each sender's camera goes to 1080p only while someone is shown it
  that big. Calls routed through LiveKit stay at 720p for now.
- **Call photos** (⚙ → Call photos, **off by default**): like FaceTime photos. When *everyone*
  in the call has it on, each camera gets a 📸 button. The photo is taken by the other person's
  browser, from their camera at its **maximum resolution** (up to 4K, at the stream's aspect
  ratio), not from the video you receive. It's saved to your Downloads. The subject always sees
  a pop-up with the photo that was taken. Photos pass through the server and are never stored.
  - Each link runs at the lowest of the sender's upload cap, the receiver's download cap, and
    automatic adaptation.
  - Adaptation watches **the movie's own buffer** (from `stall-telemetry.js`). When the movie
    starts draining, the camera sheds first, then audio down to a 24 kbps floor. The call gives
    way before `abr-lite` has to lower the movie's quality. It never pauses, seeks or changes
    the movie.
- **Per-person volume** (⚙ → People, only for you): 0–200% and a mute per person, remembered by
  name. Up to 100% it's the voice's own audio element. Past that, the voice goes through a gain and
  a soft clipper, which is exactly linear below about -4 dBFS and only rounds the loudest peaks, on
  your chosen speaker. After a reload, the call rejoins without a click, so a boosted voice plays
  at 100% until your next click anywhere. On speakers, headphones are still the advice: echo
  cancellation hasn't been measured with a boosted voice.
- **Echo:** use headphones. Browser echo cancellation removes the other callers' voices, but
  measurably **not** the movie's audio, so on speakers the movie leaks into your mic. The
  *Headphones* option turns echo cancellation off for cleaner sound.
- **How it connects:**
  - Media goes **browser to browser** (a WebRTC mesh, one connection per pair), never through
    the server. The server only introduces peers and relays their setup messages over the chat
    socket.
  - Once a pair is connected, later renegotiation uses the pair's own data channel, so a server
    restart doesn't drop a call in progress.
  - By default there's no STUN or TURN: peers must reach each other directly. A tailnet
    (Tailscale) works out of the box. Across the open internet, set up STUN/TURN
    (`WATCHPARTY_TURN_*` / `WATCHPARTY_ICE_URLS`): the server then hands each signed-in caller
    its servers and short-lived TURN credentials when they join (see
    [Calls over the internet](#calls-over-the-internet)).
  - **Routed through LiveKit** (`/admin` → Route calls through this server, with
    `WATCHPARTY_LIVEKIT_*` set): each person uploads once to a LiveKit server on the host instead
    of once per peer. Its signaling goes through this server (`/sfu`); its media goes straight to
    LiveKit's own ports, so those must be reachable too. Any trouble falls back to direct calls.
  - Joining requires mic permission because without it the browser hides its own addresses,
    and two such browsers can't connect.
  - Recovery is automatic: a lost pair is rebuilt, a stalled setup retried, and a chat-socket
    reconnect keeps the call.
- **Scale:** each person uploads one stream per other person, so upload bandwidth (not CPU)
  limits a mesh. At 720p, 5 people means about 4.8 Mbps up each, and adaptation lowers
  individual links before that bites.
- Browser only; the native Jellyfin apps run no injected script. Switching SyncPlay group ends
  your call.

## Party rooms (in progress)

A watch page of watchparty's own, at `https://your-server/room/<id>`: its own player and its own
sync, with Jellyfin only as the library and the sign-in. No SyncPlay and no jellyfin-web player.
Design and spike results: `git show 9272cfa:docs/superpowers/specs/2026-10-30-watchparty-party-room-design.md`.

- **Setup:** in `/admin`, set **Jellyfin address for party rooms** to Jellyfin as viewers' browsers
  reach it (e.g. `https://jellyfin.example.ts.net`). Jellyfin must allow cross-origin requests (it
  sends `Access-Control-Allow-Origin: *` by default) and have **Quick Connect** on.
- **Signing in:** once per browser, with Quick Connect: the room shows a code, you enter it in
  Jellyfin (your profile → Quick Connect). The room gets its own device in Jellyfin (Dashboard →
  Devices), and **Sign out** ends it.
- **The homepage** (`https://your-server/`, after the same Quick Connect sign-in): **Join a room** lists
  every room on the server (anyone signed in sees them all): its name, who's in it and what's on, and
  its shows; or paste a room link. **Create a room**: a name, the shows, and for each where it starts
  (season and episode; the default is your Jellyfin Next Up), and movies, for each how much of it your
  browser downloads (*In parts* or *Whole movie*, below). A **named room stays until someone
  deletes it**; an unnamed one (Watch together's) goes once it has been empty for *Party room kept
  after everyone leaves*.
- **Who can join** (Create a room, and Edit room for its creator): *Anyone signed in*, or *Only these
  people*, ticked from Jellyfin's accounts (the full list needs a Jellyfin admin's sign-in; otherwise the
  users on Jellyfin's sign-in screen) or typed in. An invite-only room (🔒) is hidden from everyone else's
  homepage, its link tells them it's invite-only and whom to ask, and someone taken off the list is let
  go at once. Only its creator changes the list, takes the name off or deletes the room; a room needs a
  name to keep one. A room someone opened by link (Watch together's) is the first comer's. Past 100
  named rooms on the server, a name isn't saved until one is deleted.
- **In a room**, **Edit room** opens the same form: rename it (or take the name off), change the shows,
  their order and where each starts, or **Delete room** (everyone in it goes back to the homepage).
  **← Home page** goes back to the homepage. While something is on, the link is **← Room** and goes to
  the room's home: the room's shows, with the one that's on featured and **Switch the room to this**
  on the others, while the picture plays on in a small window (click it, **Back to …**, or Esc to
  return). There it is **← Home page** again.
- **A room's settings** (Create a room and Edit room; anyone in the room can change them):
  **Pause when someone drops** (on by default, see below), and **Lower the movie while your partner
  talks**, on or off, by how much (3 to 30 dB, 12 by default).
- **No settings are shared between rooms.** Those above are the room's, on the server. Your own for a
  room are kept by this browser for that room only (`wp_room_set:<id>`): the Shows panel's (Episodes
  ahead, Also while streaming, each movie's In parts / Whole movie), the Copies
  dialog's Quality and When I have a copy, the stream quality, and each show's sound and subtitles.
  Streaming only is per user per room, on the server. A new room starts with the defaults; a room
  from before this (2026-11-24) starts with what this browser had for all of them. What belongs to the
  browser stays the browser's: the sign-in, the volume, Storage for copies (every room's
  together), where copies are saved, when watched ones go,
  and the copies themselves (a movie downloaded in one room plays in another).
- **Starting something:** **Watch together** on a movie's, episode's, series' or season's page in Jellyfin
  (next to Play; a series opens its Next Up episode) opens a new room for it; ▶ on one of the room's
  shows (**Shows** in its header); or search in the room. **Copy link** shares the room. Everyone in the room controls play, pause and seek.
  A start waits until every player is ready, and everyone starts from the same instant. If someone
  buffers, the room waits for them. A player that can't load the item gets a minute (counted only while
  its tab is looked at), loads it once more, and then gives up with **Retry**, so the room isn't held by a
  page stuck on *Loading…*. A player the browser paused by itself, while the room plays, plays on again.
  Episodes move on to the next one by themselves.
- **Skip and up next:** where Jellyfin has media segments for an item (from an intro-skipper plugin, say),
  **Skip Intro**, **Skip Recap** and **Skip Credits** appear over the picture (`s`), on everyone's screen
  and for the whole room when pressed. With something queued, a countdown starts when the credits do
  (without segments, 15 s before the end): after 15 s the room moves on. **Play now** goes at once;
  **Cancel** (`c`) means stop after this one, and the room then waits at the end with **Play next**
  (▶ and Space do the same; **Play again** starts it over). A Cancel is for that one ending: seeking back
  before it makes the room move on again next time. **Play again** left by everyone within 2 minutes
  doesn't count: the room moves on to the next one, paused at its start. A pause
  or a stall freezes the count. Either viewer can do any of it. An episode the room moved on from counts
  as watched in Jellyfin, wherever the credits were.
- **When someone drops** (their last tab closes, or their connection dies: a silent one is noticed
  within about 9 s), the room stops where it had reached and the stage says who dropped. A connection
  that dies without a goodbye while the room plays gets 30 s first: the room plays on, and the page
  that comes back says where its player is. If they are still on the room's clock (a downloaded
  copy plays on without a connection), nothing stopped for anyone. If they are behind, everyone lines
  up again where they are (never before where their connection last answered). Only once the 30 s
  are up does the room stop. A reload or a closed tab stops it at once. The page
  checks its own connection as well: one that has gone dead without a word is given up after about
  15 s and a new one opened, so that viewer comes back by themselves. It waits for
  as long as it takes: when they're back, everyone lines up and it plays on, or anyone can press
  **Keep watching** (or ▶); seeking moves the place but keeps the wait. A reload counts too, and so does simply closing the tab. A page that
  comes back from a reload (or was opened from a link) may not start sound until it's clicked in, unless the
  browser already trusts the site: the room waits for that click too, the page says *Click anywhere to
  join*, and everyone else reads who it's waiting for. A player that gave
  up on the item doesn't hold the room. **Pause when someone drops** turns this off.
- **Subtitles** are drawn by the page: text, ASS/SSA (with the file's own fonts, via libass) and PGS
  (via libpgs); DVD subtitles are burned in by Jellyfin. The subtitle offset (− / +, ±0.1 s and ±0.5 s;
  + shows them earlier) is the room's, for everyone. Sound, subtitle track, quality and volume
  (0–150 %, ↑ / ↓) are each viewer's own (remembered per show; volume per browser). The bar holds
  volume (the speaker button or **m** mutes) and **CC** (subtitles off, and back on to the track you
  had); sound and subtitle tracks, subtitle timing and quality are under the tune button.
- **The movie drops while your partner talks** in a call: 12 dB by default, within about 0.1 s of them
  starting, back up about a second after they stop. It's on the room, not the viewer: Edit room turns it
  off or changes the amount (3–30 dB), for everyone in it. Your own voice never lowers it, nor does
  anyone you've muted, set to volume 0, or who has their mic off. The volume slider doesn't move, and
  your own volume stays what it was. Only the party room does this; the call report's `duckPct` says
  what share of the call's time the movie was lowered.
- **Subtitles against the sound:** 20 s into a text or ASS subtitle, while the room plays, the server
  lines it up with the speech in the sound track that viewer picked (ffsubsync, in the Docker image;
  `subsync.py`, ~20–40 s, one at a time, kept per episode, subtitle and track). The timing row then
  says what it found, e.g. *2.3 s late for this sound* · **Apply**, and a fix worth making also shows
  as a chip in the bar (its × leaves just a dot on the tune button); nothing
  moves until someone applies it, for the whole room, and **Undo** puts it back. A plain shift sets the
  room's offset; a subtitle that drifts (a different frame rate) is played for everyone from a synced
  copy of it. ffsubsync's answers aren't always right (the library sweep confirmed ~40 % of its shifts),
  and an answer at its ±60 s limit is refused.
- **ASS subtitles load once, compressed:** the room fetches an ASS track from `/subs/…` (Jellyfin's
  own, through the server with the viewer's token, gzipped: a fansub's 17 MB of karaoke comes down as
  ~2 MB) and keeps the last few in the page, so a reload or track change doesn't fetch it again.
- An empty room keeps its place, chat and shows for **Party room kept after everyone leaves** (`/admin`,
  default 240 minutes); a deploy mid-party keeps it too. Playback is reported to Jellyfin, so
  Continue Watching and Played stay right.
- **Chat, calls and stickers** are the overlay's own, in the room (it loads there in "room mode"). The
  chat also gets a line for each thing someone does ("⏸ Bob paused at 12:34", "🎬 Next up: …").
  Pure call's pause goes through the room, so it pauses everyone.
- **The room's shows** (**Shows** in the room's header): a list of shows everyone in the room downloads
  ahead. **+ Show** on a show in the search adds it from your Jellyfin Next Up (on an episode: starting
  there); after that the room moves each show on as you watch it together, and ◀ ▶ / ↺ (your Next Up) set
  it by hand. Each browser downloads the next *Episodes ahead* (default 2) of every show, one round at a
  time so each show's next episode comes first, whenever it isn't streaming (paused, nothing on, or
  playing a copy). With **Also while streaming, when it can spare it** (in the Shows panel; on by
  default) it also downloads alongside a stream, judged by the stream's own buffer: at full speed once
  the stream holds the rest of the episode, paced before that while it's well ahead (the room keeps a
  600 s stream buffer, like jellyfin-web with the deep-buffer patch). A download under way shows in the
  control bar ("↓ S1E4 37%", "(alongside)"; click it for the Shows panel). ✓ / % per episode is this browser's copy. **Download now** starts the next episode in the list that isn't downloaded here, at once and as if picked by hand: no 15 s wait, and streaming doesn't pause it (pressed while one is downloading ahead, that one keeps going at full speed). Nothing else holds it back: episodes you deleted here come down again (and downloading ahead fetches the rest of the list once more); with Streaming only on, the button first asks "Turn off Streaming only and download?" and a second click turns it off for you in this room; and if someone else is converting on the server, it waits and starts by itself. **▶** plays a show's next episode for the
  room, and anyone with the whole copy plays it from disk ("· your copy"). A show moves on when the room
  plays one of its episodes to the end, starts another of its episodes, or leaves an episode past 90% for
  something else (another show, a movie, nothing), as Jellyfin marks it played. These are party copies
  (local-copy.js, in the room): the same settings, the server's conversion slot and copy cache, and
  watched episodes are cleaned up the same way; copies made through Jellyfin's page aren't visible here.
- **Movies, in pieces** (spec `git show 9272cfa:docs/superpowers/specs/2026-11-02-watchparty-movie-chunks-design.md`): a
  movie played in a room, or listed with **+ Movie** (search, or Edit room), doesn't wait for a whole
  copy. Its conversion (the server's copy cache) comes down in 32 MiB parts, each in its own file, as
  many ahead of where the room is as this browser's **Storage for copies** leaves (Shows panel or the
  Copies dialog; 10 GB by default, each person's own, for all rooms together): a burst while the link allows, then nothing until
  a quarter of it has played, so the link is the call's. In a call a burst is paced to half of what the
  link brings (measured from the parts themselves, quick to fall when the link turns bad), unless the
  movie has under 2 minutes here. Parts more than 2 minutes behind the room are
  deleted. A seek plays at once (a fragment not here comes from the server's cache) and the window moves
  there. A listed movie's first window downloads ahead whenever the page is quiet, after any episode
  that's queued or listed: an episode that comes due stops the movie's fill once the server holds the
  whole conversion, and the fill picks up where it was. The title reads
  "· your copy (in pieces)", and the Shows panel lists how far ahead each person holds it. Only Jellyfin
  *conversions* come in pieces, only in party rooms, and a room past what the server has converted so
  far streams instead. A listed movie the browser plays as is can't be cut: its original downloads
  whole, if it fits **Storage for copies**, and streams until then.
- **Whole movie** (per movie: Create a room, Edit room, or the Shows panel; each person's own, for that
  room): all of it downloads and stays, instead of as much as fits ahead of the room. It's the same
  parts, so it plays from what's here while the rest comes, from where the room is first and what's
  behind it last; nothing is dropped. Once every part is in, it's a whole copy ("· your copy"), played
  from disk with no server. It has to fit Storage for copies; if it doesn't, the panel says how much it
  needs and it comes in parts. *Episodes ahead: Off* doesn't hold movies back, a movie's download waits
  while this page streams, **Download now** starts a movie too, and one deleted here comes back only by
  Download now or picking Whole movie again.
- Not yet: adaptive quality in the room.

## Party copies (download ahead, play your own copy)

**Party rooms only, since 2026-12-07.** Jellyfin's own pages (SyncPlay groups included) neither
download nor play copies any more: no Party copy button, no episodes ahead while idle or alongside a
stream, no *Party copies* row in the dock. A Jellyfin page deletes the copies it saved before at its
start (this browser's private storage only; a folder you picked is left alone), posting a `copyevent`
row per copy (`dropped`, reason `jellyfin-page`); a tab still running the old overlay keeps
downloading until it's reloaded. What follows was written for both and holds for the room (the room's
Shows panel and Copies dialog); the parts about item pages, idle spells, series streamed in a
SyncPlay party and the account-wide Streaming only describe the Jellyfin pages as they were.

On by default (untick **Party copies** in `/admin` to turn it off). Every movie and episode page gets a
**Party copy** button next to Play (an outlined pill with the "offline" icon — deliberately unlike
Jellyfin's own ⋯ → Download, which saves the original file to the Downloads folder for other players
and is never used by Jellyfin's player). A viewer downloads the movie before the party; during the party their
player reads that copy from disk while SyncPlay keeps them with everyone else. Nothing streams to
them, so a slow or flaky connection stops mattering once the copy is there.

- **Why it stays in sync:** SyncPlay only sends commands (play, pause, seek, with a position);
  each player fetches its own video. With a copy, one player reads it from disk instead. The
  server sees that viewer as *Direct playing*; seeks are instant.
- **What gets downloaded is Jellyfin's own decision for that browser.** A file the browser plays
  as is comes down byte for byte (`/Items/{id}/Download`, so the account's *Allow media
  downloading* permission applies; resumes after a stop). Anything else gets one converted file:
  the picture copied untouched, the sound converted to AAC stereo (most movies are mkv with
  AC3/EAC3/DTS/TrueHD, which no browser plays). A conversion runs at ~80x real time on the
  server, which keeps it (the copy cache); a download of it that stops part-way resumes from that
  same file, and starts over only if the server has fetched the conversion again since. Dolby Vision with an HDR10 base layer is
  copied; DV with no fallback, and codecs the browser can't decode, are re-encoded by the server
  (slower, lower quality; the dialog says so first).
- **Quality** (per browser, in the dialog): *Smaller* (default) asks Jellyfin for the same file
  capped at 5 Mbps and 1080p, so anything well over that (4K and Blu-ray movies) is re-encoded by
  the server as it downloads: about 4.4 GB for two hours instead of the original's median 19 GB,
  at ~7x real time. HDR comes out SDR (Jellyfin's VideoToolbox path does that even for HDR screens),
  and grainy films look a little softer (VMAF on five films, 2026-10-18: 96–97 on most, 93–95 on
  grainy ones). A file under 1.33x the cap (most episodes) comes down as before. *Original quality*
  keeps the picture untouched. The dialog shows the size against the original's.
- **Which sound** (per browser, one language per show): a series or season page has a *Party
  copies* button naming the show's sound. Its dialog lists the languages the episodes have sound
  in, with how many episodes have each, plus *The server's choice* (your audio language in
  Jellyfin's settings, else each file's default track). An episode's or movie's own dialog has a
  *Sound* menu too; for an episode it sets the whole show. Picking another track in Jellyfin's
  player while a copy plays sets it as well. A copy carries the show's sound; a file that would
  come down as is but plays another track by default is converted instead. An episode without
  that language comes with the server's choice. Changing it applies from the next episode you
  start, and the downloads ahead follow it; copies already saved with another sound play the
  show's live (below).
- **Where copies go** (per browser, in the Party copy dialog): this browser's private storage (no
  prompts; the dialog shows the free space), or a folder you pick (desktop Chrome/Edge; files you
  can see, the browser may ask for access again after a restart). Copies are stored as 32 MiB
  parts, so a stop or closing the tab mid-download loses at most one part.
- **Whether they're used** (per browser): *Play my copy* (default) or *Stream from the server
  anyway*. A copy whose library file has since changed is marked outdated and not used.
- **Episodes download ahead by themselves** (per browser; *Next episodes* in the dialog: keep
  none, 1, 2 (default), 3 or 5 ahead). About 15 s into an episode played from a copy, the same tab
  downloads the ones after it that aren't saved yet, one at a time. **Also while idle** (on by
  default): with Jellyfin open and no video playing for a minute, the tab does the same for each
  series you've watched from copies in the last 30 days, starting at Jellyfin's *Next Up* episode.
  A player paused for 2 minutes counts as idle too; then the episodes after the paused one come
  first. **Series streamed in a party count too** (on by default, *Also for series I stream in a
  watch party*): an episode streamed in a SyncPlay group, with no copy of it, makes its series one
  this tab follows, so the next idle spell downloads ahead for it. A series whose copies were
  deleted all at once (*Delete all*) is left alone.
  **Also while streaming** (on by default since 2026-11-14, *Also while I stream, when the stream can spare it*):
  the episodes after the one being streamed download alongside it, judged by the stream's own
  buffer. Once the stream holds the rest of the episode (with the deep-buffer patch, about the
  last 10 minutes) at full speed; earlier, only while more than ~7 minutes (400 s) are buffered, paced to
  half the measured connection less the stream, and stopped under 4 minutes buffered, as the buffer
  keeps falling, or at a stall, a seek out of the buffer or a new item. It starts with the first
  episode that can finish before it's needed at those rates (else the one after). abr-lite leaves fragments
  loaded alongside a download out of its speed estimate. Each spell is reported to `/telemetry`
  (`copyshare`: start/stop, why, buffer, pace, MB).
  Only one tab downloads ahead at a time (a browser lock). It waits while the server's conversion
  slot is someone else's or another download runs, rechecking every minute. If any tab starts
  or resumes streaming, an automatic download pauses, so the viewer's bandwidth goes to the
  stream; it picks up where it stopped at the next idle spell (one alongside the stream follows
  the rules above instead). It never
  asks for folder access, and never fetches again an episode whose copy was deleted here (watched
  or by hand).
- **Watched copies are deleted** (per browser; *After I watch* in the dialog). An episode played
  from its copy past 90% (Jellyfin's own *played* line, `MaxResumePct`) is marked watched and
  deleted once no player has shown it for 10 minutes (on by default; going back to it within that
  plays the copy and restarts the wait). A movie is marked too, and kept by default, or deleted a
  day, a week or a month after it was last on screen. The mark and when it was last on screen are
  saved with the copy, so a tab closed at the end of the night deletes it at its next start, and a
  reload mid-episode keeps it. A copy of what a party room is still on stays (`POST /copies/rooms`,
  asked every 2 minutes) until the room moves on. Going back later just streams it.
- **Your copies** (in the dialog): movies, then each series with its seasons and episodes in
  order, with sizes. *Mark watched* on a copy (only here, not in Jellyfin's *played*) sends it the
  way of a watched one (the row says when it goes); *Unmark* keeps it. *Delete season* and *Delete
  all* (a second click confirms) delete a whole season or series, which also stops downloading it
  ahead.
- **Streaming only** (at the top of the dialog's settings): nothing downloads, not by hand, not
  episodes ahead (while watching, idle, alongside a stream, or a party room's shows), and no copy
  plays; a download under way stops. It's each user's own choice, kept on the server: in a **party
  room**, per user per room (the room's `copy-pref` frame; each new room starts with downloads on);
  everywhere else, per Jellyfin account in every browser (`POST /copies/prefs`, in `profiles.json`).
  A per-browser choice from before that seeds the account once. Item pages' Party copy button reads
  *Streaming only* (it opens the dialog, to turn it back off), and the room's *Episodes ahead* greys
  out. The other settings are kept for when it's turned off, and saved copies stay listed. To turn
  copies off for everyone, use `/admin`.
- **Several tabs** share one list of copies: a save merges with the file instead of overwriting it
  (what this tab changed wins, what other tabs added or deleted stays), and tells the other tabs.
- Keep the tab open while it downloads; moving around Jellyfin in it is fine. The dock's ⚙ has a
  *Party copies* row (status + *Manage…*).
- **One conversion at a time, server-wide.** Jellyfin writes a conversion whole into its
  transcode cache (ffmpeg runs ahead at ~80x) and serves the download from there, so a conversion
  in progress holds about the movie's size on the server — a 4K movie is 50–80 GB. The overlay
  therefore books the watchparty server's single conversion slot (`/copies/slot`, checked against
  the viewer's Jellyfin sign-in) before it starts one; anyone else's dialog says who is converting
  what and holds its Download until that's done. Originals (`/Download`) never touch the cache and
  need no slot. When a download ends (saved, failed or stopped) the overlay stops the encoding,
  which deletes Jellyfin's file (Jellyfin itself would keep it until its daily *Clean Transcode
  Directory*) and frees the slot. A closed tab stops renewing the booking: after 90 s the server
  frees the slot and stops that encoding itself, with the viewer's own token (held in memory only
  while the booking lives).
- **One conversion, every viewer (the copy cache).** The watchparty server fetches a conversion
  from Jellyfin once, at full speed, into `copies/` on its data volume, and every viewer whose
  browser asks for the very same one (same file, sound track, codecs and quality) downloads it from
  there, while it's still being fetched too. Then the dialog says *Already converted on the watch
  party server: no wait*, and no slot is needed. Once the whole file is in, the server stops
  Jellyfin's encoding (deleting Jellyfin's file) and frees the slot for the next conversion, however
  slowly the tab reads on. Who may download a cached copy is asked of Jellyfin with each viewer's own
  sign-in. The cache is capped by `WATCHPARTY_COPY_CACHE_GB` (default 40 GB; least recently read
  first, never one being read) and keeps 20 GB of the disk free beyond Jellyfin's file and its own,
  else that conversion comes from Jellyfin directly as before. A restart drops a conversion that's
  only part fetched. Originals are never cached. A tab in the background that hasn't played anything
  can't check a finished copy itself (Chrome loads no video there): a copy read from the cache is
  then saved on the server's own check of that file (whole, the item's length, every byte here), so
  the episodes queued behind it download too; one fetched from Jellyfin directly waits for the tab.
- **Several tabs, one copy:** a download holds a lock for its item, so another tab's start-up
  cleanup leaves it alone, and the same item never downloads in two tabs at once. At start-up a tab
  also deletes what can't be used: a conversion cut off by a closed tab (conversions can't resume),
  folders no copy refers to (only ones the overlay named), and outdated copies (the library file
  changed) two days after that was found out.
- **During a call,** episodes downloaded ahead are paced (half this tab's best speed, at most
  16 Mbit/s): a bulk download fills the connection and the call backs off for it. A download you
  picked yourself stays at full speed.
- **Another language over a copy, live:** a copy holds one sound track, and Chrome can't switch
  tracks inside a file anyway. Pick another track in Jellyfin's audio menu while a copy plays and
  the picture stays your copy. Its own sound goes off, and the picked track plays live from this
  server, held to the copy's clock: within about ±15 ms, with about half a second of quiet after
  a seek. That's a little longer where the browser is slow to start its sound (some take ~300 ms,
  Bluetooth headphones too): the overlay learns how slow from each start and starts that much
  earlier. The pick becomes the show's sound, so the next episodes play it too: live over a copy
  saved with another track, the copy's own where it matches. That holds after a reload as well.
  (A pick made while streaming doesn't count; Jellyfin's own settings decide that.)
  - **How it works:** ffmpeg reads the original through Jellyfin with the viewer's own sign-in, so
    *Allow media downloading* applies, and sends the one track as AAC stereo, about 160 kbit/s.
  - **Disk load:** in an mkv the sound is interleaved with the picture, so a live track reads the
    whole file from the seek point, held near real time. On a big 4K file that's roughly what
    streaming it costs the server's disks.
  - **Limits:** 6 live tracks at once, server-wide. A track that fails or stalls falls back to the
    copy's own sound, with a toast. Needs ffmpeg (the image builds a small audio-only one: the
    Dockerfile lists the containers and audio codecs it reads); without it, the audio menu offers
    only the copy's track.
- **Notices (optional):** with `WATCHPARTY_NTFY_URL` set, the server pushes one ntfy message per
  conversion milestone: *started* (or *converting again*, for the same copy within 15 min), *ready*
  (saved and checked), *stopped*, *failed* (with the reason), and *stopped checking in* (the tab
  closed, reloaded or slept). An overlay from before this feature frees the slot without saying
  why, which shows as *finished or stopped*. Originals don't book the slot, so they send nothing.
- **Needs the HTTPS address** (e.g. Tailscale Serve): browser storage and folder access only exist
  on secure pages, so on a plain `http://host:8096` the button simply doesn't appear.
- Prototype limits: desktop Chrome/Edge; one download at a time; the copy has one audio track
  (the one the server picked for you); image subtitles (PGS) aren't available from a copy, text
  subtitles still come from the server.

## Playback telemetry and the admin dashboard widget

The overlay loader also starts `stall-telemetry.js` on **every** playback page (not just
SyncPlay), and the party room page loads it too. It posts to `/telemetry`: one record per stall (buffer depth and ingest rate at
the moment it happened, so you can tell a starved link from a decode/seek hiccup) and a
`sample` every 20 s (seconds buffered ahead, frontier growth rate, dropped frames, an
in-page HTTP round-trip probe to this server, the Jellyfin DeviceId). While anyone is
watching, the server also snapshots Tailscale's per-peer byte counters (`net` rows: what the
wire actually carried, per viewer). Everything lands in `telemetry.jsonl` as JSONL.

Rows from a party room name the viewer and device the room signed in with. Its `startup` rows
start when the room loads an item (trigger `room-item`, or `room-reload` for the same item again),
never from a PlaybackInfo request, and a load into a paused room ends `paused` once it could play.
A movie in pieces reads `srcKind: "pieces"`, with `hereS`: the unbroken seconds on disk past the
playhead (120 once all that's left is there). The call reads the same health as on a Jellyfin page,
so room calls give way to a stalling movie, and reach 1080p when the movie plays from a copy, or
from pieces with at least 120 s here, and nothing is downloading.

The party room's player posts one `play` row per load: what it played (`srcKind`: copy, pieces,
direct, remux, transcode), why that and not a copy (`reason`, such as `queued`, `downloading`,
`other-audio`, `slot-busy`, `copy-failed`, or `load-timeout` and `slow` for a copy that didn't come in
time), what asked for the load (`trigger`: item, join, track,
fallback, retry), how long it took to the first `canplay` (`durationMs`) and how it ended (`action`:
ok, timeout, stopped, failed), with how much of a copy was here (`pct`) and whether a call was on
(`call`). Counting the rows with `trigger` item or join gives the copy hit rate.

A party copy posts one `copy` row per download run: how it ended (`action`, `reason`, `detail`), the
MB it started from and reached, its rate, which page ran it (`page`: room or jellyfin), whether it
was held to a pace (`paced`), and how often it was cut and resumed (`retries`, with the time spent
waiting in between as `waitMs`). `cuts` says what ended each attempt, the first 30 of them, as
`t+ran:kind:MB:flags;…`:

- `t` and `ran`: seconds into the run, and seconds the attempt lasted.
- `kind`: `connect` (no answer), `body` (the answer broke off), `write` (saving a chunk failed: the
  disk, not the network), `stall` (the page's own check: no bytes for 45 s) or `http503`, with the
  error's name after a `/` when it has one of its own.
- `MB`: what the attempt saved.
- flags: `h` the tab was hidden, `o` the browser said it was offline, `e` an online/offline event in
  the 10 s before, then how this server's own connection was when asked right after the cut: `n` a
  new one had to be opened (the browser had dropped that one too, as Chrome does to every HTTP/2
  connection when the OS reports a network change), `r` the old one was reused (only the download's
  connection went), `x` no answer in 5 s (the link was down).

The same check rides the 20 s probe: a `sample` row's `probeConn` is `n` or `r`, so a viewer whose
browser keeps dropping its connections shows as a run of `n` where others show `r`. (`/healthz`
sends `Timing-Allow-Origin`, so the Jellyfin page can read it too.)

Both ends say how a room socket went, in the server's log. The `leave` line has the close code as
the server saw it (1000 or 1001: the page said goodbye; 1006: the connection ended with no
goodbye), how long the socket was open, and when the page last answered a ping. A room page that
comes back says in its hello how it lost the last one, and the `join` line carries it: `back=` how
long it was without a socket, `how=` close (the browser reported it), dead (the page gave a quiet
socket up itself) or connect (it never opened), how long the lost socket had been open and quiet,
the browser's close code, and `offline` or `hidden` if the page was. A socket this server closes
for silence logs its age, pings, last pong, queue and write buffer first.

A copy row that ends `stopped` says what stopped it (`stopBy`): `user` (the copies dialog's Stop),
`stream` (a stream started, which gets the bandwidth), `other-tab` (another tab streams), `share:<why>`
(a download alongside the stream gave way), `stream-only`, `delete` (its copy was deleted) or `store`
(the copies' store was switched).

Every change to the copies a browser holds posts a `copyevent` row (logged as `telemetry copyevent`):
`action` deleted, not-deleted (with the error in `detail`), watched, unwatched, cleaned, or saved (a
movie's pieces, all here, became a whole copy: `whole`), and why (`reason`): watched (played past the 90% line, then 10 minutes off screen), stale (the library file
changed), hand (one copy deleted from the dialog), season, series, played (marked watched by playing),
cant-resume or incomplete (a partial that can't continue), orphan (a folder with no record, found at
start). `auto` says it happened by itself. Each browser also posts a `copies` row when its index is
read and a few minutes after a change: how many copies (complete, partial, stale, watched), movies in
pieces, MB, the budget, the browser's own storage estimate, and each copy as `name:state:MB[:w]`
(`held`; state `d` done, `p` partial, `s` stale, `r` in pieces; `w` watched), with the device id, so
two browsers of the same viewer read as two.

Each page with party copies in it posts a `storage` row (logged as `telemetry storage`): what the browser
lets this site keep (`quotaMb`, logged as `can`) and what's in use of it (`usedMb`, `freeMb`) -- the whole
site's, every room and tab of it, from `navigator.storage.estimate()` -- what the party copies hold
(`copiesMb`), their limit (`budgetMb`, Storage for copies) and what they may still take (`leftMb`). Sent
at start, every 10 minutes once it moved by 50 MB (or an hour went by), and when a download had no room
(`reason`: start, used, full).

Each page posts one `page` row when it starts (`reason: start`): room or jellyfin, its device id, the
web build it started on, the copies store, and the User-Agent, which the server takes from the
request. A tab still open after a deploy sends one more (`reason: stale`) when it first sees the
server's new build, and the log marks it `STALE(server …)`: a tab that needs a reload. An uncaught
error in one of this server's scripts posts a `jserror` row (the file, line, message and first stack
lines, with query strings taken out), the first time and again at its 10th and 100th, at most 12 per
page. On a Jellyfin page the scripts the overlay loads come with CORS, so their errors say where they
were. Errors in `chat-overlay.js` itself, which the JavaScript-Injector loads without it, show as
`(hidden)`. A `play` row also says the sound asked for (`audioPick`), the one heard (`sound`,
`soundLang`) and the subtitle on (`sub`).

The server logs a party room's own changes too: `timeline … op=… item=… pos=… phase=… why=…` for each
load, play, pause, seek, stall and end (where the room left an item: `from=<item>@<s>`), `shows …` for
an edit of the room's shows (`+`/`-` a show, `next=<old>><new>`), and `stream-only` when a viewer
turns Streaming only on or off.

On Jellyfin's **admin dashboard** (`#/dashboard`) the overlay additionally loads
`dash-live.js`, which mounts a *Delivery* widget under *Devices*: one row per session with
buffered-ahead, ingest rate (× realtime and Mbps), wire throughput from server to viewer,
round-trip latency, path (direct / relay / LAN), stalls in the last 10 minutes and dropped
frames. It reads `GET /live.json`, which is gated by the **caller's own Jellyfin access
token** (`X-Emby-Token`): the server asks Jellyfin `/Users/Me` (at
`WATCHPARTY_JELLYFIN_URL`) and requires `IsAdministrator`. No extra secret to configure;
non-admins get 403. Jellyfin itself never sees any of this — its progress reports carry
position only.

**Round trip** comes from two independent measurements, neither of which needs Tailscale. The
first is the page's own probe: the fastest of its last 3 `GET /healthz`, over the same path as
the media. The second is shown as `chat 41 ms ±4` for viewers in a watch party: the server
pings each chat WebSocket every 10 s and times the browser's automatic pong. That gives the
median of the last 6 pings, ± the mean change between consecutive pings (jitter). With the
wire sampler off (`WATCHPARTY_NET_SAMPLER=off`, the compose default), the widget drops the
*Wire* column and shows *Path* as a plain *Endpoint* (the viewer's address).

The loader also starts `abr-lite.js` on every page: adaptive bitrate for the web player, built on
the deep-buffer patch. Jellyfin serves a single-variant HLS playlist, so the module measures the
pipe itself (per-fragment wire throughput from hls.js) against the REAL content rate of the
fragments received, and steps the quality DOWN through jellyfin-web's own quality-change path
(`playbackManager.setMaxStreamingBitrate`, the OSD menu's call — persists, restarts at the current
position) only when a stall is coming anyway: projected time-to-empty < 90 s, a bank still < 30 s
after 40 s with < 1.3× headroom, or an actual starvation. After a step-down it pauses until the new
stream has banked two fragments (never in SyncPlay — a pause there pauses the group;
`window.__wpSyncGroup` from the overlay says so). Upgrades are only *recommended* (bank deep, p25
pipe ≥ 2× target for 90 s) and *applied* while paused, on a seek outside the bank, or at the start
of the next item — never mid-play, since every switch flushes the whole bank. The quality the
viewer had before the first step-down is remembered in localStorage `wp_abr` and is the ceiling for
upgrades (Auto is restored if that is what they had). Needs `window.__jfPM`, exposed by
ops's `bin/jellyfin-web-buffer-patch.sh` (v3); without it the module is inert. Every
decision posts a `type: "abr"` telemetry record (`action` down/up/recommend/hold, kbps fields) and
the Delivery widget shows the latest one per viewer in its *Quality (auto)* column. Rules were
measured first in ops's `scripts/rescued/jellyfin-hls-harness` (LOG 2026-09-05), and the
shipped module was re-validated there against a playbackManager shim.

## Exposing it (tailnet, reverse proxy, Cloudflare Tunnel)

Viewers' browsers need HTTPS to this server, and, for party rooms, to Jellyfin. On a tailnet
(Tailscale Serve, as the author runs it) everything works. Through a public reverse proxy or a
tunnel (Cloudflare Tunnel, ngrok and the like) everything but calls works as is, and calls need
the setup in [Calls over the internet](#calls-over-the-internet):

| Part | Over a public tunnel |
| --- | --- |
| Chat, stickers, emotes, the overlay's files | Works. One WebSocket (`/ws`, pinged every 20 s) plus plain HTTPS. |
| Party rooms, homepage, Quick Connect | Works, if Jellyfin is public too: the room's browser talks to Jellyfin directly (the address in `/admin`). |
| Party copies, live audio, subtitles | Work (HTTPS; the server sends headers at once and streams). Check your tunnel's terms on video, below. |
| Calls through LiveKit | Work once LiveKit's media ports are open to the internet (below). Signaling goes through the tunnel (`/sfu` is a WebSocket); media can't, a tunnel only carries HTTP. |
| Calls (direct) | Need STUN/TURN set up (below); without it most pairs off a tailnet don't connect. They are also what a routed call falls back to. |
| Wire numbers on the dashboard | Tailscale only; leave `WATCHPARTY_NET_SAMPLER` off. |

**Give it its own hostname** (e.g. `watchparty.example.com`). The overlay finds its base from the URL
it was loaded from, but the server's routes are at `/`: a proxy that serves it under a sub-path must
strip that prefix (Tailscale Serve's `--set-path` does; Cloudflare Tunnel's path rules don't).

**What a stranger on the internet can reach.** With `WATCHPARTY_JELLYFIN_AUTH=on` (the default,
and the only safe setting in public) every route that acts or reads something private needs a
Jellyfin sign-in: the chat socket, `/rooms*`, `/copies/*` (a Jellyfin token, then a short-lived
ticket), `/subs`, `/subsync`, `/live.json` (a Jellyfin admin), and TURN credentials (handed out
in the call join, never when `WATCHPARTY_JELLYFIN_AUTH=off`). Open to anyone: the overlay's files,
the room page's HTML, `/config.json`, `/emotes.json`, `/healthz`, and `/telemetry` (write-only,
bounded at 5 MB plus one old file, 120 rows a minute across all clients). `/admin` is the
password. Wrong passwords lock out only the address they come from (5 free, then 1 s, 2 s, 4 s
… up to 5 min), taken from `WATCHPARTY_CLIENT_IP_HEADER`; past 50 wrong ones in 10 min from all
addresses together, every address that hasn't signed in since the server started is locked out for
10 min. Behind a public proxy, set that header to one the proxy sets itself, or anyone who can
reach the server's port directly picks their own address.

**Cloudflare Tunnel specifics:**
- Put Cloudflare Access (or any login) on the `/admin` path only. On the whole hostname it breaks
  the overlay: the Jellyfin page fetches `/config.json`, `/emotes.json`, `/telemetry` and
  `/copies/*` cross-origin without cookies, and gets Access's login page instead.
- Set `WATCHPARTY_CLIENT_IP_HEADER=CF-Connecting-IP`, the header Cloudflare sets itself, for the
  viewers' addresses in logs and `/live.json` (the default, `X-Forwarded-For`, takes its last
  entry). They are display only, never a permission.
- Turn Rocket Loader off for the hostname, and check `cf-cache-status` on the overlay's `.js`: it
  must not be `HIT` (they're served `no-cache` so a deploy reaches viewers).
- Cloudflare's Service-Specific Terms limit serving video through its CDN on the Free, Pro and
  Business plans, and that covers public Tunnel hostnames. Party copies are multi-GB `video/mp4`,
  and so is Jellyfin itself. Turn off **Party copies** in `/admin`, or read the terms first.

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

**Who a chat socket is comes from Jellyfin.** The overlay's hello carries the page's own
Jellyfin access token; the server asks Jellyfin `/Users/Me` (at `WATCHPARTY_JELLYFIN_URL`) whose
it is and pins that account name for the socket — its messages, reactions, call slot and
`profiles.json` entry — whatever user name the hello asserts. No token, a token Jellyfin
rejects, or Jellyfin unreachable: the hello is refused (`{"type":"error","reason":"auth"}` /
`"auth-unavailable"`) and the overlay says so in the chat. A verdict is cached for a minute per
token (by its hash; tokens are never logged or stored). People who share one Jellyfin login are
one identity to the server.

With `WATCHPARTY_JELLYFIN_AUTH=off` the server trusts the user name supplied at join time instead
(the older soft, client-driven model): anyone could join under someone else's name, inherit
their nickname and color, overwrite them, and take over their call slot.

Nicknames and colors are stored per user in `profiles.json`; they are display state, never a
permission.

**Prefer a private network or VPN.** On a public hostname, see [Exposing it](#exposing-it-tailnet-reverse-proxy-cloudflare-tunnel). The `/admin` page requires the password set in `WATCHPARTY_ADMIN_PASSWORD` (admin config writes also require `Content-Type: application/json`, as a CSRF barrier).

There is deliberately no moderation surface — no message deletion, muting, or room clearing. The trust model is a private group of people behind a private network, not an open or adversarial one.

## Development

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
npm install                               # Playwright + prettier (dev-only)
git config core.hooksPath .githooks       # the pre-commit hook
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

The pre-commit hook (`.githooks/pre-commit`) checks exactly what is staged: whitespace errors and
conflict markers, `ruff check` + `ruff format --check` on Python (`ruff.toml`), `prettier --check` on
JS (`.prettierrc.json`; `.prettierignore` keeps the vendored libraries byte-for-byte), then the fast
tests (`./run-tests.sh --no-browser`, about 45 s; skipped when only docs change). To fix formatting:
`.venv/bin/ruff format .` and `npx prettier --write <files>`.

Run everything (pytest, the Node helper tests, and the headless browser harnesses; exits
non-zero on any failure — `--no-browser` skips the harnesses). The real-time harnesses
(`tests/harness/realtime-*.html`, real WebRTC) need Playwright, a dev-only dependency: `npm install`.
Without it they're reported as SKIPPED, never as passed:

```bash
./run-tests.sh
```

The three layers, individually:

- **pytest** (`tests/server/`, config in `pytest.ini`) — server logic, config, profiles, emotes,
  telemetry, `/live.json`, and the WebSocket wire protocol against a real server on port 0.
  `.venv/bin/pytest -q`. Shared plumbing (server start, HTTP helper, 7TV stubs, hello / call join /
  wait-for-a-frame on the chat socket) is in `tests/server/helpers.py`.
- **Node** (`tests/web/test-*-logic.js`) — the pure helpers each browser module exports under
  `module.exports` (colors, emote parsing, reply excerpts, ABR decisions, dashboard cells).
  Several helpers are deliberately duplicated across modules (each loads standalone into the
  page); these tests also assert the copies agree. `node tests/web/test-overlay-logic.js` etc.
- **Browser harnesses** (`tests/harness/render-*.html`) — what Node can't reach: CSS layout, DOM writes
  driven by timers, the loaders. Each sets `document.title` to `*_OK` or `*_FAIL`; the runner
  loads them with headless Chrome (`CHROME=` overrides the binary). `--virtual-time-budget`
  is required, not cosmetic: `render-test-playback.html` replays a ~10-second sequence of
  `<video>` events and virtual time compresses it. `render-preview.html` also renders a
  populated panel for screenshots (`--screenshot=`), and accepts `?picker=1` to open the
  emote picker.

- **Real-time harnesses** (`tests/harness/realtime-*.html`) — real `RTCPeerConnection`s never settle
  under virtual time, and `--dump-dom` dumps at the load event, so these run through
  `node tests/harness/run-realtime.js` (Playwright, system Chrome, fake camera/mic).
  `realtime-test-call.html` puts three `call.js` peers in iframes around a fake relay that can
  go down or restart. It checks the mesh, media, caps, pressure shedding, reconnect, server
  restart, P2P loss from either side, leave/rejoin with a lost first offer, and a room change.

Before deploying a call change, run `node tests/e2e_call/e2e_call.js [screenshot-dir]`. It's
the only check that runs the **real** server, overlay, `call.js` and UI together (every
harness stubs one side):
- two Chrome pages and one WebKit page (a Safari stand-in; `npx playwright install webkit`)
  join through the real buttons and turn cameras on;
- it asserts live remote tiles and a visible self inset;
- it then kills and restarts the server mid-call and asserts that the call and the button
  state survive.

It needs ports 8797 and 8810 free, takes about 40 s, and isn't part of `run-tests.sh`.

More manual checks, for what no harness can fake:
- `node tests/e2e_syncplay/rejoin.js`: the SyncPlay rejoin against the **real** jellyfin-web and
  a real Jellyfin, a throwaway one from `tests/e2e_syncplay/throwaway_jellyfin.sh` (see its
  header). One of two signed-in Chromes reaches Jellyfin through a proxy the test cuts: a blip,
  the group moving on meanwhile, a 90 s stall (bytes stop, nothing closes: Jellyfin keeps the
  member and no rejoin is needed), a reload, and a deliberate leave. About 4 minutes.
- `tests/e2e_sim/` (its `lib.js` lists them; `bash tests/e2e_sim/run.sh` runs all, about 20 minutes):
  what went wrong on real nights, replayed on the throwaway Jellyfin with plain headless Chrome, for
  the two things Playwright can't have: a tab that really is in the background (Chrome loads no video
  in one) and Chrome's own autoplay rules. A start with a viewer's second tab hidden; episodes
  downloading ahead in a hidden tab; downloads over a link that cuts, hangs or drops whole every few
  seconds (`flaky.js`); the room socket going quiet; a reload mid-movie, while paused, into a dead
  link. `WP_SIM_ROOT` points them at another checkout, to see a failure on the commit before its fix.
- `node tests/e2e_room/movie_pieces.js`: movies in pieces on the throwaway Jellyfin (its header): plays
  from parts within a small budget, played parts deleted, a seek out of the window, paced in a call,
  a second viewer from the server's cache, the per-person panel, a listed movie downloaded ahead.
- `node tests/e2e_room/room_downloads.js`: a room created on the homepage downloads its movies, in parts
  or whole (a conversion and one that plays as is; played with the server's copies cut off), and two
  rooms' settings stay apart.
- `node tests/e2e_syncplay/localcopy.js` (**retired 2026-12-07**: Jellyfin pages have no party copies now, so it fails by design): party copies on the same throwaway Jellyfin. One Chrome
  downloads through the Party copy dialog (a conversion while it stops a playback of its own; an original
  stopped and resumed, checked byte for byte; the other Chrome is told the conversion slot is
  taken meanwhile; a *Smaller* copy re-encoded to a test-sized cap), then plays the party from its copies while the
  other streams: Direct playing on the server, no video fetched, pause/seek both ways, subtitles,
  jellyfin-web's subtitle offset past its own 30 s, next item, a reload, *stream anyway*, delete, a picked folder,
  episodes downloading ahead (while watching, two ahead, and while idle from *Next Up*), and the
  copies list (grouped by series, *Mark watched*, movies going after a set time, *Delete all*).
  Live audio too: another track over a copy, a pick in the player carrying to the next episode as
  the show's sound, and the series page's language. About 7 minutes. Run it on the laptop's own
  Docker, with production's ffmpeg build from `tests/e2e_syncplay/build_ffmpeg.sh` (see the
  test's header): through a tunnel to server, or with Homebrew's ffmpeg (slower to start), the
  live-audio checks flake.
- `node tests/e2e_call/voicegate_check.js`: voice isolation's gate, measured offline on speech
  (macOS `say`) over static: how far the gaps between words drop, and that the starts and ends of
  words survive. `tests/e2e_call/voiceiso_check.js` runs voice isolation in a real call.
- `node tests/e2e_call/lipsync_check.js`: how much later voice isolation makes a person's voice
  play against their picture, in a real 2-person call (a flash and a spoken "ba" on one clock,
  voice isolation toggled on and off). The browser can't lip-sync that delay away: it happens
  before the audio reaches WebRTC. About 2.5 minutes; `LS_WINDOWS=20` for 10.

After a deploy, `tests/deploy_smoke.py [ws-url]` drives a real join / color / reply /
orphan-reply sequence against the live server (default `http://127.0.0.1:8770/ws`) and
asserts the results. It is not collected by pytest.

## File layout

The server is the `watchparty/` package, grouped by feature; `web/` holds exactly the files the
server serves (one flat folder, because it is one flat URL space: each module loads its siblings
from beside itself); every test lives under `tests/`.

```
watchparty_server.py            # the launcher: `python watchparty_server.py`
watchparty/                     # the server (aiohttp)
  app.py                        # create_app wires everything below; make_app (production), main, logging
  assets.py                     # the served web files: the list (WEB_ASSETS), their build hash, their headers
  settings.py                   # env: port, web folder, the state files beside config.json
  config.py                     # config.json: defaults, validation, load/save
  profiles.py                   # per-user nickname/color store, persisted beside config.json
  identity.py, wire.py          # who a Jellyfin token is (Identity); frame cleaning, JSON bodies
  jsonfile.py                   # the atomic write every JSON state file uses
  admin.py                      # /admin (password-gated)
  telemetry.py                  # telemetry sink, live view (/live.json), RTT, the tailscale sampler
  chat/
    hub.py                      # the chat WebSocket: Hub, Room, HistoryStore
    stickers.py                 # sticker rules (the server owns the board)
    emotes.py, emotepoll.py     # 7TV set fetch/merge/hash + EmoteCache; the poll
  call/
    calls.py                    # call signaling relay (CallRelay)
    sfu.py                      # calls routed through LiveKit: tokens, the /sfu proxy
    calltel.py                  # call telemetry (the admin Calls section)
  room/
    rooms.py                    # party rooms' lifecycle + HTTP (PartyRooms, /rooms, the room page)
    party.py                    # one room's own state (PartyRoom: timeline, meta, shows)
    timeline.py                 # server-owned play/pause/seek, start gate, buffering waits
  media/
    copies.py                   # party copies: the conversion slot, the copy cache, /copies/*
    fmp4.py                     # a converted copy's fragment index (time -> bytes), for movies in pieces
    liveaudio.py                # another audio track beside a copy (ffmpeg)
    subsync.py                  # the party room's subtitles against the sound (ffsubsync jobs, /subsync)
web/                            # what the browser loads; nothing else lives here
  chat-overlay.js               # browser overlay (group detection, WS client, chat UI)
  overlay-call.js, overlay-stickers.js   # its parts: the call's UI; stickers + pop-ups (loaded beside it)
  chat-overlay.css              # panel + button styles
  stall-telemetry.js            # player telemetry: stalls, errors, periodic samples -> /telemetry
  abr-lite.js                   # client-side adaptive bitrate on top of jellyfin-web (needs __jfPM)
  dash-live.js                  # Jellyfin admin dashboard "Delivery" widget (reads /live.json)
  call.js                       # voice/video call: WebRTC mesh, caps, movie-aware adaptation (window.__wpCall)
  call-sfu.js, call-photos.js   # its parts, loaded when needed: a call routed through LiveKit; call photos
  local-copy.js                 # party copies: download ahead, play the copy (PlaybackInfo rewrite, OPFS/folder store)
  local-copy-dialog.js          # its manager dialog, loaded at the first open
  local-copy-roll.js            # its movies in pieces: parts within a storage budget, hls.js loaders (party rooms)
  room.html, room.js, room.css  # the party room page: Quick Connect, player, sync, subtitles (served at /room/<id>)
  room-sync.js, room-shows.js, room-home.js, room-player.js, room-info.js   # room.js's parts, loaded in order
  rnnoise-worklet.js, rnnoise*.wasm      # vendored RNNoise, voice isolation (rnnoise-NOTICE.txt)
  livekit-client.umd.js         # vendored LiveKit SDK (livekit-NOTICE.txt)
  hls.min.js                    # vendored hls.js 1.7.4 (hls-NOTICE.txt)
  subtitles-octopus*.js/.wasm   # vendored @jellyfin/libass-wasm 4.2.4, ASS/SSA renderer (libass-wasm-NOTICE.txt)
  libpgs.js, libpgs.worker.js   # vendored libpgs 0.9.0, PGS renderer (libpgs-NOTICE.txt)
  material-icons.woff2          # vendored icon font for the overlay inside the room (material-icons-NOTICE.txt)
tests/
  server/                       # pytest: test_*.py, helpers.py (shared plumbing), fake_ffmpeg.py
  web/                          # Node unit tests of the browser modules' pure helpers: test-<module>-logic.js
  harness/                      # browser harnesses, loaded from file:// against ../../web
    render-*.html               #   headless Chrome, one per behaviour (its title ends _OK or _FAIL)
    realtime-test-call.html     #   REAL-TIME: a 3-peer mesh through a fake relay (run-realtime.js)
    call-peer-fixture.html      #   one peer for realtime-test-call.html (not a harness itself)
    run-realtime.js             #   Playwright runner for realtime-*.html
    pw-dock-hover.html, run-dock-hover.js   # the auto-hidden dock under a real mouse
  fixtures/                     # frag.mp4 (a real fMP4 fragment); fetch-themes.sh + themes/ (fetched, not committed)
  e2e_call/                     # manual pre-deploy call end-to-end: real server + overlay + call.js, Chrome + WebKit
  e2e_room/                     # manual party-room end-to-end against a throwaway Jellyfin
  e2e_syncplay/                 # manual SyncPlay rejoin + party copies end-to-end: real jellyfin-web + a throwaway Jellyfin
  e2e_sim/                      # real incidents replayed with plain headless Chrome over raw CDP
  deploy_smoke.py               # manual post-deploy check against a LIVE server (not run by pytest)
run-tests.sh                    # every automated check (see Development)
requirements.txt, requirements-dev.txt   # aiohttp; + pytest, websockets, ruff
pytest.ini, package.json        # pytest config; dev-only Playwright for the harnesses, prettier
ruff.toml, .prettierrc.json, .prettierignore   # lint + format config
.githooks/pre-commit            # whitespace, lint, format and the fast tests on what is staged
.git-blame-ignore-revs          # the one-time reformat commit, hidden from git blame
Dockerfile, docker-compose.yml
docs/                           # design notes and plans
scripts/spikes/                 # one-off measurements kept for reference
deploy/macos/                   # native macOS: LaunchAgents (server, auto-reinject) + the Jellyfin bundle patcher
```
