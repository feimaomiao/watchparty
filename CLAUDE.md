# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# watchparty

Party rooms for Jellyfin: a synced player with chat + voice/video call, a standalone app beside
Jellyfin (aiohttp server on :8770, Docker). Jellyfin is the library, the streams and the sign-in;
nothing is injected into jellyfin-web (that mode was removed 2026-12-11).
Durable project knowledge (incidents, gotchas, what's deployed) lives in this project's
auto-memory (`MEMORY.md`). Docs: `README.md` is for the host (features, setup, self-hosting, settings,
security); `web/help.html` (served at `/help.html`, linked from the homepage and rooms) is the viewers'
guide, so a user-visible feature change updates it; `docs/telemetry.md` holds telemetry rows, log
lines and server internals; `docs/development.md` the test layers and the file layout.

## Setup and tests

    uv sync                          # .venv on Python 3.13 (.python-version) from uv.lock: aiohttp + the dev group
    npm install                      # dev-only: Playwright for the real-time harnesses / e2e, prettier
    .venv/bin/pre-commit install && git config blame.ignoreRevsFile .git-blame-ignore-revs

Python dependencies live in `pyproject.toml` (`dependencies` for the server, the `dev` group for
pytest, websockets, ruff and ty) and are locked in `uv.lock`: add one with `uv add <pkg>` (or
`uv add --dev <pkg>`) and commit both files. The Docker image installs from `uv.lock` too.

`./run-tests.sh` runs every automated check (`--no-browser` skips the Chrome harnesses). Its
layers, run one at a time:

- **Type check** (ty, `[tool.ty]` in `pyproject.toml`): `.venv/bin/ty check` over `watchparty/`
  and the launcher. Fix what it finds in the code; no blanket ignores (as with `# noqa`). A module
  global that a function sets (`global X`) is declared with its type at module level.
- **pytest** (`tests/server/`): `.venv/bin/pytest -q`, or one test with
  `.venv/bin/pytest tests/server/test_call.py -k name`. `tests/server/helpers.py` starts a real
  server on port 0 and holds the chat socket's shared steps (`join`, `recv_type`, `call_join`).
- **Node unit tests** (`tests/web/`): `node tests/web/test-overlay-logic.js` (also `test-call-`, `-relayprobe-`,
  `-room-`, `-telemetry-`, `-localcopy-` and `-localcopy-roll-logic.js`). Plain
  `assert`; they test what each browser module exports under `module.exports`.
- **Headless Chrome harnesses** (`tests/harness/render-*.html`): each one sets `document.title` to
  `*_OK` or `*_FAIL: reasons`. `run-tests.sh` loads them with `--virtual-time-budget`, which is
  required (the run does not work without it). They load the modules from `../../web/`, after
  setting a stub `window.__wpHost` (the room page's contract) as room.js would.
- **Real-time harnesses** (`tests/harness/realtime-*.html`, real WebRTC):
  `node tests/harness/run-realtime.js [file]`. Exit code 2 means Playwright is missing, and
  `run-tests.sh` reports it as SKIPPED.

Manual end-to-end checks, not part of `run-tests.sh` (their headers have the details):
- `node tests/e2e_call/e2e_call.js`: run it for any call change before deploying. It is the only
  test that runs the real server, overlay and `call.js` together. `relayprobe_check.js` beside it
  is the relay probe in a real two-Chrome call (its numbers on each caller's `call-stats` rows).
- `tests/e2e_jellyfin/admin_login.py`: `/admin`'s Jellyfin-administrator sign-in against a real
  Jellyfin (the throwaway one). Run it for any change to `identity.jellyfin_admin_login` or
  `admin.py`'s sign-in. `tests/e2e_room/home_profile.js` is Settings → You (name, color, picture)
  and the admin link against the same Jellyfin (real Quick Connect sign-in).
- `tests/e2e_jellyfin/throwaway_jellyfin.sh`: the throwaway Jellyfin the checks above (and
  `tests/e2e_room/`) run against.
- `tests/e2e_sim/*.js` (`bash tests/e2e_sim/run.sh` for all, ~20 min; `lib.js` lists them): real
  incidents replayed with plain headless Chrome over raw CDP. Use these, not Playwright, for
  anything about a background tab (Playwright pages are always "visible") or autoplay (the
  Playwright tests allow it), and `flaky.js` for a link that cuts, hangs or goes quiet.
- `node tests/e2e_hls/stream_restart.js` (needs ffmpeg, no Jellyfin): run it for any change to how the
  room times or seeks a Jellyfin stream, and for a new hls.js.
- `tests/deploy_smoke.py`: runs after a deploy, against the live server. It needs
  `WP_SMOKE_TOKEN`.

**CI** (`.github/workflows/ci.yml`, `docs/development.md` → CI): every pull request and push to main
runs the lint, `./run-tests.sh` (browser harnesses included, on Linux) and a `docker build`; a
skipped layer fails it. A green push to main publishes the image (`ghcr.io/<owner>/<repo>:latest`
and `:sha-<commit>`, amd64 + arm64); nothing deploys from CI, and the repository has no self-hosted
runner (a fork's pull request could run anything on one). Hosts pull the image, so run the manual
checks above before merging.

Run the server locally with `.venv/bin/python watchparty_server.py` (the launcher; the code is the
`watchparty/` package) and `--config <dir>/config.json` (also `--host`, `--port`). Every setting
is a `config.json` key edited in `/admin` (`config.py` validates them; README → Settings); the
server reads no env vars of its own. `{"jellyfinAuth": false, "adminPassword": "…"}` makes it trust
the `user` name in each hello, so it runs without a Jellyfin. The server finds its own route to
Jellyfin (`identity.JellyfinFinder`: `jellyfinServerUrl`, else `jellyfinPublicUrl`, else the local
guesses, matched by Jellyfin's server Id) and sets `identity.JELLYFIN_URL`.

## Before every commit: lint, format, test

Every commit and every merge goes through pre-commit (`.pre-commit-config.yaml`), on the staged
files: pre-commit-hooks' file hygiene (whitespace, final newlines, conflict markers, config syntax,
private keys, large files), `ruff check --fix` + `ruff format` (`ruff.toml`, line length 120),
`prettier --write` (`.prettierrc.json`), then `./run-tests.sh --no-browser` (ty + pytest + Node;
skipped for docs-only commits). A fixer that changes a file fails the commit: review, stage, commit
again. While it runs, pre-commit sets the unstaged edits to tracked files aside and puts them back, so
commit from your own worktree, not a checkout another session is editing. The tests find the main
checkout's `.venv` from a worktree; the hooks' own tools live in `~/.cache/pre-commit`.

- Never commit with `--no-verify`, and never weaken `ruff.toml` / `.prettierrc.json` /
  `.prettierignore` / `.pre-commit-config.yaml` (its `&vendored` exclude included) or add a `# noqa` to get a
  commit through: fix the code. A rule that is
  genuinely wrong for this code gets changed in its own commit that says why.
- Format before staging if you like (`.venv/bin/pre-commit run --files <files>`, or
  `.venv/bin/ruff format` / `npx prettier --write`); the hooks fix what is left. Ruff's and prettier's
  versions in `.pre-commit-config.yaml` follow `uv.lock` / `package-lock.json`
  (`tests/server/test_precommit.py`).
- The hook runs only the fast layers. Run the full `./run-tests.sh` (browser harnesses) for any
  change under `web/`, and the manual e2e checks listed below where they apply, before merging.
- Never reformat a vendored library (`.prettierignore`): `web/rnnoise-NOTICE.txt` pins
  `rnnoise-worklet.js`'s sha256, and the others are kept as upstream ships them.
- If the hooks are missing in a clone (no `.git/hooks/pre-commit`), set them up (above; a clone that
  still has `core.hooksPath` set needs `git config --unset core.hooksPath` first)
  before the first commit.

## Architecture

**Layout**: `watchparty/` is the server package, `web/` is exactly what the server serves (flat,
because it is one flat URL space and each module loads its siblings from beside itself), and
every test is under `tests/` (`server/` pytest, `web/` Node, `harness/` browser pages,
`fixtures/`, `e2e_*/`). `docs/development.md` → File layout lists every file.

**Server**: one aiohttp app on one port. `watchparty/app.py` holds `create_app()`, which
wires everything and takes injectable fakes (Jellyfin checks, ffmpeg, notifier, `*_path=None`
for in-memory state; tests rely on these), `make_app()` (the production wiring, reading
`settings.*` at call time) and `main`. The modules, by folder (`chat/`: hub, stickers, emotes,
emotepoll; `call/`: calls, relayprobe, calltel; `room/`: rooms, party, timeline; `media/`: copies, fmp4,
subsync; shared ones at the package root), imported as
`from watchparty.chat import hub`:
- `hub.py`: `Hub` holds the chat WebSocket (`/ws`), one `Room` per party room (group id
  `room:<id>`; a hello for anything else gets `bad-hello`). The first frame is `hello`, and with Jellyfin auth on, the
  user is whoever the hello's Jellyfin token belongs to (`identity.Identity`, `Hub.ident`, which
  the HTTP routes share). Later frames go through `Hub._frames` (`{type: handler}`, each
  `(conn, frame, raw)`). `calls.py` (`CallRelay`, `Hub.calls`) only relays call signaling; media
  always goes browser to browser (a mesh; the one call path since 2026-12-10, when LiveKit was
  removed). call-ok hands each caller its ICE servers: the STUN list from `/admin` (config
  `callStun`, one built in) plus an optional TURN relay from the environment (`calls.Turn`).
  `relayprobe.py` (`/probe/ws`, config `relayProbe`) only measures what a call relayed through
  this server over a WebSocket would feel like; it carries no call.
- Party rooms: `party.py` is a room's own state (`PartyRoom{timeline, meta, shows}` = `Room.party`);
  `rooms.py` is their lifecycle (`PartyRooms` = `Hub.parties`: the
  hello's admission, create, Edit room, delete, the homepage list) and HTTP; `timeline.py` is the
  playback timeline. `HistoryStore` (hub.py) saves chat + each room's `party` section.
- HTTP endpoints: `/config.json` and `/emotes.json` (7TV sets via `emotes.py`, polled in
  `emotepoll.py`); `/telemetry` (`telemetry.py`); `/copies/slot`, `/copies/rooms`, `/copies/file`
  and `/copies/index` (`copies.py`; `fmp4.py` indexes a conversion's
  fragments so a movie can come in pieces); `/subsync` (`subsync.py`, ffsubsync jobs); `/rooms.json`, `/rooms`, `/profile`, `/profile/picture` and `/pictures/<id>.jpg` (`rooms.py`; Settings → You has no chat socket); `/admin`
  (`admin.py`: for Jellyfin's administrators only. A browser gets a session cookie from
  `/admin/session`, for the Jellyfin token it has on this site (`identity.check_admin_token`) or a
  name + password typed into the sign-in page (`identity.jellyfin_admin_login`); a script sends
  those as HTTP Basic. The `adminPassword` setting, a scrypt hash, counts only with `jellyfinAuth`
  off. A save applies live (`admin.apply_settings`); secrets are write-only). `wire.py` cleans frames (and `read_json_body` / `read_json_object`),
  `stickers.py` holds the sticker rules, `settings.py` the command-line paths (`parse_args`, `beside_config()` for state
  files), `assets.py` the served web files (`WEB_ASSETS`, `web_build()`).
- `config.py`, `profiles.py` (per-user nick/color/picture id; the JPEGs are files in `pictures/`), `calltel.py` (call telemetry) and
  `HistoryStore` persist JSON beside `config.json`, written with `jsonfile.write_json`
  (atomic).
- A value tests monkeypatch is read through its home module at call time (`identity.JELLYFIN_URL`,
  `settings.WEB_DIR`, `wire.now_ms()`), never `from x import`ed by value.

**Browser**: plain ES5-style IIFEs in `web/`, with no build step, all on this server's own pages
(the homepage and `room.html`). `room.js` sets `window.__wpHost` and then loads `chat-overlay.js`,
which runs the WS client (over the room's own socket, `__wpHost.socket()`) and the chat/dock UI
(it does nothing on a page without `__wpHost`). It loads its sibling modules once each
(`loadScriptOnce`). Each module owns its own lifecycle and exposes a `window.__wp*` handle:
- `call.js` (`__wpCall`): WebRTC mesh, quality tiers, RNNoise voice isolation
- `local-copy.js` (`__wpLocalCopy`): party copies, downloaded ahead
- `stall-telemetry.js`: playback telemetry of the room's player

`window.__wpHost` is the room page's contract with the modules (see the comment in
chat-overlay.js and room.js): `group()`, `user()`, `token()`, `apiClient()` (a small shim of
jellyfin-web's ApiClient: token, URLs, user and device ids), `nowItem()`, `stream()`, the room's
settings and prefs, `callSlot`/`picture`/`duck` and the like. Modules read it at call time, never
at load.

`room.html` is the party room page (`room.js`). Big files are split into parts that load beside
them and share one namespace: room.js + `room-sync/shows/home/player.js` (`window.__wpRoomApp`,
loaded in order), chat-overlay.js + `overlay-call.js`, `overlay-stickers.js` (`__wpOverlayApp`,
loaded before the second half of `start()`), call.js + `call-photos.js`, `call-relayprobe.js` and local-copy.js + `local-copy-dialog.js`, `local-copy-roll.js` (movies in pieces)
(`__wpCallApp`, `__wpLocalCopyApp`, loaded when first needed). State a part changes lives on the
namespace; a part aliases the core's helpers once and calls other parts through it.

Some pure helpers are copied into several modules on purpose, because each module loads on its
own. The Node tests check that the copies agree, so when you change one, change them all.

**Adding a served web file**: put it in `web/`, add it to `WEB_ASSETS` in `watchparty/assets.py`
(the server only serves files on that list) and to your deploy's file list, if it has one.
The Dockerfile copies `web/` and the `watchparty/` package whole and pre-compresses every
`.js/.css/.html/.wasm` in `web/`, so it needs no edit; a new **Python** module only has to go on
that deploy list (a new folder needs its `__init__.py` there too). Nothing but served
files and their NOTICEs may live in `web/`. `tests/server/test_manifest.py` checks all of this
(it fails until they agree).

## Deploying

How this copy is deployed is the host's own and stays out of the repo: put it in
`CLAUDE.local.md` (gitignored, loaded beside this file). The image is the `Dockerfile`, published by
CI (`docker compose pull && docker compose up -d` takes the newest); a deploy
that copies files rather than the whole checkout must carry `Dockerfile`, `pyproject.toml`,
`uv.lock`, `watchparty_server.py`, the `watchparty/` package and `web/`, or the container
crash-loops. `tests/server/test_manifest.py` checks such a file list (a bash `FILES=(...)` and
`VERIFY_PAIRS=(...)`) when `git config watchparty.deployConf <path>` (or `WP_DEPLOY_CONF`) names it.
A room tab open across a deploy offers a reload (its build differs from the server's).
