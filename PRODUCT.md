# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Small private groups (primary):** a few people in different places, often just two, watching
  shows and movies together over a voice/video call.
- **Self-hosters:** people who run their own Jellyfin and set up their own copy from the
  README. Their rooms may hold any group that wants to watch together, or one person watching alone.
- **Host vs viewer:** the host runs the server and uses `/admin` (Jellyfin administrators only).
  Viewers only sign in with Quick Connect, pick a room and watch; they may not be technical.

## Product Purpose

Watch Jellyfin together, in sync, with chat and a call alongside. Jellyfin stays the library, the
streams and the sign-in; watchparty is a small server beside it with its own party rooms. Nothing is
installed into Jellyfin, and Played / Continue Watching stay right there.

Success means **it never stalls**: everyone starts at the same instant, the room waits for whoever is
buffering or dropped, and a slow link is covered by downloading ahead. Presence (call, chat,
reactions) and quick starts matter, but they give way to playback that holds together.

## Positioning

- A synced room that protects the party from the weakest link: each browser downloads what the room
  plays next (party copies, movies in parts) and plays its own copy, still in sync.
- The room waits for everyone: a start waits until every player is ready; a drop pauses the room and
  says who it's waiting for.
- Calls go browser to browser (WebRTC mesh, end-to-end encrypted), with voice isolation and the movie
  turned down while someone talks. No media server.
- Self-hosted and private: one Python server, one port, JSON state, no database. The trust model is a
  private group; there is no moderation.

## Operating Context

- An evening session: a room open in a desktop browser tab, often fullscreen, with the call and chat
  beside or over the video. Headphones recommended.
- Links can be weak or flaky (shared or institutional networks, single-digit-Mbps links, tunnels
  and VPN connections that drop). Background tabs and autoplay rules are real conditions, not edge cases.
- Viewers reach the server and Jellyfin over HTTPS: a tailnet, a reverse proxy or a Cloudflare Tunnel.
- Surfaces: the homepage (one screen, featured room + cards), the room page (`room.html`: player,
  shows, chat dock, call), the viewers' guide (`/help.html`) and `/admin` (Jellyfin-style settings
  pages).

## Capabilities and Constraints

- Features: party rooms (shared play/pause/seek, ready gate, pause on drop), shows and movies with
  auto-advance and Skip Intro / Recap / Credits, party copies with quality levels and a storage
  limit, subtitles (text, ASS, PGS; room-wide timing; a speech check that offers a fix), chat
  (reactions, replies, stickers, 7TV emotes, a room's GIFs and people's own, a KLIPY search with the
  host's key, mentions), voice/video call
  (pure call, pop-out, call photos), who-can-join lists, Quick Connect sign-in, `/admin` for every setting.
- **Desktop Chrome and Edge first.** Phones, Safari and TVs are second-class (Safari/iOS findings are
  open, not targeted).
- Browser code is moving from plain ES5-style IIFEs to TypeScript in `web/src/`; the build serves both from one
  flat URL space, without hashes in the names. Each module loads on its own.
- Terminology: _room_, _party copies_ (downloads ahead), _pure call_, _Shows_ and _This room_ (in Settings),
  _Download now_, _Keep watching_, _Quick Connect_. Use the names the UI and `help.html` already use.
- A user-visible feature change updates `web/help.html`.

## Brand Commitments

- **Voice: plain and short.** Plain words, short sentences, concrete actions, no marketing tone, as
  in `README.md` and `web/help.html`.
- The product name is not fixed (pages say "Watch Party", the repo says `watchparty`).

## Evidence on Hand

- `README.md` (host), `web/help.html` (viewers), `docs/telemetry.md` (telemetry rows and log lines).
- Real usage telemetry and logs on the production server (call stats, copy rows, stalls).
- The README's screenshots (`docs/screenshots/`) are the only ones for outside use. No logo, testimonials or usage
  numbers: don't invent them.

## Product Principles

1. **Playback holds together first.** When a feature competes with sync or smoothness, sync wins.
2. **The room waits for everyone.** No one watches ahead of a friend who is buffering or dropped.
3. **Say what's happening, plainly.** Waiting, downloading, a slow link: name it in a few words and
   offer the one action that helps.
4. **Jellyfin stays the source of truth.** Library, sign-in and watch state live there; this app adds
   the party, not a second library.
5. **Private by default.** A private group's server; calls go direct, nothing is installed elsewhere.
