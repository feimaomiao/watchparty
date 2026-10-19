# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# watchparty

SyncPlay chat + voice/video call overlay for Jellyfin (aiohttp server on :8770, Docker).
Standalone repo since 2026-10-10 (previously nested at `~/ops/watchparty`).
Durable project knowledge (incidents, gotchas, what's deployed) lives in this project's
auto-memory (`MEMORY.md`); `README.md` is the user-facing doc (env vars, features, security).

## Setup and tests

    python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
    npm install                      # dev-only: Playwright for the real-time harnesses / e2e

`./run-tests.sh` runs every automated check (`--no-browser` skips the Chrome harnesses). Its
layers, run one at a time:

- **pytest** (`tests/`): `.venv/bin/pytest -q`, or one test with
  `.venv/bin/pytest tests/test_call.py -k name`. `tests/helpers.py` starts a real server on port 0.
- **Node unit tests**: `node web/test-overlay-logic.js` (also `test-call-`, `-abr-`, `-dash-`,
  `-telemetry-` and `-localcopy-logic.js`). Plain `assert`; they test what each browser module
  exports under `module.exports`.
- **Headless Chrome harnesses** (`web/render-*.html`): each one sets `document.title` to `*_OK`
  or `*_FAIL: reasons`. `run-tests.sh` loads them with `--virtual-time-budget`, which is
  required (the run does not work without it). `render-test-theme.html` needs
  `web/fixtures/fetch-themes.sh`.
- **Real-time harnesses** (`web/realtime-*.html`, real WebRTC): `node web/run-realtime.js [file]`.
  Exit code 2 means Playwright is missing, and `run-tests.sh` reports it as SKIPPED.

Manual end-to-end checks, not part of `run-tests.sh` (their headers have the details):
- `node tests/e2e_call/e2e_call.js`: run it for any call change before deploying. It is the only
  test that runs the real server, overlay and `call.js` together.
- `tests/e2e_syncplay/{rejoin,localcopy}.js`: drive the real jellyfin-web against a throwaway
  Jellyfin (`throwaway_jellyfin.sh`). Run localcopy on the laptop's own Docker with
  `build_ffmpeg.sh`.
- `tests/deploy_smoke.py`: runs after a deploy, against the live server. It needs
  `WP_SMOKE_TOKEN`.

Run the server locally with `.venv/bin/python watchparty_server.py`. Config comes from env vars
(README → Environment). `WATCHPARTY_JELLYFIN_AUTH=off` makes the server trust the `user` name in
each hello, so it runs without a Jellyfin.

## Architecture

**Server**: `watchparty_server.py`, one aiohttp app on one port. `create_app()` wires
everything and takes injectable fakes (Jellyfin checks, ffmpeg, notifier, `*_path=None` for
in-memory state); tests rely on these. `make_app()` is the production wiring. Its parts:
- `Hub` holds the chat WebSocket (`/ws`): one `Room` per SyncPlay group id. The first frame is
  `hello`, and with Jellyfin auth on, the user is whoever the hello's Jellyfin token belongs to
  (`/Users/Me`). Frames dispatch on `type`: chat, react, nick/color, typing, stickers, and
  call signaling (`call-*`, `rtc`, photo frames). The server only relays call signaling. Media
  goes P2P (mesh), or through LiveKit when the call is routed to the SFU (`Sfu`, proxied at
  the SFU path).
- HTTP endpoints: `/config.json` and `/emotes.json` (7TV sets via `emotes.py`, polled);
  `/telemetry` (sink) and `/live.json` (the admin dashboard widget, Jellyfin-admin token);
  `/copies/slot` and `/copies/audio` (party copies: one conversion at a time, and a live
  ffmpeg audio track); `/admin` (password-gated, server-rendered HTML).
- `config.py`, `profiles.py` (per-user nick/color), `calltel.py` (call telemetry) and
  `HistoryStore` (chat history) persist JSON beside `WATCHPARTY_CONFIG`.

**Browser**: plain ES5-style IIFEs in `web/`, with no build step. They are injected into
jellyfin-web (JavaScript-Injector loader from `/admin`). `chat-overlay.js` is the entry point:
it detects the page's SyncPlay group, runs the WS client and the chat/dock UI, and adapts to the
host Jellyfin theme. It loads its sibling modules once each (`loadScriptOnce`). Each module owns
its own lifecycle and exposes a `window.__wp*` handle:
- `call.js` (`__wpCall`): WebRTC mesh/SFU, quality tiers, RNNoise voice isolation
- `local-copy.js` (`__wpLocalCopy`): party copies, downloaded ahead; it rewrites PlaybackInfo
  so the player plays the local copy
- `stall-telemetry.js`, `abr-lite.js` (needs `window.__jfPM` from the ops repo's jellyfin-web
  patch), `dash-live.js` (admin dashboard widget)

Some pure helpers are copied into several modules on purpose, because each module loads on its
own. The Node tests check that the copies agree, so when you change one, change them all.

**Adding a served web file**: it must go in `_WEB_ASSETS` in the server (the server only
serves files on that list) and in the deploy `FILES=` list (+ `VERIFY_PAIRS`). If the page loads
it, also add it to the Dockerfile `gzip` line. `web/` is COPY'd whole; a new **Python** module
needs its own Dockerfile `COPY`.
