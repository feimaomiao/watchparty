# Development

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
- `node tests/e2e_call/relayprobe_check.js`: the relay probe in a real call. The real server with
  the probe on, two Chromes in a call: each caller's `call-stats` rows carry the probe's numbers
  beside the direct call's, and the probe's Worker ends when the caller leaves. About a minute and
  a half; the same ports as `e2e_call.js`.
- `.venv/bin/python tests/e2e_syncplay/admin_login.py`: `/admin`'s Jellyfin-administrator sign-in
  against a real Jellyfin (the throwaway one below; `WP_SPTEST_URL` for another): an administrator
  gets in, a viewer and a wrong password don't, a Jellyfin that is down is a 503 and no wrong
  sign-in, and the check leaves no session or device behind in Jellyfin. Also the browser's way in
  (`/admin/session`): a real administrator's token and a typed sign-in each open a session, a
  viewer's open none.
- `node tests/e2e_room/home_profile.js`: the homepage's name and color, and the Server settings link,
  against the real server and a real Jellyfin sign-in (the throwaway's two accounts; no media
  needed): saved by the server and drawn from its answer, heard at once by a room open in another
  tab, and the link there for the administrator only. Under a minute.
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
- `tests/e2e_syncplay/localcopy.js` is retired (2026-12-07: Jellyfin pages have no party copies now).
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
  admin.py                      # /admin, for Jellyfin's administrators: sessions, the sign-in page, the page
  telemetry.py                  # telemetry sink, live view (/live.json), RTT, the tailscale sampler
  chat/
    hub.py                      # the chat WebSocket: Hub, Room, HistoryStore
    stickers.py                 # sticker rules (the server owns the board)
    emotes.py, emotepoll.py     # 7TV set fetch/merge/hash + EmoteCache; the poll
  call/
    calls.py                    # call signaling relay (CallRelay)
    relayprobe.py               # the relay probe: test packets through this server, timed by callers' pages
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
  call-photos.js, call-relayprobe.js   # its parts, loaded when needed: call photos; the relay probe
  local-copy.js                 # party copies: download ahead, play the copy (PlaybackInfo rewrite, OPFS/folder store)
  local-copy-dialog.js          # its manager dialog, loaded at the first open
  local-copy-roll.js            # its movies in pieces: parts within a storage budget, hls.js loaders (party rooms)
  help.html                     # the viewers' guide (served at /help.html; linked from the homepage and rooms)
  room.html, room.js, room.css  # the party room page: Quick Connect, player, sync, subtitles (served at /room/<id>)
  room-sync.js, room-shows.js, room-home.js, room-player.js, room-info.js   # room.js's parts, loaded in order
  rnnoise-worklet.js, rnnoise*.wasm      # vendored RNNoise, voice isolation (rnnoise-NOTICE.txt)
  hls.min.js                    # vendored hls.js 1.7.4 (hls-NOTICE.txt)
  subtitles-octopus*.js/.wasm   # vendored @jellyfin/libass-wasm 4.2.4, ASS/SSA renderer (libass-wasm-NOTICE.txt)
  libpgs.js, libpgs.worker.js   # vendored libpgs 0.9.0, PGS renderer (libpgs-NOTICE.txt)
  material-icons.woff2          # vendored icon font: the room page's, and the overlay's on every page (material-icons-NOTICE.txt)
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
run-tests.sh                    # every automated check (see above)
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
