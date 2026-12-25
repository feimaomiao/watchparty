# Architecture

How watchparty fits together: the server, its protocols, the browser modules, and the constraints
behind the design. For the full file tree, setup, and test layers see
[docs/development.md](development.md); for telemetry schemas, emote polling, and party-copy server
internals see [docs/telemetry.md](telemetry.md).

## System topology

watchparty is a single-port `aiohttp` server (`:8770`) that runs alongside Jellyfin. Nothing is
installed into `jellyfin-web`: watchparty serves its own homepage (`/`) and party room page
(`/room/<id>`), while Jellyfin remains the media library, stream/download origin, and sign-in
provider.

```mermaid
flowchart LR
  subgraph Browsers["Viewers' browsers"]
    A["Browser A (room.html + its scripts)"]
    B["Browser B (room.html + its scripts)"]
  end

  WP["watchparty server (:8770)\naiohttp + JSON state + copies/"]
  JF["Jellyfin (:8096)\nQuick Connect, items, HLS, downloads"]
  EXT["Optional external\n7TV emotes, STUN/TURN, ntfy"]

  A <-->|"HTTPS + /ws (chat, timeline, call signaling)"| WP
  B <-->|"HTTPS + /ws"| WP
  A <-->|"HTTPS (CORS): Quick Connect, PlaybackInfo, streams, originals"| JF
  B <-->|"HTTPS (CORS)"| JF
  WP <-->|"HTTP: token verification, admin check, copy cache fetch"| JF
  A <-->|"WebRTC mesh (UDP / TURN): voice & video media"| B
  WP -.->|"7TV poll, Cloudflare TURN mint, ntfy notices"| EXT
  A -.->|"STUN / TURN, 7TV emote images"| EXT
```

Key boundaries:
- **Viewers' browsers talk directly to Jellyfin** (at `jellyfinPublicUrl`) for Quick Connect sign-in,
  library browsing, `PlaybackInfo`, HLS/direct streams, progress reporting, and direct-play original
  downloads.
- **watchparty verifies identity with Jellyfin** (at `identity.JELLYFIN_URL`, discovered by
  `identity.JellyfinFinder`: `jellyfinServerUrl`, else `jellyfinPublicUrl`, else local `:8096`
  guesses matched by `jellyfinId`). Access tokens are never logged or persisted to disk.
- **Call media never traverses watchparty**: `/ws` only introduces peers and relays SDP/ICE
  signaling; audio and video travel browser-to-browser (or through an optional TURN relay).

## Server (`watchparty/`)

One `aiohttp` application on one port, wired in `watchparty/app.py`:
- **`create_app(...)`** constructs the entire app with injectable dependencies (Jellyfin checks,
  emote fetcher, TURN provider, `ffmpeg`/`ffsubsync`, notifier, and `*_path=None` for in-memory
  state). Server tests call `create_app()` directly rather than mocking globals.
- **`make_app()`** is the production wiring, reading `config.json` and CLI paths from
  `watchparty/settings.py` (`beside_config()` places `profiles.json`, `history.json`,
  `telemetry.jsonl`, `watchparty.log`, `pictures/`, `profile-gifs/`, `gifs/`, `copies/`, and `subsync/` next to
  `config.json`).
- **Shared state** is what `create_app` puts on the application, under the typed keys of `watchparty/keys.py`
  (`app[keys.HUB]` is a `Hub` to the type checker).
- **Frozen `Application` rule**: because `aiohttp` freezes `app[...]` once started, mutable runtime
  state lives inside pre-created dicts (`app[keys.AUTH]`, `app[keys.CONFIG_STATE]`, `app[keys.ADMIN_CACHE]`,
  `app[keys.TELEMETRY_STATE]`).
- **Atomic JSON persistence**: the state is JSON files, written by `watchparty/jsonfile.py:write_json`
  (temp file + replace). There is no database. Each file has a type that says what is in it:

  | File | Type |
  | --- | --- |
  | `config.json` | `Config` (`config.py`) |
  | `profiles.json` | `ProfilesFile` (`profiles.py`) |
  | `history.json` | `HistoryFile` (`chat/hub.py`) |
  | `copies/<key>.json` | `CopyMeta` (`media/copies.py`) |
  | `subsync/index.json` | `SubsyncIndex` (`media/subsync.py`) |
  | `telemetry.jsonl`, one row a line | `PlayerRow` (`telemetry.py`); `CallRow`, `StatsRow`, `EventRow` (`call/calltel.py`) |
