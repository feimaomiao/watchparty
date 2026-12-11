# Telemetry, logs and server internals

Operator reference, moved out of the README on 2026-12-10. The viewers' guide is `web/help.html`
(served at `/help.html`).

## Playback telemetry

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

## The admin dashboard widget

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

## abr-lite (adaptive bitrate on Jellyfin pages)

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

## Emote sets on the server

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

## Party copies: the server side

Party copies are party rooms' only since 2026-12-07 (Jellyfin pages delete what they saved before).
What each viewer sees is in the help page; this is what the server does.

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
- **During a call,** episodes downloaded ahead are paced (half this tab's best speed, at most
  16 Mbit/s): a bulk download fills the connection and the call backs off for it. A download you
  picked yourself stays at full speed.
- **Another language over a copy, live** (written for Jellyfin pages, before 2026-12-07): a copy holds one sound track, and Chrome can't switch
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
