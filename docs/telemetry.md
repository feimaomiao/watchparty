# Telemetry, logs and server internals

Operator reference, moved out of the README on 2026-12-10. The viewers' guide is `web/help.html`
(served at `/help.html`).

## Playback telemetry

The party room page loads `stall-telemetry.js`. It posts to `/telemetry`: one record per stall (buffer depth and ingest rate at
the moment it happened, so you can tell a starved link from a decode/seek hiccup) and a
`sample` every 20 s (seconds buffered ahead, frontier growth rate, dropped frames, an
in-page HTTP round-trip probe to this server, the page's device id). Everything lands in
`telemetry.jsonl` as JSONL, which moves to `telemetry.jsonl.1` at 5 MB (replacing the one before).
The server stamps every row posted to `/telemetry` with the time and the viewer's IP address (`ip`),
so the file says who watched what, and from where: treat it as private. There is no setting that turns it off.

Rows from a party room name the viewer and device the room signed in with. Its `startup` rows
start when the room loads an item (trigger `room-item`, or `room-reload` for the same item again),
never from a PlaybackInfo request, and a load into a paused room ends `paused` once it could play.
A movie in pieces reads `srcKind: "pieces"`, with `hereS`: the unbroken seconds on disk past the
playhead (120 once all that's left is there). Its `marks` time each request the load made, in ms from the start (`<name>_s`
and `<name>_e`): `item` (the item's details) and `btest` (the speed test, the page's first load only, and
none when the browser's measured connection stood in for it) come before `pbinfo` (PlaybackInfo), then
`master`, `main` and `seg` (a stream's playlists and first piece) or `stream` (a direct one), and the
video's own `vload`, `vmeta`, `vcan` and `vplay`. The call reads the room player's health, so room
calls give way to a stalling movie, and reach 1080p when the movie plays from a copy, or
from pieces with at least 120 s here, and nothing is downloading.

The party room's player posts one `play` row per load: what it played (`srcKind`: copy, pieces,
direct, remux, transcode), why that and not a copy (`reason`, such as `queued`, `downloading`,
`other-audio`, `slot-busy`, `copy-failed`, or `load-timeout` and `slow` for a copy that didn't come in
time), what asked for the load (`trigger`: item, join, track,
fallback, retry), how long it took to the first `canplay` (`durationMs`) and how it ended (`action`:
ok, timeout, stopped, failed), with how much of a copy was here (`pct`) and whether a call was on
(`call`). Counting the rows with `trigger` item or join gives the copy hit rate. `linkKbps` is the
connection to the server as the browser usually measures it, and `levelKbps` a stream's cap (the
log line's `level=` and `link=`). `early` (`early=` in the log) is there when the item was made ready
while the one before it ended: `media` when its copy or file was loading already, `info` when only
Jellyfin's answers were in (a conversion is never started early). Compare `durationMs` of the rows
with `trigger` item with and without it for what that saves.

The page also publishes `window.__wpPlayHealth`, every second and as a stall or play begins. The call and the
room read it, so its names stay:

| Field | Meaning |
| --- | --- |
| `ahead` | Seconds buffered past the playhead. |
| `toEnd` | That buffer reaches the end of the item. |
| `ingestRate` | Seconds of the movie that arrived per second of clock, by how far the end of the buffer moved over the last 30 looks, one a second while playing: 1 keeps up. `null` until the second look after a load or a seek. The same measure as `ingestRate` on a `stall` row and `rate` on a `sample` row (there between two samples). |
| `stalled` | Playback is waiting for data now. |
| `stalledAt` | When the last stall began, in ms since 1970; 0: none since the load. |
| `stallKind` | What that stall was: `seek` (within 5 s of one), `startup`, else `network-starved`, `transient`, `not-network` or `unknown`; empty: none. |
| `starting` | An item is still starting (until 8 s after it first plays, 60 s at most), when no stall says anything about the network. |
| `playing` | Not paused. |
| `srcKind` | `copy`, `pieces`, `mse-hls`, `progressive` or `none`. |
| `hereS` | A movie in pieces only: unbroken seconds on disk past the playhead. |
| `t` | When this was written, in ms since 1970. The call ignores it after 5 s. |

On the rows, `pos`, `ahead`, `aheadAtStall`, `aheadAtEnd`, `posMoved` and `gapAhead` are seconds, and every name ending in `Ms` is milliseconds.

A party copy posts one `copy` row per download run: how it ended (`action`, `reason`, `detail`), the
MB it started from and reached, its rate, whether it was held to a pace (`paced`), its quality level
(`levelKbps`, 0 for the original; `level` auto when Auto picked it, else set) and the connection then
(`linkKbps`), and how often it was cut and resumed (`retries`, with the time spent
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
browser keeps dropping its connections shows as a run of `n` where others show `r`.

Both ends say how a room socket went, in the server's log. The `leave` line has the close code as
the server saw it (1000 or 1001: the page said goodbye; 1006: the connection ended with no
goodbye), how long the socket was open, and when the page last answered a ping. A room page that
comes back says in its hello how it lost the last one, and the `join` line carries it: `back=` how
long it was without a socket, `how=` close (the browser reported it), dead (the page gave a quiet
socket up itself) or connect (it never opened), how long the lost socket had been open and quiet,
the browser's close code, and `offline` or `hidden` if the page was. A socket this server closes
for silence logs its age, pings, last pong, queue and write buffer first.

Downloading ahead while streaming (*Also while streaming*) posts a `copyshare` row when a download
alongside the stream starts and stops (logged as `telemetry copyshare`): its window (`mode`: `tail`, the
stream holds the rest of the item; `mid`, a deep bank), the bank then (`ahead`), the pace, and why it
stopped. A `mid` download starts once the stream's bank is deep enough, judged by the bank this player
can actually hold: once the bank has stopped growing for 90 s, the start is 80% of the deepest it got,
never over 400 s nor under 120 s, and it stops at 60% of that start; a bank growing again keeps
those until it settles anew. A start row says both (`peakS`,
`startS`, logged as `peak=` and `start=`).

A copy row that ends `stopped` says what stopped it (`stopBy`): `load` (the room's player began loading something
else, which gets the connection; it picks up after), `stream` (a stream started, which gets
the bandwidth), `share:<why>` (a download alongside the stream gave way), `stream-only`, `delete` (its
copy was deleted) or `store` (the copies' store was switched).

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

Each room page posts one `page` row when it starts (`reason: start`): its device id, the
web build it started on, the copies store, and the User-Agent, which the server takes from the
request. A tab still open after a deploy sends one more (`reason: stale`) when it first sees the
server's new build, and the log marks it `STALE(server …)`: a tab that needs a reload. An uncaught
error in one of this server's scripts posts a `jserror` row (the file, line, message and first stack
lines, with query strings taken out and other sites' addresses cut to the site), the first time and
again at its 10th and 100th, at most 12 per page. A `play` row also says the sound asked for (`audioPick`), the one heard (`sound`,
`soundLang`) and the subtitle on (`sub`).

The server logs a party room's own changes too: `timeline … op=… item=… pos=… phase=… why=…` for each
load, play, pause, seek, stall and end (where the room left an item: `from=<item>@<s>`; what a play or
pause came from: `via=button`, `picture` (a click on it), `refocus` (a click that also brought the window
to the front), `key` or `media` (a media key or headset)), `shows …` for
an edit of the room's shows (`+`/`-` a show, `next=<old>><new>`), and `stream-only` when a viewer
turns Streaming only on or off. `gif search key given user=… key-id=…` says who got the host's KLIPY key, once
per person and key (`key-id` is a random name for it, never the key).
`player … user=… ok -> stalled eta=6` is a viewer's own player going into or out of trouble (`stalled`, `failed`; `low`, coming in slower than it plays, only as what came before),
with the seconds it gave until that's over. Each page says this in its `copy-state` frame, and
the others' status line shows it.
`call still … user=… <who> 7.0 s, sound too` (a `callevent` row as well): that person's picture stood
still on this screen for that long, said once it moved again, and whether their sound had stopped with it.

## Field names and units

A row's fields are `PlayerRow` in `watchparty/telemetry.py`; a name ending in `Ms`, `Mb` or `Kbps` is
in milliseconds, 10^6 bytes or 1000 bit/s. Those whose meaning the name doesn't give:

| Field | Rows | Meaning |
| --- | --- | --- |
| `item`, `itemId` | rows about one title; `itemId` on `play`, `copy`, `copyevent` | The title as shown, and Jellyfin's item id. |
| `deviceId` | `page`, `stall`, `sample`, `play`, `storage`, `copies` | The id a browser keeps and signs in to Jellyfin with (`wproom-…`): two browsers of one viewer read as two. |
| `rateKbps` | `copy` | The run's average rate: what it saved over how long it took. |
| `rateKbps` | `copyshare` | The pace the download is held to beside the stream (`mode` `mid`); 0 when it isn't held (`tail`). |
| `pipeKbps` | `copyshare` | What the connection brings the stream: the median of its recent measurements. |
| `contentKbps` | `copyshare` | The stream's own bitrate, over its last 10 pieces. |
| `mb`, `fromMb`, `expectMb` | `copy` | On disk when the run ended, on disk when it began, and the size expected of the whole copy. |
| `pausedMs` | `stall` | How much of the stall's `durationMs` the video was paused. |
| `serverCheck` | `copy` | The copy was accepted on the server's check of its file, not the tab's own. |
| `persisted` | `storage`, `copies` | The browser granted persistent storage: it won't clear the site's data by itself to make room. |

## The server's access log

Each request's line in `watchparty.log` says how long it took, in seconds, right after the bytes
sent: `"GET /config.json HTTP/1.1" 200 1173 0.000812s "referer" "agent"`. The line is written when
the response ends, so a WebSocket's (`/ws`, `/probe/ws`) is how long the socket was open and a
`/copies/file` download's how long it ran. A `200 0` is an aborted response, not an empty one.
Passing health checks aren't logged. The address it starts with is the viewer's, as **Viewer address
header** in `/admin` tells it; without that header, or with no address in it, the one that connected
(the proxy's).

## Round trip

Two independent measurements, neither of which needs Tailscale. The first is the page's own probe:
the fastest of its last 3 `GET /healthz`, over the same path as the media (`probeMs` on `sample`
rows). The second: the server pings each chat WebSocket every 10 s and times the browser's
automatic pong, the median of the last 6 pings ± the mean change between consecutive pings
(jitter); a call's `call-stats` rows carry it (`chatRttMs`, `chatJitterMs`).

## Call rows

In a call, each page reports on every other caller about every 30 s (`callstats` rows): the round
trip, loss, rates and picture sizes each way, the quality limits in force and that viewer's own
quality settings, the layout, and who the other caller is. `callevent` rows are joins, camera
fallbacks and errors; `call` rows are the calls themselves, with who was in them. The fields are
`StatsReport`, `EventReport` and `CallDetails` in `watchparty/call/calltel.py`. `avSkewMs` is how far
the other caller's voice plays from their picture on this screen: positive when the voice is ahead,
negative when it is behind.

## The relay probe

**Measure a relay through this server during calls** (`/admin` → Calls, config `relayProbe`, off by
default) answers whether calls could go through this server instead of browser to browser. Its
HTTPS address carries only HTTP and WebSockets (so do a Cloudflare Tunnel hostname and Tailscale
Serve), so a relayed call would ride TCP, where one lost packet holds back everything behind it; a
direct call rides UDP and skips it. While it is on, each caller's page also sends voice-sized test
packets (160 bytes every 20 ms, about 64 kbps each way) over a WebSocket to `/probe/ws`, which
echoes them. Every 30 s the page sums up how they came back on its `callstats` rows:

| Field | Meaning |
| --- | --- |
| `relayP50`, `relayP95`, `relayP99`, `relayMax` | The round trip to this server and back, in ms: the typical packet, the worst 5%, the worst 1%, the worst one. |
| `relayGapMs` | The longest wait between two packets coming back. 20 is perfect; 1000 or more is a voice cutting out. |
| `relayLate` | Packets that took 150 ms longer than the typical one: a voice would have skipped them. |
| `relayLost`, `relayReopens` | Packets that never came back, and how often the socket went silent for 2 s and was opened again. |
| `relayN` | Packets that came back in those 30 s (1500 when none is missing). |

The **Relay probe** column of the Calls table on `/admin`'s Dashboard shows it per person next to
the direct call's round trip. A call between two people through the server would take about one's
`relayP50` plus the other's: compare that with the pair's `rttMs`. The probe changes nothing about
the call itself.

## Emote sets on the server

Changes apply live; no server restart needed. Reaction-set changes reach clients the next time
they join a room. Emote sets are resolved **on the server**: it fetches each configured 7TV set, merges them
in order (first set wins on a name conflict), and serves the result at `/emotes.json`. A
background poll refreshes every 20 minutes (`/admin` → Chat, **Check 7TV every**), and when the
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
server can reach 7tv.io. If one set fails to fetch, the server keeps serving that set's last
known-good contents rather than blanking it.

Browsers get only the pictures from 7TV (`cdn.7tv.app`). Each fetches them once the page has loaded,
three at a time and at most 300, the viewer's recent ones first (`warmEmotes` in `chat-overlay.js`). 7TV lets
a browser keep a picture for a year, so later visits download nothing.

## Party copies: the server side

What each viewer sees is in the help page; this is what the server does.

- **What gets downloaded is Jellyfin's own decision for that browser.** A file the browser plays
  as is comes down byte for byte (`/Items/{id}/Download`, so the account's *Allow media
  downloading* permission applies; resumes after a stop). Anything else gets one converted file:
  the picture copied untouched, the sound converted to AAC stereo (most movies are mkv with
  AC3/EAC3/DTS/TrueHD, which no browser plays). A conversion runs at ~80x real time on the
  server, which keeps it (the copy cache); a download of it that stops part-way resumes from that
  same file, and starts over only if the server has fetched the conversion again since. Dolby Vision with an HDR10 base layer is
  copied; DV with no fallback, and codecs the browser can't decode, are re-encoded by the server
  (slower, lower quality).
- **Quality** (per room, in Settings → Downloads; 2026-12-11): *Auto* (default), *Original
  quality*, or a level from the stream's list (40, 20, 10, 8, 6, 5, 4, 3, 2 Mbps). A level asks
  Jellyfin for the same file capped at that bitrate and a width (4K from 20 Mbps, 1080p from 4,
  720p below), so anything well over it is re-encoded by the server as it downloads: at 5 Mbps
  about 4.4 GB for two hours instead of the original's median 19 GB, at ~7x real time. HDR comes
  out SDR (Jellyfin's VideoToolbox path does that even for HDR screens), and grainy films look a
  little softer (VMAF at 5 Mbps on five films, 2026-10-18: 96–97 on most, 93–95 on grainy ones;
  the other levels are unmeasured). A file under 1.33x the cap (most episodes) comes down as it is.
  Each level is its own conversion on the server, so viewers share one only at the same level.
  *Auto* takes the highest level the connection usually carries with 30% to spare, never past
  5 Mbps (5 Mbps until anything is measured), when a copy or a movie in pieces begins; that item
  keeps its level from then on (another level would be another conversion, and its parts would
  go). (Before 2026-12-11: *Smaller*, 5 Mbps, the default; a stored Smaller is now Auto.)
- **The connection to the server** is measured by the browser from what it downloads itself
  (`wp_link` in localStorage, every room's): a copy at full speed from the server's cache or an
  original as it is, a movie's part at full speed, and the stream's speed test against Jellyfin.
  Nothing held to a pace or waiting for a conversion counts. One sample per source per 5 minutes,
  the last 30 within 30 days; "usual" is their median. A room page's stream cap comes from it too:
  the last 3 minutes' if any, else, with two samples or more from the last 3 days, their median or
  the usual, whichever is lower. Only otherwise does the page's first load take the 2 MB speed test
  before PlaybackInfo. Settings and the room bar's Quality show it
  and mark the level that fits. Two stalls the connection caused (`network-starved`) within 3
  minutes of one item bring a pop-up, once per item, with the speed right now and a level that
  fits it.
- **One conversion at a time, server-wide.** Jellyfin writes a conversion whole into its
  transcode cache (ffmpeg runs ahead at ~80x) and serves the download from there, so a conversion
  in progress holds about the movie's size on the server — a 4K movie is 50–80 GB. The page
  therefore books the watchparty server's single conversion slot (`/copies/slot`, checked against
  the viewer's Jellyfin sign-in) before it starts one; anyone else's conversion waits until that's
  done. Originals (`/Download`) never touch the cache and
  need no slot. When a download ends (saved, failed or stopped) the page stops the encoding,
  which deletes Jellyfin's file (Jellyfin itself would keep it until its daily *Clean Transcode
  Directory*) and frees the slot. A closed tab stops renewing the booking: after 90 s the server
  frees the slot and stops that encoding itself, with the viewer's own token (held in memory only
  while the booking lives).
- **One conversion, every viewer (the copy cache).** The watchparty server fetches a conversion
  from Jellyfin once, at full speed, into `copies/` on its data volume, and every viewer whose
  browser asks for the very same one (same file, sound track, codecs and quality) downloads it from
  there, while it's still being fetched too, and no slot is needed. Once the whole file is in, the server stops
  Jellyfin's encoding (deleting Jellyfin's file) and frees the slot for the next conversion, however
  slowly the tab reads on. Who may download a cached copy is asked of Jellyfin with each viewer's own
  sign-in. The cache is capped by **Copy cache** in `/admin` → Party rooms (default 40 GB; least recently read
  first, never one being read) and keeps 20 GB of the disk free beyond Jellyfin's file and its own,
  else that conversion comes from Jellyfin directly as before. A restart drops a conversion that's
  only part fetched. Originals are never cached. A tab in the background that hasn't played anything
  can't check a finished copy itself (Chrome loads no video there): a copy read from the cache is
  then saved on the server's own check of that file (whole, the item's length, every byte here), so
  the episodes queued behind it download too; one fetched from Jellyfin directly waits for the tab.
- **During a call,** episodes downloaded ahead and movies in pieces are paced (half of what the
  connection brings, at most 16 Mbit/s): a bulk download fills the connection and the call backs off
  for it. Paced, a download asks for half a second's worth at a time (about two rows a second
  in the access log; Jellyfin's activity log gets one row each time a download starts or goes on, as
  only the first request of an original is a `/Download`, the rest `/File`): Chrome takes in about
  60 MB of a response that nobody reads, so reading one slowly doesn't slow it down. Each of those
  also says what the connection brings, looked at every 4 s. A conversion straight from Jellyfin (no copy cache) can't be asked for in stretches and is only
  read slowly. A download you picked yourself stays at full speed, and so does a movie with less than
  two minutes here.
- **Notices (optional):** with an ntfy server set (`/admin` → Notifications), the server pushes one ntfy message per
  conversion milestone: *started* (or *converting again*, for the same copy within 15 min), *ready*
  (saved and checked), *stopped*, *failed* (with the reason), and *stopped checking in* (the tab
  closed, reloaded or slept). Originals don't book the slot, so they send nothing.