- **Uploaded files** (`filestore.py`): files under random IDs, each folder listed by one JSON file: `pictures/`
  (account pictures) and `profile-gifs/` (people's own GIFs) by `profiles.json`, `gifs/` (rooms' GIFs) by
  `history.json`. A list is saved before the file it no longer names is deleted (`ProfileStore._drop`,
  `RoomGifs.forget`), and a start sweeps the files nothing names, except when the list was missing or couldn't
  be read: then every one would look like nobody's.

Subsystems by package (see [docs/development.md](development.md#file-layout) for every file):
- `watchparty/chat/` — `Hub`, `Room`, `HistoryStore`, per-socket `Outbox`, stickers, 7TV emote
  resolution/polling (`docs/telemetry.md#emote-sets-on-the-server`), and the rules of a set of GIFs, a
  room's or a person's (`gifs.py`).
- `watchparty/room/` — `PartyRooms` lifecycle and HTTP (`rooms.py`), per-room state (`party.py`), the
  rooms' GIFs (`roomgifs.py`; `Hub.gifs.add(rid, user, name, data)` adds one from server code), people's
  own (`mygifs.py`), and the pure `Timeline` state machine (`timeline.py`).
- `watchparty/call/` — `CallRelay` signaling and call photos (`calls.py`), the optional TCP relay
  measurement probe (`relayprobe.py`), and call telemetry summaries (`calltel.py`).
- `watchparty/media/` — party-copy conversion slot and server copy cache (`copies.py`,
  `docs/telemetry.md#party-copies-the-server-side`), fMP4 fragment indexing (`fmp4.py`), and
  `ffsubsync` subtitle alignment jobs (`subsync.py`).
- Root modules — `config.py` (schema, `DEFAULTS`, `FILE_ONLY`, `SECRET_KEYS`), `identity.py`,
  `admin.py`, `profiles.py`, `telemetry.py`, `wire.py`, `assets.py`, `settings.py`, `jsonfile.py`.

### HTTP routes and authentication

Source of truth: route registration in `watchparty/app.py`.

| Auth level | Routes | Notes |
| --- | --- | --- |
| **Public (no sign-in)** | `GET /healthz`, `GET /`, `GET /room`, `GET /room/{rid}`, `GET /config.json`, `GET /emotes.json`, `GET /<web asset>`, `GET /pictures/{pid}.jpg`, `GET /gifs/{gid}.{ext}`, `GET /profile-gifs/{gid}.{ext}`, `POST /telemetry` | `/config.json` serves only `config.public_subset` (no secrets). `/pictures/{pid}.jpg`, `/gifs/{gid}.{ext}` and `/profile-gifs/{gid}.{ext}` use unguessable random IDs (an `<img>` can't send a sign-in). Static assets are served strictly from `WEB_ASSETS` in `watchparty/assets.py`. |
| **Jellyfin token** (`X-Jellyfin-Token`, or `X-Watchparty-User` when `jellyfinAuth: false`) | `GET /rooms.json`, `POST /rooms`, `DELETE /rooms/{rid}`, `POST /rooms/{rid}/gifs?name=`, `DELETE /rooms/{rid}/gifs/{gid}`, `POST /rooms/{rid}/gif-search`, `GET/POST /profile`, `POST/DELETE /profile/picture`, `POST /profile/gifs?name=`, `DELETE /profile/gifs/{gid}`, `POST /copies/slot`, `POST /copies/rooms`, `POST /subsync` | Token is verified via `Hub.ident` against Jellyfin. The GIF routes take the file itself as the body and answer a refusal with a sentence the page shows; the rooms' also need an existing room that lets the user in (`PartyRoom.lets_in`), and `/profile/gifs` only ever acts on the caller's own set. `GET /profile` alone answers with that set (`gifs`). `gif-search` answers `{key, id}` (`no-store`), the host's KLIPY key, to someone who is in that room now; Jellyfin is asked each time, never from the cache, and with `jellyfinAuth: false` there is no search (404). |
| **Short-lived ticket / opaque key** | `GET /copies/file`, `GET /copies/index`, `GET /subsync/file/{name}`, `GET /subs/{item}/{msid}/{sub}.{fmt}`, `GET /probe/ws` | Tickets are minted after Jellyfin-authenticated requests (or `call-ok` for `/probe/ws`); query-string secrets (`t=`, `access_token=`, `api_key=`) are redacted from logs by `_RedactSecrets` in `app.py`. |
| **Jellyfin administrator** (session cookie from `/admin/session`, or HTTP Basic) | `GET/POST /admin`, `POST /admin/refresh-emotes`, `GET /admin/calls.json`, `GET/POST/DELETE /admin/session` | When `jellyfinAuth: true`, requires a Jellyfin admin token or admin credentials verified with Jellyfin. `adminPassword` (scrypt hash; plain text in `config.json` is hashed on next start) applies **only** when `jellyfinAuth: false`. Failed attempts lock out per `wire.client_ip()`. |

## WebSocket protocol (`/ws`)

Source of truth: `watchparty/messages.py`, where every message is a type: `PageMessage` is what a page
sends and `ServerMessage` what the server sends. A field a page sends is `Unchecked` until its handler has
looked at it; one marked `Sent` is as unchecked, but `tsc` stops a page that leaves it out.
`Hub.handle()` in `watchparty/chat/hub.py` runs the connection.

### Handshake and connection lifecycle
1. A client connects to `/ws` (when `jellyfinAuth: false`, cross-origin `Origin` headers are
   rejected with `403`).
2. The first frame must be `{"type": "hello", "groupId": "room:<id>", ...}` within `HELLO_WAIT_S`
   (20 s). A refusal is `{"type": "error", "reason": ...}`. Any non-room group ID is rejected with
   `bad-hello`; deleted or invite-only rooms are refused by `PartyRooms.refuse()`. With
   `jellyfinAuth: true`, the hello's Jellyfin token determines the user identity.
3. The server replies with `{"type": "joined", ...}` containing the room's chat history, present
   users, active stickers, subtitle offsets/synced files, `timeline`, `meta`, `shows`, `gifs`,
   `myGifs`, `goneGifs`, `gifSearch`, `streamOnly`,
   server clock `now`, and `build` (`assets.web_build()`, so stale tabs offer a reload).
4. Each socket writes through its own bounded `Outbox` queue so one slow reader never stalls a
   room broadcast.
5. The server disables `aiohttp` autoping and sends its own WebSocket pings: every 10 s for RTT
   measurement (`chatRttMs` / `chatJitterMs`), and every 3 s for active room players so a silent
   drop is detected in ~9 s (`PLAYER_PINGS_UNANSWERED = 2`). On server shutdown, `_close_sockets`
   sends `1001` immediately so Docker does not wait on heartbeat timeouts before flushing state.

### Frame groups

Every message after the hello goes through `Hub._handle_message`, one `case` for each type. A new type
needs its shape in `messages.py`, its `case` (`ty` fails without one) and its name in this list. The browser's types are
written from the same file (`tests/gen_protocol.py` → `web/src/shared/protocol.gen.ts`):

- **Chat & presence**: `msg`, `react`, `nick`, `color`, `typing` → broadcasts `msg`, `react`,
  `profile`, `typing`, `present`. Server pushes `emotes` when 7TV sets change (`emotepoll.py`).
- **Stickers**: `sticker`, `unsticker` → server validates rate/bounds (`chat/stickers.py`) and
  broadcasts `sticker` (with `evicted` IDs) / `unsticker`, or `sticker-no` to the sender.
- **The room's GIFs**: server only. Adding or removing one over HTTP broadcasts `gifs`: the whole list
  (`gifs: [{name, id, ext, w, h, size, by}]`, as in `joined`) with what happened (`op` `add` or `remove`,
  `name`, `user`, `nick`). The list goes over this socket and never into `/emotes.json`, which asks for no
  sign-in. A GIF is posted as a `msg` whose text is its name, and stuck as a `sticker` whose `e` is.
- **A person's own GIFs**: their list (`myGifs` in `joined`, a `my-gifs` frame when it changes: `[{name, id,
  ext, w, h, size}]`) goes to that person's sockets only, in every room. Names are unique within one set, not
  between people, so one is never found by name: a message or a sticker carries it. The client sends
  `{"type": "msg", "gif": {"kind": "mine", "id"}}` (or `sticker`, with `x`, `y`, `s`), and the server looks the
  ID up in the sender's own set and broadcasts `gif: {kind, name, id, ext, w, h}`; one that isn't theirs is
  ignored (`sticker-no` for a sticker). `text` and `e` are its name, for replies, pop-ups and older tabs, and a
  quote of it has `gif: true`: the name is only a word there. `kind` says where the picture comes from, so
  another kind needs a case in `chat/gifs.py` (`attach`, `clean_attached`) and in `gifPath`. When one is
  removed, the rooms whose chat or board show it get `gif-gone` (`id`), and later joiners `goneGifs`: pages draw
  its name, which browsers that hold the picture for good would otherwise never do.
- **GIF search (KLIPY)**: KLIPY's rules want searches and pictures asked for by the viewer's own browser, so the
  server never contacts it and keeps no picture: `room/gifsearch.py` only hands out the host's key (`klipyKey`).
  `joined.gifSearch` and the `gif-search` frame (`id`) carry a random id that stands for the key, or null for
  no search; a page drops its key when the id is another. `web/src/gif-search/search.ts` asks for the key at the first
  search and keeps it in a closure variable: never on `window`, in the page, in storage or in an error's text.
  A picked GIF is sent and broadcast whole: `gif: {kind: "klipy", id, url, w, h, name}`. The server checks its
  shape and that `url` is on one of KLIPY's media hosts (`KLIPY_HOSTS`), and the page checks the host again
  (`klipyUrl`); neither can tell what the picture is.
- **How strict the search is**: `gifFilter` in the room's `meta`, one of KLIPY's `content_filter` values (`high`,
  `medium`, `low`, `off`; `party.py GIF_FILTERS`, `room.js` has the same). `medium` is the default and isn't stored.
  Each page sends it with its searches. It is only a filter on searches: a GIF already posted stays, and the
  server can't check the rating of one that is picked, so a changed page can post any.
- **The room's colors**: `theme` in the room's `meta`, `{accent?, bg?}` as lowercase `#rrggbb` (`party.py
  clean_theme`); what is the default (amber, a background that follows the accent) isn't stored, and a room with
  neither has no `theme`. A `room-meta` frame's `theme` replaces the whole object, so a page changes one color in
  the room's latest. `POST /rooms` takes it, and a card of `/rooms.json` has it (null: the default). The server
  keeps the picks as they are; `themeColors` (`web/src/colors/math.ts`) turns them into the two colors the page is drawn in.
- **Subtitles**: `suboffset`, `subfile` → room-wide offset and synced subtitle file pointers.
- **Room metadata, shows, copies**: `room-meta`, `shows`, `copy-pref`, `copy-state` → broadcasts
  `room-meta`, `shows`, `copy-states`, `room-deleted`, or sends `copy-pref`.
- **Clock sync**: `clock` → echoed with server `now` so each browser estimates clock offset.
- **Playback timeline** (`TimelineIn`): `tl-load`, `tl-cmd`, `tl-ready`, `tl-wait`,
  `tl-ended`, `tl-next`, `tl-player` → server broadcasts `timeline` and `tl-waiting`.
- **Call signaling & photos** (`CallRelay` in `watchparty/call/calls.py`): `call-join`,
  `call-leave`, `call-media`, `call-pure`, `rtc`, `call-photo-req`, `call-photo-part`,
  `call-photo-end`, `call-photo-no` → server sends `call-ok` (with ICE servers + optional probe
  ticket) / `call-error`, broadcasts `call-state`, and relays `rtc` / `call-photo-*` peer-to-peer.
- **Call telemetry**: `call-stats`, `call-event` → recorded by `calltel.CallLog`.

### Server-owned timeline (`watchparty/room/timeline.py`)

`Timeline` is pure state (no sockets, no wall clock; `now` and the current player map are passed
in). Phases:

```
idle ──(load)──► loading ──(all ready)──► paused
                    │                       │
                    │                    (play)
                    ▼                       ▼
                 waiting ◄──(stall/drop)── starting ──(all ready)──► playing
                    │                       ▲                           │
                    └──(all clear)──────────┘                           │
                                            └────(seek / next item)─────┘
```

- When `playing`, the shared position is `pos + (now - at) / 1000` with `at` placed `START_LEAD_MS`
  (250 ms) in the future so every player starts on the same instant and nudges `playbackRate`
  instead of seeking for small drift.
- **One vote per viewer**: a viewer with two tabs counts once—ready as soon as any of their tabs is
  ready—so a background tab that never loads video cannot wedge a start.
- **Drop grace and reconcile**: an abrupt socket drop while playing gets a short grace period
  (`DROP_GRACE_S`) before pausing the room; when the viewer reconnects with their player's current
  position (`play` in `hello`), `Timeline.back()` lets the room keep playing if they are on clock
  or reconciles everyone to their position.
- **Up next**: `next_at` is an item *position* (not a wall timer), so pauses and stalls freeze the
  auto-advance countdown.

## Browser (`web/`)

The server serves `web/dist/`, one flat URL namespace so modules load siblings beside themselves. Every file in
it that is served is listed in `WEB_ASSETS` (`watchparty/assets.py`). `npm run build` (`build-web.js`, which runs
Vite) makes it out of `web/`:

- **`web/src/<name>.ts` or `.tsx`**, an entry, is bundled with what it imports from the folders of `web/src/` into
  `<name>.js`: one classic script (an IIFE), so load order, lazy loading and `file://` pages work as they do for a
  file that hasn't moved. It isn't minified, because error reports carry stacks (`ui-base.js` is: nothing in it is ours). Its name has no hash:
  `web_build()` tells old tabs to reload. Two entries that import one module each hold a copy of it.
  A stylesheet it imports becomes `<name>.css`. A `url()` in one names a file of `web/` by its path from the
  stylesheet (`../../material-icons.woff2`): that file is served, not a copy, and is found beside the built stylesheet.
  A package's own font or picture stops the build until there is a copy in `web/` (Vite puts in those under 4 KiB).
- **`web/src/ui-base.ts`** is an entry too: React and what else of npm a page has once, minified as `hls.min.js` is, and
  `ui-base.css` ([React views](#react-views)).
- **The packages in all of them** have their licenses in `packages-NOTICE.txt`, which is served. One without a license in
  its folder stops the build.
- **`web/src/inline/<name>.ts`** goes into a page: where `web/<page>.html` has
  `<script data-inline="<name>.ts"></script>`, the built one has the script itself, bundled as an entry is. For what has to run
  before the first paint, without a request of its own.
- **Every other file of `web/`** is copied byte for byte: the vendored libraries, styles, pages, and the scripts
  not ported yet, which are plain ES5-style IIFEs.

The server's `ETag` is made of a file's time and size. The first build gives a file in `web/dist/` the time of the
newest of our files it is made from; `package-lock.json` counts, the packages' own files don't, and for a built
stylesheet every stylesheet and `.tsx` of `web/` counts (Vite doesn't tell which ones it `@import`ed, and Tailwind makes
one out of the class names in the `.tsx` files). A later build leaves
the file alone while its bytes are the same, so building again makes nobody download anything. Other bytes get a time
at least a second newer, because `Last-Modified` has whole seconds. An image is always a
first build: there a changed `package-lock.json` gives the compiled files a new time, whatever is in them.

The build writes down what it was made from (`web/dist/.built`: each file's SHA-256). When `web/dist/` is missing the
server doesn't start, and when `web/` has other contents by now it says so in its log (`web_trouble()`, a few
milliseconds at the start); the files' dates don't matter.

A function whose text is started elsewhere (the relay probe's Worker, `web/src/call/probe-worker.ts`) may use only
its arguments: a bundler can rename what is outside it.

### React views

A view is drawn by React from a store: `ui/store.ts` holds what it shows, plain modules change that (what the server
says, a clock, what is typed), and components read it with `useStore`. What a view does works without React, so Node
tests it. Players, sockets and timers stay in modules like that; an effect in a component is for the page alone (the
focus, the scroll, the title). The first ones are `/admin` and its sign-in page (`web/src/admin/`): `admin.py` puts the
settings into the page as JSON (`<script type="application/json" id="adminData">`, with `<` written `\u003c`, so that no
setting can end it), and never a secret, only whether there is one.

**One React per page.** `ui-base.js` puts React, React DOM, the parts of Base UI in use, `cva` and `cn` on
`window.__wpUiBase`. Every other entry finds them there: the build takes `import ... from 'react'` for that. It stops at
a part that `ui-base.ts` doesn't have, at an `import('react')` (no browser finds a package by its name), and at any file
of these packages in another entry, however it got there, so there can't be a second copy. A page loads `ui-base.js` before the entries that
draw, and `ui-base.css` as its last stylesheet. Two Reacts on a page don't work together (hooks, contexts), and each
costs. Measured with two small entries (a dialog, a tooltip), sizes as the image sends them (Brotli), script time with the
processor slowed down 4 times:

| | Download | Script | Memory |
| --- | --- | --- | --- |
| Shared: `ui-base.js` (103 KB; 168 KB if it weren't minified) and two entries | 107 KB | 80 ms | 3.0 MB |
| A copy in each entry | 287 KB | 162 ms | 3.7 MB |

Each further view on the page would add as much again. `web/src/ui/` itself is in every entry that uses it (a few KB), so a
component there keeps nothing outside of itself, no React context either.

**Tailwind without its reset.** `web/src/ui/base.css` makes `ui-base.css` out of the class names in the `.tsx` files. Its
tokens are the page's own palette (`bg-elev` is `var(--wp-elev)`), so light mode, `.wp-dark`, a room's colors and `/admin`'s
Jellyfin palette (`web/admin.css`) need nothing in a component. There is no preflight: it would restyle the older views.
What it would have done for our components is done for `[data-slot]` alone, in `:where()`. That `hidden` wins over a class like
`flex` holds in our views (`mount()` marks the element one is in) and in their popups, not in an older view beside them. The utilities are in no
`@layer`, since a rule for a plain element that is in none (`room.css`'s `button { ... }`) beats any layer.

**Popups lie over the whole window.** Not beside what they belong to: most `.wp-dark` areas of the room cut off, move or fade what
is in them (the floating chat, the docked one, the dock, the bars in fullscreen). `ui/container.ts` puts one in the body of
the window its anchor is in, or in what is in fullscreen there without the body (the room puts the whole page in fullscreen), and
the popup is a `.wp-dark` area itself when its anchor is in one. `--wp-z-ui` is over all but sign-in and `.wp-lc-toast`, which was
over the copies window before and takes no click. Once the chat is in, a toast is one of its notices, and those lie under every
dialog: what came of a button in a dialog is said in the dialog.

**A dialog keeps its keys.** The room's player hears every key on the page. `Dialog` stops those pressed in it, and while it is on
the page (going away included) those the body gets because the focus is nowhere: Safari takes it off a text field as the dialog
shuts, and a button that goes away takes it along. Those are pressed in the dialog instead, so Escape still closes it.

**What breaks stays small.** `mount()` and `Boundary` (`ui/page.tsx`) take a part that throws while it draws off the page,
say so with **Try again** and **Reload the page**, and hand the error to `window` (`reportError`), where telemetry
and the tests hear it as one nobody caught.

### Boot chain and split-file namespaces

1. `web/room.html`'s inline scripts (`web/src/inline/`: `room-head.ts`, `room-end.ts`) compute `window.__WATCHPARTY_BASE`, prefetch `/emotes.json?room=<id>` on
   room URLs (`window.__wpEmotesPrefetch`), and load two scripts in order (`async = false`):
   `ui-base.js` ([React views](#react-views)) → `room.js`, which is the homepage and the room whole. Its modules share
   `R` (`room/page/core.ts`), and `web/src/room.ts` puts it together and starts the page, in the order written there:
   `R` with what each part gives it, the bar and the other views, then `boot()`. No module reads `R` as it loads: there
   is none yet. `window.__wpRoomApp` is `R` for the tests alone; a script that is loaded later has `window.__wpHost`.
   `ui-base.css` is the last stylesheet, and stays it: `chat-overlay.js` puts its own before it.
2. After Jellyfin sign-in (`afterSignIn()` in `web/src/room.ts`), `room.js` populates
   `window.__wpHost`, opens the room WebSocket, and loads siblings via `loadScriptOnce`:
   - `stall-telemetry.js` (exposes `window.__wpPlayHealth`)
   - `chat-overlay.js` (`window.__wpOverlay`, `window.__wpNotice`): the chat, the dock, stickers and the call as it is
     seen, whose modules import each other in one direction. `web/src/chat-overlay.ts` starts it, in the order written
     there; until its dock is up, `__wpOverlay`'s buttons do nothing. It loads `call.js` (`window.__wpCall`): the call,
     its photos and the relay probe, idle until somebody joins, takes a photo, or the server offers the probe.
   - `local-copy.js` (`window.__wpLocalCopy`): party copies, movies in pieces, the copies' window and their settings.
     `web/src/local-copy.ts` starts it, in the order written there. The window and the settings are made when they are
     first asked for: a room where nobody does draws nothing of them.

### A room's colors and the `wp-theme` event

Every shade of the page comes from `--wp-accent-rgb` and `--wp-base-rgb`. What is set on `<html>` is where those two
come from, for a dark page and for a light one, always both (`themeVars`, `web/src/colors/math.ts`): `--wp-dark-accent-rgb`,
`--wp-dark-base-rgb`, `--wp-light-accent-rgb`, `--wp-light-base-rgb` and `--wp-light-fill-rgb` (the bright accent, for
solid buttons on a light page). Before anything is painted, `room.html`'s first script (`web/src/inline/kept-colors.ts`) sets the ones this browser kept with its
settings for the room (`wp_room_theme`), if there is a saved sign-in. From then on `room/parts/colors.tsx` alone sets them (`colors/paint.ts`):
from the room's `theme`, on the homepage from the featured room's, or from a color being picked, which only this page
shows (`R.previewTheme`) until it is sent. One that can't be sent is taken back, with a pop-up. The sign-in is always in
the default colors (`R.resetTheme`, which also ends a pick). Each time it fires `wp-theme` on `window` (no `detail`).
The chat follows by itself, in the same document; the call's video tab is another one, always dark, so `chat-overlay.js`
copies the two dark values there when it opens and at each `wp-theme`.

### Light and dark

Each viewer's own choice, in one browser: `wp_mode` in `localStorage` (`light`, `auto` for the device's; none: dark).
The first script of `room.html` and `help.html` (`followMode()`, `web/src/inline/mode.ts`) puts it on `<html>` as `data-wp-mode="light"`,
before the stylesheet is in, and again on `wp-mode` (picked here), `storage` (picked in another tab) and when the device
changes. `room.css` alone has the light colors.

What lies over the picture is always dark: the stage, the dock, call pictures, the floating chat, stickers and pop-ups.
Such an area has the class `wp-dark`, on which both stylesheets declare the dark palette again (a custom property is
worked out where it is declared, so the area would otherwise inherit the light page's). Two rules keep both modes right,
checked by `test-room-logic.js`: a rule takes its colors from the palette's variables, never written out, unless it is
for an area that is always dark; and what light mode changes is declared on `.wp-dark` too. A person's name in their
color has the class `wp-named` and the color in `--wp-name`: a light page darkens it to be read.

### The `window.__wpHost` contract

`room.js` defines `window.__wpHost` before loading `chat-overlay.js` or `local-copy.js`, and every
module reads it **at call time** (never at load time) so harnesses (`tests/harness/room-host-stub.js`)
can stub it cleanly:

| Member | Purpose |
| --- | --- |
| `config()` | The server's `/config.json`, already asked for (a promise) |
| `group()`, `user()`, `token()` | Active `room:<id>`, signed-in Jellyfin username, and access token |
| `userId()`, `deviceId()`, `jellyfinUrl(path)`, `item(id)` | Jellyfin for the downloads and the telemetry: the viewer's ID in it, this browser's device ID, a path's whole address, and an item |
| `socket()` | WebSocket-shaped channel multiplexed over the room's own `/ws` connection |
| `nowItem()`, `source(v)`, `stream()`, `pause()` | Current Jellyfin item metadata, rolling-pieces source info, stream bitrate stats (`pipeBps`/`contentBps`), and timeline pause |
| `roomSetting`, `pref`, `setPref`, `streamOnly()`, `setStreamOnly(on)` | Per-room browser prefs and server-backed streaming-only flag |
| `settingsSlot()`, `openSettings(part)`, `settingsChanged()` | Mount point and hooks for overlay tabs inside the room's Settings sheet |
| `gifForm(box, mine, done)` | The form that adds a GIF, to the viewer's own set or to the room (`room/parts/gifs.tsx`), drawn into `box` for the chat's picker; `done(gif)` once saved, `done(null)` when given up |
| `callSlot()`, `infoUp()`, `picture()` | Layout handoff between the video stage, room info view, and call tiles |
| `duckOn()`, `duck(depth)` | Audio ducking control while a call participant speaks |
| `link()`, `linkSample(bps, src)`, `levels()` | Shared measured link speed (`wp_link`) and quality tier list |

### Shared patterns and duplicated helpers
- **Prototype-free maps**: dictionaries keyed by usernames, call IDs, or emote names use
  `Object.create(null)` (`dict()`/`own()`) so keys like `hasOwnProperty` or `__proto__` never
  collide.
- **One emote map**: `chat-overlay.js` keeps the server's 7TV map (`state.emotes7`) and the room's GIFs
  (`state.gifs`) apart, and `emotesChanged()` alone makes `state.emoteMap` of both; a GIF wins a
  shared name. The viewer's own (`state.myGifs`) stay out of it.
- **Node exports**: each core browser module in plain JavaScript ends with a `if (typeof module !== 'undefined')` block
  exporting pure helpers for `tests/web/test-*-logic.js`. One in `web/src/` exports them, from a file that touches
  nothing of the page when it loads, and the tests `require()` the `.ts`.
- **Shared helpers**: `web/src/shared/` has the small pure ones that several scripts use, one source for each, and no
  state. A script still in `web/` can't import them and has copies (`connKind`, `bufferAhead`,
  `fallbackProfile`, `directSound`, names and colors); its Node test asserts that they agree with `shared/`.
  `replyExcerpt` is copied between JavaScript and Python.
- **What comes in**: in `web/src/`, JSON from the server, Jellyfin, another browser or `localStorage` is `unknown` until a
  reader in `shared/` has looked at it (`message.ts`, `jellyfin.ts`, `config.ts`; `shape.ts` makes one). A field that is
  `null` or of another kind reads as missing.

## Design decisions and browser/Jellyfin quirks

- **WebRTC mesh only (no SFU or server media relay)**: watchparty targets small private groups on
  tailnets or home connections. Browser-to-browser media keeps the server single-port, stateless
  for media, and end-to-end encrypted; strict NATs use standard TURN (`/admin` → Calls).
  `/probe/ws` (`relayprobe.py`) only measures TCP-relayed jitter/RTT to inform that tradeoff—it
  never carries call media.
- **No timeout on start/buffering waits**: waiting indefinitely until every active viewer is ready
  (while dropping sockets that leave) avoids silently desyncing slow links; anyone can still press
  play to override a dropped-viewer hold.
- **Single server-wide conversion slot + rolling 32 MiB pieces**: Jellyfin writes a whole converted
  movie into its transcode cache (~50–80 GB for 4K), so `/copies/slot` serializes conversions,
  `CopyCache` fetches once for all viewers, and `web/src/copies/pieces/` + `fmp4.py` fetch movies in
  rolling 32 MiB byte-range windows so viewers don't wait for multi-GB downloads before pressing
  play.
- **Jellyfin fMP4 `tfhd` `base-data-offset` vs. Chrome MSE**: Jellyfin's converted fragments carry
  an absolute `base-data-offset` in each `tfhd` box, which Chrome MSE rejects. `mseFix()` in
  `web/src/copies/mse.ts` patches fragments in place (same byte length, replacing the offset with
  `default-base-is-moof` and an 8-byte `free` box).
- **HLS timestamp shifts across encode restarts**: when Jellyfin restarts a transcode mid-stream,
  segment timestamps can diverge from playlist offsets. `trueTimeLoader()` in `web/src/room/true-time.ts` places
  each fragment at its true media time (`tests/e2e_hls/stream_restart.js` verifies this).
- **Hidden tabs in Chrome load no `<video>`**: a background tab that has never played cannot
  decode/verify a finished downloaded copy itself, and Playwright pages are always reported as
  visible. Cache-backed copies therefore rely on the server's integrity check, and hidden-tab
  regressions are tested over raw CDP in `tests/e2e_sim/`.
- **Jellyfin access tokens** go in `Authorization: MediaBrowser Token="…"` (`identity.jellyfin_auth`,
  `authHeader()`, `jfAuth()`), or as `ApiKey=` in an address a `<video>` opens. Jellyfin 12 refuses the
  older `X-Emby-Token` and `api_key=` unless its `EnableLegacyAuthorization` is on
  (`tests/server/test_jellyfin_auth.py` keeps them out).
- **Jellyfin 10.11 track selection**: `PlaybackInfo` only honors `AudioStreamIndex` when
  `MediaSourceId` is included in the request (`web/src/room/player/asks.ts`, `web/src/copies/plans.ts`); otherwise
  Jellyfin falls back to the account's last remembered track.
