# Development

```bash
uv sync                                   # .venv (Python 3.13) from uv.lock, with the dev group
npm install                               # React, Vite and Tailwind (the build), Playwright, tsc, eslint, prettier, c8
npm run build                             # web/dist/, what the server serves
.venv/bin/pre-commit install              # the commit hooks (.pre-commit-config.yaml); worktrees share them
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

## Running locally

Node 22.18 or newer (of 24, 24.2) builds the pages and runs their tests. Start the server directly from the checkout:

```bash
.venv/bin/python watchparty_server.py --config /tmp/wp-dev/config.json --port 8770
```

`npm run watch` builds `web/dist/` again at every change in `web/`; reload the page to see it (no server restart).
Without a build the server stops with a line that says so, and with an old one it warns.

Two ways to develop locally, depending on what you are working on:

- **Without Jellyfin** (fast loop for `/admin`, `/config.json`, `/emotes.json`, `/ws` clients,
  and server/harness work): put `{"jellyfinAuth": false, "adminPassword": "dev"}` in your dev
  `config.json` before starting. The server hashes `adminPassword` on start and trusts the `user`
  name in each `/ws` `hello` (and `X-Watchparty-User` on HTTP routes). Note that `/` and
  `/room/<id>` still require `jellyfinPublicUrl` in the browser (Quick Connect sign-in and media
  items come from Jellyfin), so interactive room/player work needs a Jellyfin.
- **With the throwaway Jellyfin** (full interactive rooms, playback, Quick Connect, party copies,
  and `tests/e2e_room/`): run `bash tests/e2e_jellyfin/throwaway_jellyfin.sh up` with local Docker.
  It starts Jellyfin on `http://127.0.0.1:18096` (it prints the address) with generated test movies/episodes and two
  accounts (`wp-alice`, an admin, and `wp-bob`, password `wp-e2e-test`). It picks the
  image's platform itself (the docker host's own, but `linux/amd64` on an arm64 VM that advertises SME, where Jellyfin's arm64 image dies;
  `WP_SPTEST_PLATFORM` overrides it). Open `/admin`, sign in as `wp-alice`, and set **Jellyfin address** to
  that address. Each `up` starts with a new Jellyfin and keeps the movies; tear all of it down with
  `bash tests/e2e_jellyfin/throwaway_jellyfin.sh down`.

### Testing in several worktrees at once

Nothing needs arranging: every script's servers listen on ports the system picks (`freePort()` in
`tests/toolchain.ts`), and each worktree has a throwaway Jellyfin of its own, which the scripts find by
themselves (`tests/e2e_jellyfin/instance.ts`).

- `throwaway_jellyfin.sh up` takes the first free one of two (`wp-sptest` on 18096, `wp-sptest-1` on 18196).
  With both taken it names the worktrees that have them and stops; `WP_SPTEST_MAX` allows more, on a machine
  that can convert that much video at once. `down` removes this worktree's only: run it when you are done, or
  the next worktree waits for you. One whose worktree is gone, or that is stopped, is free to take.
- Within one worktree, one script at a time uses its Jellyfin (a second one stops and says so): they sign in
  as the same two people.
- `WP_SPTEST_URL` points the scripts at a Jellyfin somewhere else, such as one tunnelled from another host.
- They still share the processor. A check with real timing that fails only while another worktree is testing
  is worth one run on its own before you look for the bug.

## Pre-commit hooks

The commit hooks are [pre-commit](https://pre-commit.com) (`.pre-commit-config.yaml`, in the dev
group), on every commit and every merge, over what is staged: file hygiene from
[pre-commit-hooks](https://github.com/pre-commit/pre-commit-hooks) (whitespace, final newlines, line
endings, conflict markers, YAML/TOML/JSON/XML syntax, private keys, files over 4 MB, case-only name
clashes, shebangs), `ruff check --fix` + `ruff format` (`ruff.toml`), `prettier --write`
(`.prettierrc.json`), then the build, the type checks, lint and the fast tests (`./run-tests.sh --no-browser`, about
45 s; skipped when only docs change). The fixers change the files in place and fail the commit: look at
the change, stage it, commit again. To run them by hand: `.venv/bin/pre-commit run` (staged files) or
`--all-files`.

- **Unstaged edits are set aside while the hooks run.** pre-commit saves the unstaged changes to tracked
  files as a patch, runs on the staged content, then puts them back. Avoid committing in a checkout
  that another editor or agent session is actively writing to, or a write that lands during those
  ~45 s can be lost. Untracked files are not set aside, so the tests see them.
- **Vendored files** (the `&vendored` exclude in the config, the same JS as `.prettierignore`) get no
  whitespace, newline or format fixes: `web/rnnoise-NOTICE.txt` pins `rnnoise-worklet.js`'s sha256.
- **Versions**: `pre-commit autoupdate --repo https://github.com/pre-commit/pre-commit-hooks` moves
  pre-commit-hooks. Ruff's hook `rev` and the prettier hook's version follow `uv.lock` and
  `package-lock.json`: `tests/server/test_precommit.py` fails until they agree. The hooks' own
  environments live in `~/.cache/pre-commit`, built on the first run (network).

Run everything (the build, the type checks and lint, pytest, the Node helper tests, and the headless browser harnesses; exits
non-zero on any failure — `--no-browser` skips the harnesses, `--no-realtime` only the real-time ones, and
`--realtime` runs only those, after the build). The real-time harnesses
(`tests/harness/realtime-*.html`, real WebRTC and storage) need Playwright, a dev-only dependency: `npm install`.
Without it they're reported as SKIPPED, never as passed:

```bash
./run-tests.sh
```

It runs on macOS, Linux and Windows (from Git Bash). `tests/toolchain.ts` finds the `.venv`'s Python (a worktree
without its own uses the main checkout's), `node_modules` and Google Chrome; set `PY` or `CHROME` to use another. Scripts ask it
instead of naming a path themselves (`tests/server/test_toolchain.py` checks). A script outside the
repository runs with `node tests/toolchain.ts run <script>`.

Each worktree needs its own `npm ci`: `tsc` and Vite look for a package that the sources import beside them only.
`tests/on-commit.ts` links this checkout's packages into its throwaway worktree.

The layers, individually:

- **The build** (`build-web.ts`) — `npm run build`, always first: the server's tests, the harnesses and the
  end-to-end scripts use `web/dist/`. Run by themselves, scripts build it when they take Chrome, Playwright,
  `WEB_DIST` or a port from `tests/toolchain.ts`, and `pytest` stops with the command to run when it is missing or old.
- **tsc and eslint** (`tsconfig.json`, `tests/tsconfig.json`, `eslint.config.ts`) — `web/src/`, and what runs in Node
  (`tests/`, `build-web.ts`, `eslint.config.ts`, the git guard in `.claude/hooks/`, the script in `docs/screenshots/staging/`): strict types, no `any`, no casts, no plain
  object as a map; in a `.tsx` also React's rules, no written-out color, and no popup without its place.
  `tests/server/test_web_lint.py` shows each rule on a file that breaks it.
  `node tests/toolchain.ts tsc -b tests` checks both (`-p .` the pages alone), and
  `node tests/toolchain.ts eslint web/src tests build-web.ts eslint.config.ts .claude/hooks docs/screenshots/staging`. The two have a project each: with Node's
  types, `setTimeout()` in a page would return no number. The tests see the pages through the types `tsc` writes to
  `node_modules/.cache/`, so a type that something exported of `web/src/` uses is exported as well. TypeScript stays on 6.0 until
  typescript-eslint takes a newer one.
- **The messages of `/ws`** (`web/src/shared/protocol.gen.ts`) are written from `watchparty/messages.py`:
  `node tests/toolchain.ts run tests/gen_protocol.py` after a change there. The same run writes `limits.gen.ts`: the
  server's constants that the pages use too, named in the table in `gen_protocol.py`. `tests/server/test_protocol.py`
  fails on an old one of either, and shows that a renamed field or phase, or a message no `switch` names, fails `tsc`.
  That holds for what the server sends. In what a page sends (`PageMessage`) every field is optional, so `tsc` passes a
  frame that lacks one.
- **ty** (every Python file, config `[tool.ty]` in `pyproject.toml`) — the type check. `.venv/bin/ty check`.
  What `json.loads` and a few `aiohttp` calls return is `Any` in their own types: give the variable a type
  (`Json`, or the shape you checked), or nothing after it is checked.
- **pytest** (`tests/server/`, config `[tool.pytest.ini_options]` in `pyproject.toml`) — server logic, config, profiles, emotes,
  telemetry, and the WebSocket wire protocol against a real server on port 0.
  `.venv/bin/pytest -q`, with `-n 4 --dist loadfile` side by side (pytest-xdist), as `./run-tests.sh` runs them:
  the tests mostly wait, and share nothing between files. Shared plumbing (server start, HTTP helper, 7TV stubs, hello / call join /
  wait-for-a-frame on the chat socket) is in `tests/server/helpers.py`.
- **Node** (`tests/web/test-*-logic.ts`) — the pure helpers of `web/src/` (colors, emote parsing, reply excerpts, the room's sync and its
  downloads). Node runs the `.ts` files themselves, types stripped. It runs no `.tsx`, and no `.ts` that imports one or a stylesheet.
  `node tests/web/test-overlay-logic.ts` etc. `test-room-page.ts` runs the served `room.js` whole, on a page made
  for it (`fake-room.ts`: its elements, clock, storage and socket): for what only shows once the parts work together.
- **Browser harnesses** (`tests/harness/render-*.html`) — what Node can't reach: CSS layout, DOM writes
  driven by timers, the loaders. Each loads `room-host-stub.js` first: a stub `window.__wpHost` (the
  room page's contract), no server (a dead socket, `fetch` answering `{}`; `fakeSocket()` for a
  scriptable one) and `callStub()` for a scriptable `window.__wpCall`. Each sets `document.title` to
  `*_OK` or `*_FAIL`; the runner loads them with headless Chrome (`CHROME=` overrides the binary). An error or a
  rejected promise nobody caught fails one that says `*_OK` too: the runner reads them in Chrome's log.
  `--virtual-time-budget` is required, not cosmetic: harnesses replay seconds of timers and `<video>`
  events, and virtual time compresses them. For a look at the chat panel, screenshot one
  (`--screenshot=`), e.g. `render-test-reply.html`.
- **With a real mouse and keyboard** (`tests/harness/run-dock-hover.ts`, `run-chat.ts`, `run-room.ts`; Playwright, in real time) —
  hover, Tab, the wheel, pictures the server holds back, a `ResizeObserver`. `node tests/harness/run-chat.ts webkit`
  (or `firefox`, and so for all three) is the same in that browser. `run-room.ts` opens the served `room.html` and `help.html`
  themselves and plays the server: what is there before the first paint, and what takes the whole page.
- **In the other browsers** (`./run-tests.sh --browsers`) — the three scripts above in Playwright's Firefox and WebKit, a
  downloaded movie in Firefox, then the `render-test-*.html` pages in the Mac's own Safari (`node tests/harness/run-safari.ts [pages]`), one after another, in about five
  minutes. Only you run it, not the plain `./run-tests.sh`, the commit hook or CI: Safari opens a window on your screen, one
  with none of your tabs or sign-ins in it. It needs `npx playwright install firefox webkit`, and Safari's Settings >
  Developer > Allow remote automation. What can't run is named in the last line as SKIPPED, with what to do about it, and the
  run then ends with 2. One Safari session is all a Mac has: a run waits three minutes for another worktree's to end.
  Safari has no virtual time: a page that takes minutes without it is in `run-safari.ts`'s `NOT_HERE`, with the reason.

- **Real-time harnesses** (`tests/harness/realtime-*.html`) — real `RTCPeerConnection`s never settle
  under virtual time, and `--dump-dom` dumps at the load event, so these run through
  `node tests/harness/run-realtime.ts` (Playwright, system Chrome, fake camera/mic; `run-realtime.ts moz-firefox` is the
  same in the Firefox that is installed).
  `realtime-test-call.html` puts three `call.js` peers in iframes around a fake relay that can
  go down or restart. It checks the mesh, media, caps, pressure shedding, reconnect, server
  restart, P2P loss from either side, leave/rejoin with a lost first offer, and a room change.
  `realtime-test-copies.html` plays a downloaded movie that lies in several files of the browser's real storage: its
  length, and a jump.

Before merging a call change, run `node tests/e2e_call/e2e_call.ts [screenshot-dir]` (`--part=join`,
`restart`, `big` or `photos` for a part of it, on a call of its own). It's
the only check that runs the **real** server, overlay, `call.js` and UI together (every
harness stubs one side):
With `--firefox` the third person is in the Firefox that is installed, not in WebKit. With `WP_E2E_TURN=1` the server
hands out STUN and TURN, and each pair is checked to have got them. With `WP_E2E_TURN_URLS` and `WP_E2E_TURN_SECRET`
too, for a real coturn (`use-auth-secret`, on a LAN address), a pair can connect only through it;
`WP_E2E_TURN_FORCE=1` leaves that to the server's **Always use the relay**.

- two Chrome pages and one WebKit page (a Safari stand-in; `npx playwright install webkit`)
  join through the real buttons and turn cameras on;
- it asserts live remote tiles and a visible self inset;
- it then kills and restarts the server mid-call and asserts that the call and the button
  state survive.

It takes about four minutes, and isn't part of `run-tests.sh`.

Every end-to-end script and Playwright harness ends with 1 when a page, a popup or a worker had an error nobody caught,
or asked its own server for a script, stylesheet or font that isn't there (404), whatever its own checks said:
`tests/toolchain.ts` listens in each browser context its `playwright` makes, and `tests/e2e_sim/cdp.ts` in every tab its
browser opens. The scripts need nothing of their own for it. They click with `page.click(...)` or `tab.click(...)`, which wait for a thing
to be clickable and fail when it is hidden or covered; `tests/server/test_real_clicks.py` refuses `element.click()` in
the page unless the line says why (`// clicked by script: ...`).

More end-to-end scripts, for what no harness can fake. [CI](#ci) runs all of them but `voicegate_check.ts`
for a pull request that touches the browser code, the server or the scripts, once it is ready for review. By hand, start
the throwaway Jellyfin anew (`up`) before each script that uses it: an episode one script played is an episode the next
one finds watched. One at a time: they sign in as the same two people.

- `node tests/e2e_call/relayprobe_check.ts`: the relay probe in a real call. The real server with
  the probe on, two Chromes in a call: each caller's `call-stats` rows carry the probe's numbers
  beside the direct call's, and the probe's Worker ends when the caller leaves. About a minute and
  a half.
- `node tests/e2e_call/admin_check.ts`: `/admin` and its sign-in page in a real browser, entered with the admin
  password: the pages, a save, a value the server refuses, a secret, the calls table; the keyboard alone; the menu on a
  phone; a slow server and one that is gone, a session that ended, two admins at once. About 10 seconds.
- `.venv/bin/python tests/e2e_jellyfin/admin_login.py`: `/admin`'s Jellyfin-administrator sign-in
  against a real Jellyfin (the throwaway one; `WP_SPTEST_URL` for another): an administrator
  gets in, a viewer and a wrong password don't, a Jellyfin that is down is a 503 and no wrong
  sign-in, and the check leaves no session or device behind in Jellyfin. Also the browser's way in
  (`/admin/session`): a real administrator's token and a typed sign-in each open a session, a
  viewer's open none.
- `node tests/e2e_room/home_profile.ts`: the homepage's name, color and account picture, and the Server settings link,
  against the real server and a real Jellyfin sign-in (the throwaway's two accounts; no media
  needed): saved by the server and drawn from its answer, heard at once by a room open in another
  tab, and the link there for the administrator only. Under a minute.
- `node tests/e2e_room/room_gifs.ts`: a room's GIFs and a person's own, on the same two accounts and no
  media: one added from the chat's picker, posted with a click, stuck on the picture and removed, with 7TV
  off; who may add and remove; one of the same name added on the homepage, never mixed up with the room's;
  and a server killed and started again. About a minute.
- `node tests/e2e_room/room_colors.ts`: a room's colors, on the same two accounts and no media: New room's own
  pick, a change seen live by the other person, two people changing one each, and a reload that keeps them,
  with amber never drawn on the way. Then light mode for one of them: which parts are light, a reload that is light
  from its first frame, the homepage, the guide and the sign-in, and following the device. Under a minute.
- `node tests/e2e_room/gif_search.ts`: the KLIPY search, on the same two accounts and no media. The script
  answers for KLIPY and fails on any address of KLIPY's it doesn't know; the keys are made up. A key saved in
  `/admin`, a GIF posted and one stuck, the room's filter changed by the other person, the key changed while a
  page is offline, then cleared; and the key looked for in the pages, their storage, what they send, and the
  server's files. Under a minute.
- `tests/e2e_jellyfin/throwaway_jellyfin.sh` makes the throwaway Jellyfin these scripts run against, one for each
  worktree: `up` (the default) a new one, `down` removes it with its volumes, `url` prints its address and `platform`
  the platform it would run on. It runs on the docker host: for another machine's docker, copy it there, run it, and
  tunnel its port back (`WP_SPTEST_URL`). On Windows, in Git Bash.
- `tests/e2e_sim/` (`bash tests/e2e_sim/run.sh` lists them with their arguments and runs all, about 30 minutes;
  `run.sh reload.ts 'downloads_bad_link.ts .* conv'` only the runs that begin like that):
  what went wrong on real nights, replayed on the throwaway Jellyfin with plain headless Chrome, for
  the two things Playwright can't have: a tab that really is in the background (Chrome loads no video
  in one) and Chrome's own autoplay rules. A start with a viewer's second tab hidden; episodes
  downloading ahead in a hidden tab; downloads over a link that cuts, hangs or drops whole every few
  seconds (`flaky.ts`); the room socket going quiet; a reload mid-movie, while paused, into a dead
  link; the cameras gliding between the column, the half screen and pure call, frame by frame
  (`camera_glide.ts`). `WP_SIM_ROOT` points them at another checkout (run
  `npm ci` in it first), to see a failure on the commit before its fix.
- `node tests/e2e_hls/stream_restart.ts` (needs ffmpeg): a Jellyfin stream across restarts of its encode,
  with the real hls.js in Chrome: the picture stays on time, no hole is left, and a player paused in one
  gets out. `--old` shows what hls.js does on its own. Run it for any change to `trueTimeLoader`, `farSeek`
  or `atHole` in `room.js`, and for a new hls.js.
- `node tests/e2e_room/room.ts`: the party room end to end on the throwaway Jellyfin (two viewers:
  sign-in, play and pause in step, subtitles, episode changes, skip and up next, shows, the homepage, who can join); `show_switch.ts` the room's shows from the main screen; `audio_tracks.ts`
  the sound picked is the sound heard; `subtitles.ts` the subtitle picked (SRT, ASS, PGS) is the one seen, and
  only there, on a Jellyfin that names no file for it; `next_early.ts` the next episode made ready before the
  change, timed with and without.
- `node tests/e2e_call/devices_check.ts`: call device settings in a real 2-person call with Chrome's
  fake devices (mic, speaker and camera switching, echo cancellation, a saved mic that is gone).
- `node tests/e2e_room/movie_pieces.ts`: movies in pieces on the throwaway Jellyfin: plays
  from parts within a small budget, played parts deleted, a seek out of the window, paced in a call,
  a second viewer from the server's cache, who holds how much (Settings, Shows), a listed movie downloaded ahead.
- `node tests/e2e_room/room_downloads.ts`: a room created on the homepage downloads its movies, in parts
  or whole (a conversion and one that plays as is; played with the server's copies cut off), and two
  rooms' settings stay apart.
- `node tests/e2e_call/voicegate_check.ts`: voice isolation's gate, measured offline on speech
  (macOS `say`) over static: how far the gaps between words drop, and that the starts and ends of
  words survive. `VG_TABLE=1` prints each phrase's numbers, `VG_GATE='{"loudDb":99}'` tries other settings of the gate.

`HEADED=1` shows the browsers of a `tests/e2e_room/` script. Pictures of what it checks go to a folder: the first
argument of `home_profile.ts`, `room_gifs.ts`, `gif_search.ts` and `room_colors.ts`, `SHOTS=<dir>` for `room.ts`,
`subtitles.ts` and `room_downloads.ts`, `WP_SHOT=<dir>` for `episode_change.ts`, `show_switch.ts` and
`tests/e2e_call/weak_link.ts`.

After a deploy, `tests/deploy_smoke.py [ws-url]` drives a real join / color / reply /
orphan-reply sequence against the live server (default `http://127.0.0.1:8770/ws`) and
asserts the results. With sign-in on it needs `WP_SMOKE_TOKEN`; without one it checks only that a
tokenless join is refused, prints `SMOKE PARTIAL` and exits 3. `tests/server/test_deploy_smoke.py`
runs the whole script against a server of its own.

### The names tests hold on to

The end-to-end scripts and the harnesses find their way in the pages by names. These are a contract: keep them
through a rewrite of what is behind them, and when one has to go, change how the tests find the thing, never
what they check.

| Names                                                       | For example                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ids                                                         | `#wp-pp`, `#wp-signin`, `#wp-video`; without `wp-` on `/admin` and its sign-in page: `#adminForm`, `#page-rooms`, `#qc`                                                                                                                                                 |
| Classes, also those that say a state                        | `.wp-tile--self`, `.wp-ed-row`, `body.wp-callslot`, `body.wp-pure`                                                                                                                                                                                                      |
| Attributes, with the values the tests select by             | `[data-wp="callbtn"]`, `[data-k="play"]`, `[data-mode="float"]`, `[data-for="klipyKey"]`, `data-lc`, `data-name`, `data-user`, `data-wp-help`                                                                                                                           |
| Hooks on `window`, with the members the tests use           | `__wpHost`, `__wpRoom` (`_debug`), `__wpRoomApp`, `__wpCall` (`_debug`), `__wpLocalCopy`, `__wpPlayHealth`, `__wpOverlay`, `__wpNotice`, `__wpEmotesPrefetch`; for tests only `__WATCHPARTY_TEST__`, `__WP_LC_TEST__`, `__WP_CALL_TEST__` |
| Keys in `localStorage`, which tests set before a page loads | `wp_room_auth`, `wp_room_sets_at`, `wp_lc_partsize`, `wp_lc_room_quiet_ms`                                                                                                                                                                                              |

`node tests/toolchain.ts run tests/server/test_page_names.py` prints every one of them (about 490) and the tests that use it.
The same file is a test: it fails, in the fast layers, on a name that is no longer in any source of the pages. It looks
through all of our own files under `web/` and `watchparty/pages/` but the stylesheets, so how they are laid out or built
doesn't matter.

- **A name** only has to be written somewhere. It passes while one place still has it: `data-k` taken off the room's
  cards alone.
- **A hook** has to be assigned to somewhere (`window.__wpCall = `): a type alone doesn't make one.
- **A hook's members** are not looked at: the scripts that call them fail without them, and `tsc` checks their types.
- **What the tests make up themselves** (accounts, containers, ids of a harness's own) is listed in `OWN`, by whole
  name. The test fails on an entry the pages have too, and on one no test uses.

It can't tell whether a name is still on the right thing: the end-to-end scripts can.

### Coverage

`./run-tests.sh --coverage` (combine it with `--no-browser` for the fast layers) runs pytest and the
Node helper tests under coverage and prints both summaries. It needs `uv sync` (pytest-cov) and
`npm install` (c8), and adds about a second to the run. The default run and the commit hook don't
measure anything.

- **Server**: pytest-cov, config `[tool.coverage.*]` in `pyproject.toml`. It measures the
  `watchparty` package with branch coverage on. The launcher, `watchparty_server.py`, isn't measured
  because no test imports it. The total combines lines and branches (91.9% when this was set: 93.4%
  of lines, 88.1% of branches). It must stay at or above `fail_under` (91.5), or the run fails.
  Only `--coverage` (or `pytest --cov`) checks this; a plain `pytest` doesn't. Raise `fail_under`
  when the total rises for good. The report is in `htmlcov/index.html`.
- **Browser code**: c8, config `.c8rc.json`. The Node tests write V8's raw coverage to
  `coverage/tmp`, and `c8 report` reads it back for `web/src/`. With `all`, a file no Node test
  loads is listed at 0%. The report is in `coverage/index.html`. Read the **lines** column (26.8%
  when this was set). V8 counts only the branches in code that ran, so the branch column looks far
  better than it is. There is no threshold here.
- **What the browser number leaves out**:
  - The headless-Chrome layers (`tests/harness/*`, run by Chrome from the command line) aren't
    measured, so 26.8% isn't the whole picture of the browser code's testing. Several files at 0%
    here, such as `web/src/callview/stage.ts`, are exercised by those harnesses.
  - Code a test loads with `vm.runInNewContext` and no filename isn't credited to its file. That is how
    `test-localcopy-logic.ts` runs `local-copy.js` as built for a part of its cases, so what of
    `web/src/copies/` only a page reaches reads low.
- Coverage output (`.coverage`, `htmlcov/`, `coverage/`) is gitignored and stays out of the Docker
  image (`.dockerignore`).

## Writing tests

- **Server (`tests/server/test_*.py`)**: wire an app in memory with `watchparty.app.create_app()`
  (passing injectable fakes for Jellyfin, 7TV, TURN, or `ffmpeg`, and leaving `*_path=None` so
  nothing touches disk). `tests/server/helpers.py` starts the app on port 0 (`serve(app)`) and
  provides `http()`, `join()`, `call_join()`, `recv_type()`, and `until_mark()`.
- **Browser logic (`tests/web/test-*-logic.ts`)**: put pure functions in a module of a `web/src/` folder, export
  them and `import` them from `../../web/src/<folder>/<file>.ts`. Such a module may import neither a `.tsx` nor a stylesheet. Test them with plain
  Node `assert`.
  What else to know: [Writing a script that runs in Node](#writing-a-script-that-runs-in-node).
- **Browser DOM/layout harnesses (`tests/harness/render-*.html`)**: load `room-host-stub.js` first
  (provides stub `window.__wpHost`, `fakeSocket()`, and `callStub()`), then load the module(s) from
  `../../web/dist/`. One about the room page loads `room-page.js` and the real `room.js` instead of a stub of it: the page
  is drawn and not started, and the harness writes its own functions over those of `window.__wpRoomApp`. Set `document.title` to `<NAME>_OK` or `<NAME>_FAIL: <reasons>`. Add
  `<meta name="virtual-time-budget" content="30000">` if the harness needs more than the default
  15 s of virtual time.
- **A React view**: [Writing a React view](#writing-a-react-view).
- **A check over all our browser code**: take the files from `own_scripts()` (`tests/server/helpers.py`), which has
  all of `web/src/`. `node_scripts()` has those that run in Node.
- **Manifest checks (`tests/server/test_manifest.py`)**: verifies that every file in `web/` or directly in
  `web/src/` is on `WEB_ASSETS` (or a `*-NOTICE.txt`), that no served file has two sources, that `web/dist/` is built, and that every Python folder under `watchparty/` has an
  `__init__.py`. If a host maintains a separate deploy file list (`FILES=(...)` / `VERIFY_PAIRS=(...)`),
  pointing `WP_DEPLOY_CONF` or `git config watchparty.deployConf` at it enables an extra parity
  check; it skips automatically when unset.

### Writing a script that runs in Node

It is a `.ts` file and an ES module (`package.json` says `"type": "module"`). Node runs it as it is, so nothing is
compiled. `tests/web/test-message-text.ts`, `tests/harness/run-realtime.ts` and `tests/e2e_sim/hidden_next.ts` show how,
and `lib.ts` beside the last is a helper.

- `import toolchain from '../toolchain.ts'; const { PY, freePort } = toolchain;`. Its `playwright`, `CHROME`,
  `WEB_DIST` and `freePort()` build the pages when they are read, so read them where the script needs them. Types come
  with `import type { Page } from 'playwright'`. A scratch script that uses `require()` gets it as `.default`.
- `import.meta.dirname` is its folder, `import.meta.main` says whether it is what Node was started with, and `await`
  works at the top.
- Imports run first, before any line of the file. What has to come before them goes in a file of its own, imported
  first (`tests/e2e_sim/root.ts`).
- **No cast, no `any`**, as in `web/src/`. JSON (Jellyfin, `fetch`, a page, Chrome) is `unknown` until a `shape()` of
  `web/src/shared/shape.ts` has read it; `ask()` in `lib.ts` does both for Jellyfin. In a page, `instanceof HTMLVideoElement` and
  `querySelector<HTMLInputElement>()`. What has to be there by now is `there(x)` (`tests/web/typed.ts`) or an error of its
  own, not `x?.`: a check that wants nothing would pass without it.
- The pages' hooks are in `tests/pages.d.ts`; what a script puts on `window` itself it declares in its own file, under a
  name no other has: `declare global { interface Window { __vids: HTMLVideoElement[] } }`. All scripts share one
  `Window`, so run `tsc -b tests` again after merging somebody else's.

A script on a commit from before there was a `tests/toolchain.ts`: `node tests/on-commit.ts <commit> --with
tests/toolchain.ts --with <the script> -- node <the script>`.

Three scripts of ours are `.js`: `room-host-stub.js`, `room-page.js` and `admin-page.js` of `tests/harness/`, which the
harness pages load as they are.

## Writing a React view

`/admin` is the example (`web/src/admin/`, `web/src/admin.tsx`). Why it is built like this:
[architecture.md](architecture.md#react-views).

- **Where things go**: what the view does in `.ts` modules over a store (`model.ts`), its components in `.tsx` beside them,
  and the entry `web/src/<name>.tsx` puts the two together with `mount()`. What more than one view can use goes in
  `web/src/ui/`: buttons, fields, dialogs, tooltips, icons. Its props are what a view needs today, no more.
- **A bare control**: a view writes no `<button>`, `<select>`, checkbox, radio or slider of its own. `Button` has the shared
  look; `PlainButton` has none, for a `wp-` class of `room.css`. A question before something is deleted is `createAsk()`
  (`ui/ask.ts`) with one `<AskDialog>` on the page, and what went wrong is said beside the button pressed: `confirm()` and
  `alert()` stop the page, the player too. A search with results under it is `Found`,
  when a result has one thing to do (the header's have two).
- **A new part of an npm package** (`@base-ui/react/popover`): a line in `web/src/ui-base.ts`, under the name it is imported
  by, and a component in `web/src/ui/`. A component made for Base UI's parts takes `data-slot`, as those there do: that is what
  gives it `box-sizing` and the page's font.
- **The page** loads `ui-base.js` before the entry, and `ui-base.css` after its own stylesheets. An entry a script loads
  later (the copies' window) is on a page that has both: name the two in `LATER` of `test_ui_base.py`.
- **A view over an older engine** (`web/src/copies/window/`): it changes its objects in place and calls `emit()`, which React
  can't see. A `.ts` module hears it, makes plain rows of what there is (`rows.ts`), and puts them in the store through
  `keepRows()`: a row that says the same stays the same object, so `memo()` leaves it alone. It hears the engine only while the
  view is up, and stops with what `onChange()` returned.
- **Colors, sizes, radii** are the tokens of `web/src/ui/base.css`: `bg-elev`, `text-dim`, `hover:bg-ink/8`, `text-sm`, `rounded-lg`.
  Lengths are px (`p-4` is 16 px). A shade that isn't there gets a variable in `room.css`'s palette and a token.
  `room.css`'s rules for a bare `button` or `input` leave what has a `data-slot` alone. `hidden` is the attribute, not a class, and
  in a view it wins over any `flex`. A class Tailwind doesn't know (`text-white`, `shadow-lg`: not our tokens) draws nothing, and
  `tests/web/test-view-classes.ts` names it. A name for the tests alone goes on its short list.
- **What the room page has in common** (a row of Settings, a face, a swatch) is a `wp-` class of `room.css` in a view too, as long as
  scripts in `web/` draw it as well. The same test knows those. What only a view draws has Tailwind's.
- **React** is imported by name (`import { useState } from 'react'`), and no package with `import()`: the checks go by those
  names, and a browser finds no package.
- **Popups**: a `Portal` is written `<Dialog.Portal {...usePopupPlace(anchor)}>`, under no other name, and what is in it has `z-(--wp-z-ui)`.
- **Keys**: the room's player hears every key on the page, and Escape leaves the party. `Dialog`, `Popover` and `Menu` keep those
  pressed in them. A new popup that takes the focus does the same at its `Popup`, with `ui/popup-keys.ts`: `KEEP_KEYS`, Escape
  too, as Base UI hears it on the same element, and `keepLost` for those pressed with the focus nowhere (it goes by the popup's
  `data-slot`: add yours). A button in a dialog
  that goes away when it is pressed puts the focus on something that stays (Safari leaves it nowhere): `ui/row-list.tsx`
  does it for the rows of a list.
- **A closed popup is off the page.** Settings makes all that is in the body `inert` as it opens. A popup Base UI keeps there,
  hidden, while it is closed (its `Select` does) takes no click from then on: draw its `Portal` only while it is open.
- **A panel of controls** over a button is `Popover` (`ui/popover.tsx`). It is the one popup that is on the page while it is shut:
  its lists keep what was picked in them.
- **A view of the player** reads `R.shown` (`room/shown.ts`): what is on, what the bar's lists hold, what lies over the
  picture. The player says all it knows through `say()`, 4 times a second too, and only what is new changes the store.
  What moves with the film is in `clock` alone, and only the seek bar and the time read it.
- **A dialog that is filled in** is `<Dialog form>`: a click beside it doesn't close it, nor does the Escape that empties a search.
- **The focus on what is only just shown**: `drawNow()` (`ui/draw.ts`) after the store is set, then `focus()`. The module says where
  to, and a file of its own does it to the page (`home/sheets-page.ts`), so that Node can test the module.
- **A place for an older script's nodes** is an element with an id and nothing in it (`home/side.tsx`). React leaves what others put
  in there alone, as long as it never draws children of its own in it, and its key stays.
- **Effects** have braces: `useEffect(() => scrollTo(0, 0))` returns what `scrollTo` does, a promise in a current Chrome,
  and React calls that when the effect ends.
- **The page's scroll**: `toTop()` (`ui/page.tsx`) when another page is shown. A dialog holds the page still, and a plain
  `scrollTo` as it shuts is undone where a scrollbar takes room (Windows, a mouse on a Mac).
- **`useStore(store, pick)`**: `pick` takes something out of the store and makes no new object or list: it throws if it does.
  A list made of what is there is a `useMemo` over what was picked, or is made where the store is set. Each row has a key of
  its own that stays with it: an id, not its place in the list, or the focus is on another row's button once one goes.

  ```tsx
  function Kept({ store }: { store: Readable<CopiesState> }) {
    const all = useStore(store, s => s.copies); // the store's own list: the same one until it is set again
    const kept = useMemo(() => all.filter(c => c.kept), [all]);
    return kept.map(c => <Row key={c.id} copy={c} />);
  }
  ```

- **Names**: the ids, classes and attributes the tests use stay ([The names tests hold on to](#the-names-tests-hold-on-to)). A name put together
  in a component (`nav-${page}`) is listed in `test_page_names.py`, with what must be in the source instead.

It is tested in three places. **Node** (`tests/web/test-admin-logic.ts`) has what the `.ts` modules decide: what is sent, what
an answer changes. `test-ui-logic.ts` has the store of `web/src/ui/`. **One harness** (`tests/harness/render-test-admin.html`) has what only a drawn page shows: that the fields
are wired up, where the focus goes, what is there when a part breaks. **An end-to-end script** (`admin_check.ts`) has it with the
server, a mouse, a finger and the keyboard. `tests/harness/render-test-ui.html` is for `web/src/ui/` itself: the tokens, `room.css` beside
the utilities, where a popup goes, a dialog's keys, `hidden`. In a harness:

- Chrome draws next to no frames under virtual time, and Base UI waits for one before it takes a popup away:
  `admin-page.js` puts a timer behind `requestAnimationFrame`.
- Its window is 800 px wide: a page that asks `matchMedia` is a narrow one there.
- A field's value is set as `put()` there does it. React doesn't hear `field.value = ...`.

## Writing a module of `web/src/`

- **Two entries that import a module each hold a copy of it.** An entry's own modules, bound to its state, get a
  folder: `overlay/page/`, `callview/` and `stickers/` are `chat-overlay.ts`'s, `call/` is `call.ts`'s (but for
  `errors.ts`, which keeps nothing), `copies/` is `local-copy.ts`'s, and every folder of `room/` is `room.ts`'s.
  `test_web_lint.py` refuses another entry there, by whatever way it came to the module, and finds the plain cases of state elsewhere; a
  constant object, array or `Map` that two entries import has a `Readonly` type.
- **Modules import in one direction** (`test_web_lint.py`). When a lower one needs something of one that stands on it, move
  what both need into a third, or let the lower one ask: in the overlay `asks.ts` has the two asks there are, the call's
  layout again and the chat's names again, and `chat-overlay.ts` says who does them. Another such module needs a reason:
  who answers is no longer in the code that asks.
- **An entry starts its script, and nothing else does.** Imports are read first, all of them, so what a module does as it
  loads runs before the entry's first line. A module makes only what is its own (a store, a constant); the entry calls
  the rest, in the order written there.
- **What enters is checked where it enters**: `readServerMessage()` for a frame of `/ws`, `readItem()`, `readPlaybackInfo()`
  and the rest of `shared/jellyfin.ts` for Jellyfin's answers, `readConfig()` for `/config.json`, `parseJson()` and a
  `shape()` of your own for what the browser kept or another browser sent.
- **A `switch` over a message's `type`** names the messages it leaves to others as cases too. `eslint` refuses one
  that misses any, `default` or not: a message that is new in `messages.py` fails it until somebody says who hears it.
- **What another script reads of yours** is in your file of types: `call/app.ts`, `copies/app.ts`, `room/app.ts` and
  `room/host.ts`, `telemetry/health.ts`. It lists what TypeScript reads; make the object first and assign it after
  (`const api = {...}; window.__wpCall = api;`), and what only JavaScript uses needs no line there.
- **`R` is there once every module has loaded** (`setRoom()` of `room/page/core.ts`): read it in a function, never at a
  module's top level. What a part draws or listens to is a call that `room.ts` makes. Import `jf`, `send`, `pref` and
  the rest of `room/page/` from their modules; a call goes through `R` where the import would make a cycle, or where a test
  puts a function of its own there.
- **A Node test of the room** has the built `room.js` whole on a page of stand-ins (`tests/web/fake-room.ts`), and writes
  its functions over `R`'s before the page starts. One of a few modules gives them an `R` with `setRoom()`.
- **An object somebody sends as JSON stays an object**: a `Map` is written as `{}`.
- **`instanceof` fails on what a `vm` test made**: ask for the field instead (`'code' in e`, `codeOf(e)`).

A stylesheet an entry imports comes out as `<name>.css`. In a folder of `web/src/`, its `url()`s have
the path to `web/` in front: `url("../../material-icons.woff2")`.

## CI

`.github/workflows/ci.yml` runs on GitHub's Ubuntu runners, and `./run-tests.sh --no-browser` on Windows
too (`windows` job):

- **Pull requests**: jobs side by side, each of which looks at the PR's changed files itself and stops when
  none concerns it (the lists are in the `Classify changed files` step):
  - `checks`: `uv sync --locked`, the commit hooks over every tracked file (`pre-commit run --all-files`, the
    tests hook skipped; `~/.cache/pre-commit` cached), then `npm ci` and `./run-tests.sh`: not at all for docs and
    agent metadata, `--no-browser` for the server only (every browser harness stubs the server), and
    `--no-realtime` for `web/`, the build, `tests/harness/` or `run-tests.sh`, with the runner's Google Chrome
    (`CHROME=/usr/bin/google-chrome`). A layer reported SKIPPED fails the job.
  - `realtime`: the real-time harnesses, when the browser's files changed. They measure to 150 ms, so they have
    a runner of their own.
  - `docker`: the `linux/amd64` image builds, when its inputs changed (`Dockerfile`, `.dockerignore`,
    `pyproject.toml`, `uv.lock`, `package.json`, `package-lock.json`, `build-web.ts`, `tsconfig.json`,
    `watchparty_server.py`, `watchparty/`, `web/`), from `main`'s BuildKit cache (`cache-from: type=gha`, read-only).
  - `test`: passes when those three have. It is the one check `main`'s ruleset requires, by that name, so jobs can
    be split or added without touching the ruleset: add a new one to its `needs`.

`.github/workflows/e2e.yml` runs the end-to-end scripts for pull requests that touch `web/`, `watchparty/`, the
build or the scripts:

- `e2e`, on every push, drafts too: the ones that need no Jellyfin: `tests/e2e_hls/` and `tests/e2e_call/`, with `e2e_call.ts` in
  four parts, a job each, and without its WebKit page. The short ones share a job.
- `jellyfin`, when a pull request is marked ready for review and on every push after that, **not while it is a
  draft**: `tests/e2e_room/`, `tests/e2e_sim/` and `admin_login.py`, in 7 jobs side by side on the throwaway Jellyfin,
  a new one for each script of `tests/e2e_room/`. A failed job ends with the output of what failed, and Jellyfin's log.
- By hand, for a draft or a repeat: `gh workflow run e2e.yml --ref <branch>` runs everything. With
  `-f scripts='tests/e2e_room/room.ts'` (paths, a space between them) or `-f runs='reload.ts real'` (how a line of the
  list in `tests/e2e_sim/run.sh` begins) it runs only that, in one job. One that names nothing (a blank) fails.

Everything takes about 12 minutes, and 75 runner minutes in all, so run a script here first and start only that
one there. `tests/server/test_workflows.py` fails when a file of `tests/e2e_*/`, whatever its language, or a run in
`tests/e2e_sim/run.sh`, is in no job. A new one goes in the job that is shortest.

What takes the time in these tests is waiting, not work, so before adding a runner look for a wait to end sooner
or to share (`--durations=20` for pytest). When this was set up (2026-12-24) the longest were real time that
can't be hurried: `stream_restart.ts` plays 80 s of film, `realtime-test-call.html` a minute of call.

CI does not run `voicegate_check.ts` (its speech comes from macOS's `say`), WebKit's part of `e2e_call.ts`, what
needs a live server, nor the deploy-list check in `tests/server/test_manifest.py` (it needs the host's
list, `WP_DEPLOY_CONF`). Linux is also what the image runs on: its first run found a race macOS
never showed (`/copies/file` before the server's fetch had made its `.part`, a 404).

- **Pushes to `main`** (`image` + `publish`): triggered only when image inputs change (docs,
  skills, and test-only merges trigger no workflow), skipping the test jobs since PRs already ran it
  before merge. The image is built for `linux/amd64` and `linux/arm64`, each on its own kind of
  GitHub runner (`ubuntu-24.04-arm` for arm64; the image's ffmpeg would take hours under emulation),
  and published to the GitHub Container Registry as `ghcr.io/<owner>/<repo>`, tagged `sha-<commit>`
  and, unless a newer run on `main` has published or is under way, `latest`.
- **Manual _Run workflow_** (`workflow_dispatch`): runs every test job in full first (which also warms
  `main`'s `uv`/`npm`/`pre-commit` caches when run on `main`), then builds and publishes (`sha-`
  tag only off `main`). Pull requests never publish.

Nothing deploys from CI: a host pulls the image when it chooses to (README → Quickstart), and
`docker compose up -d --build` builds from the checkout instead. **Never register a self-hosted
runner on this repository**: it runs whatever a workflow tells it to, and a pull request from a fork
brings its own copy of the workflow, so no condition in this file can protect the host.

## Releases

A release is a version tag (`v1.2.3`) on a commit of `main`, with notes on GitHub:

```bash
git fetch origin
gh release create v1.2.3 --target "$(git rev-parse origin/main)" --title v1.2.3 --generate-notes --draft
```

Edit the draft on GitHub and publish it; the tag is made then. Add `--prerelease` for a version like
`v1.2.3-rc.1`. The version is only the tag: `pyproject.toml` stays at `0.0.0`.

Publishing it starts `.github/workflows/release.yml`, which builds nothing: it gives the image CI
already published for that code the tags `1.2.3` and, unless it is a pre-release or an older patch,
`1.2`. A commit that changed no image input has no image of its own, so it takes the newest earlier
one built from the same files, and it waits up to 30 minutes for a build still under way. A version's
image never changes afterwards, and `latest` stays the newest build of `main`, released or not.

To fix an old release without the rest of `main`: branch from its tag (`git switch -c release/1.2
v1.2.3`), cherry-pick the fix, push, and start _Run workflow_ for CI on that branch (it runs the tests
and publishes `sha-<commit>`). Then release `v1.2.4` with `--target release/1.2`.

## File layout

The server is the `watchparty/` package, grouped by feature; `web/` holds what the browser loads, and the
build makes `web/dist/` out of it, which the server serves (one flat folder, because it is one flat URL space:
each module loads its siblings from beside itself); every test lives under `tests/`.

```
watchparty_server.py            # the launcher: `python watchparty_server.py`
watchparty/                     # the server (aiohttp)
  app.py                        # create_app wires everything below; make_app (production), main, logging
  assets.py                     # the served web files: the list (WEB_ASSETS), their build hash, their headers; is web/dist/ built
  settings.py                   # command line: port, web folder, the state files beside config.json
  config.py                     # config.json: defaults, validation, load/save
  profiles.py                   # per-user nickname/color/picture/GIFs store, persisted beside config.json
  identity.py, wire.py          # who a Jellyfin token is (Identity); frame cleaning, JSON bodies
  jsonfile.py                   # the atomic write every JSON state file uses
  keys.py                       # the shared state: one typed key for each part of `app[...]`
  messages.py                   # the messages on /ws: a type for each one a page or the server sends
  filestore.py                  # uploaded pictures as files under random ids: account pictures, GIFs
  admin.py                      # /admin, for Jellyfin's administrators: sessions, the settings saved, its pages filled in
  pages/                        # the HTML around /admin and its sign-in page, with {names} admin.py fills in
  telemetry.py                  # telemetry sink, the chat socket's RTT
  chat/
    hub.py                      # the chat WebSocket: Hub, Room, HistoryStore
    stickers.py                 # sticker rules (the server owns the board)
    emotes.py, emotepoll.py     # 7TV set fetch/merge/hash + EmoteCache; the poll
    gifs.py                     # GIFs people add, the rules: a file's headers, names, limits, what a message carries
  call/
    calls.py                    # call signaling relay (CallRelay)
    relayprobe.py               # the relay probe: test packets through this server, timed by callers' pages
    calltel.py                  # call telemetry (the admin Calls section)
  room/
    rooms.py                    # party rooms' lifecycle + HTTP (PartyRooms, /rooms, the room page)
    party.py                    # one room's own state (PartyRoom: timeline, meta, shows, gifs)
    roomgifs.py                 # the rooms' GIFs: adding and removing them, their files, /gifs
    mygifs.py                   # a person's own GIFs, for every room: /profile/gifs, /profile-gifs
    gifsearch.py                # the KLIPY search: who gets the host's key (/rooms/<id>/gif-search)
    timeline.py                 # server-owned play/pause/seek, start gate, buffering waits
  media/
    copies.py                   # party copies: the conversion slot, the copy cache, /copies/*
    fmp4.py                     # a converted copy's fragment index (time -> bytes), for movies in pieces
    subsync.py                  # the party room's subtitles against the sound (ffsubsync jobs, /subsync)
web/                            # what the browser loads; nothing else lives here
  dist/                         # what is served, made by `npm run build`; not in git
  src/                          # TypeScript: each file directly in it is an entry, built into the .js of its name
    call.ts                     # voice/video call: WebRTC mesh, caps, movie-aware adaptation (window.__wpCall)
    local-copy.ts               # party copies: download ahead, play the copy (OPFS/folder store)
    stall-telemetry.ts          # player telemetry: stalls, errors, periodic samples -> /telemetry
    css.d.ts                    # lets an entry import a stylesheet
    inline/                     # the scripts in room.html and help.html themselves: room-head.ts, help-head.ts (before the
                                #   first paint: the base path, light or dark, the room's colors, early requests), room-end.ts
    ui-base.ts                  # React and what else of npm a page has once (window.__wpUiBase), and ui-base.css
    ui/                         # the components of every React view (button, field, dialog, menu, setting, icon, ...);
                                #   base.css: the tokens; store.ts, use-store.ts, draw.ts (at once);
                                #   container.ts: where a popup goes; page.tsx: mount(), and what is there when a view breaks
    admin.tsx, admin-signin.tsx # /admin and its sign-in page (the HTML around them: watchparty/pages/)
    admin/                      # theirs. Without React: model.ts (what is typed, Save), settings.ts (the fields, what is
                                #   sent), session.ts, signin.ts, watch-calls.ts (asks for the calls), calls.ts (their
                                #   tables). Components: app.tsx, pages.tsx, parts.tsx, calls-view.tsx, signin-view.tsx,
                                #   brand.tsx
    shows/                      # what New room and Settings, Shows have in common, and no state of its own: the search that
                                #   adds one (search.ts, search-box.tsx), the lists a show's episode is picked in
                                #   (episode-picker.ts, lists.tsx), a row's name and buttons (row.tsx), library.ts (what is
                                #   asked of Jellyfin)
    home/                       # the room page's homepage, side panel, New room, and Settings' shell with You and This
                                #   room (room/parts/home.tsx puts them on the page). Without React: sheets.ts (which of panel and Settings is up, at which part;
                                #   sheets-page.ts: the page around them), rooms.ts, rail.ts and lines.ts (the homepage's), create.ts
                                #   (New room), profile.ts, picture.ts, picture-file.ts (You), this-room.ts, guests.ts,
                                #   api.ts (what is asked). Components: side.tsx, you.tsx, room-part.tsx, homepage.tsx,
                                #   rail-view.tsx, new-room.tsx, watch-settings.tsx, guest-picker.tsx, text-setting.tsx, face.tsx
    colors/                     # its colors, and light or dark (room/parts/colors.tsx): math.ts (the colors made readable), block.ts and colors.tsx (the Colors block,
                                #   New room's too), swatch.tsx, paint.ts (sets them on <html>), mode.ts, mode-view.tsx
    shared/                     # what several scripts use, and no script's state: helpers, checks on what comes in,
                                #   protocol.gen.ts (the messages of /ws) and limits.gen.ts (the server's constants), made by tests/gen_protocol.py
    call/                       # the call's modules. With state: state.ts (S), session.ts (in and out, the server's
                                #   messages), pairs.ts (one connection each), ctl.ts (what they say on it), links.ts
                                #   (what a link carries, once a second), report.ts (its stats), devices.ts, voice-iso.ts, sound.ts, duck.ts, view.ts
                                #   (the snapshot), api.ts (window.__wpCall), photos.ts (call photos), relay-probe.ts,
                                #   app.ts (what others hand it). Pure: tiers.ts, pressure.ts,
                                #   pairing.ts, picture.ts, stats.ts, voice.ts, signal.ts (what other pages send),
                                #   errors.ts (how a join or a photo fails, for the overlay to read). Of call photos: photo-channel.ts,
                                #   still.ts. The probe's Worker: probe-worker.ts
    callview/                   # chat-overlay.js's: the call as it is seen. render.ts draws a snapshot of the call: look.ts
                                #   (which cameras), tiles.ts, homes.ts (where each tile lives), stage.ts, boxes.ts,
                                #   video-tab.ts, glide.ts. In React: the dock, Settings' Chat, Call and Devices, the photos'
                                #   cards. Of each what it shows, as data (dock-shown.ts, settings-shown.ts), its store and what
                                #   the controls do (dock-store.ts and dock.ts, settings.ts with settings-draw.ts, shots.ts) and
                                #   its view (*-view.tsx); mount.tsx puts them on the page, open-settings.ts opens Settings.
                                #   Besides: join.ts, said.ts (what it says as things change), watchdog.ts, photos.ts, mic.ts,
                                #   mic-test.ts, devices.ts, bridge.ts (to call.js), state.ts (V, what they keep),
                                #   display-size.ts. Pure: words, chips, flight, spots, watch
    copies/                     # the party copies': app.ts (what others ask them), index-file.ts (index.json, which every
                                #   version must read), state.ts (what they keep). pieces/: movies in pieces, within a storage
                                #   budget, and their loaders for hls.js. window/: the window that lists the copies and their
                                #   settings: engine.ts (what the two know of the rest), rows.ts, list.ts, settings.ts,
                                #   opener.ts, the views, mount.tsx (puts them on the page)
    room.ts                     # the party room page and the homepage (served at /room/<id> and /): puts R together, draws
                                #   what is there from the start, signs in and opens the room
    room/                       # its modules, no other entry's: app.ts (what they share, R), host.ts (window.__wpHost)
                                #   and the pure ones (timeline, loading, tracks, shows, ...), which a test takes as they are.
                                #   page/: the page itself: core.ts (R), heard, socket, controls, ...
                                #   parts/: what each part gives R, and draws: bar.tsx (its views are bar/; the others
                                #   say what is so in R.shown, shown.ts), sync.ts (sync/: the room's timeline, followed by this
                                #   page's player), player.ts (player/: load.ts loads an item, from stream.ts, pieces.ts or a copy;
                                #   its tracks, subtitles, volume), shows.tsx (shows/: list.ts, the list with this viewer's
                                #   changes in it at once, part.ts, what the buttons do, ahead.ts, feed.ts, view.ts), info.tsx
                                #   (info/, what the stage shows before there is a picture: view.ts, which page is up,
                                #   words.ts, what it says, stage.ts, slot.ts), home.tsx, colors.tsx, gifs.tsx
    chat-overlay.ts             # the chat over the room page (WS client, chat, dock, stickers, the call as it is seen),
                                #   loaded by room.js: starts what the four folders below and callview/ have
    overlay/                    # the overlay's: app.ts (its types) and the modules that know no page: messages.ts (lines,
                                #   replies, reactions, unread as data), rows.ts (the chat's list as data), words.ts, emotes.ts,
                                #   emoticons.ts, gifs.ts, stickers.ts, cams.ts, call.ts, stage.ts, places.ts, errors.ts;
                                #   message-text.tsx draws what a message says, for any of them. With its state (page/): core.ts
                                #   (state), asks.ts (what lower modules ask of upper ones), socket.ts, heard.ts (what each
                                #   message does); chat.ts (what the chat shows: the store panel.tsx, list.tsx and form.tsx
                                #   draw), changed by rows.ts, lines.ts, compose.ts, reply.ts, suggest.ts; follow.ts (the end of
                                #   the list stays in sight), notices.ts and notice-list.tsx (the pop-ups), chat-picker.tsx over
                                #   to-pick.ts, layout.ts, dock.ts, toggle.ts, gif-search.ts, ...
    stickers/                   # what lies over the picture, and the tray: layer.ts (where the picture is), board.ts (the
                                #   stickers on it), drag.ts, drop.ts, toasts.ts and toasts-view.tsx (messages over the
                                #   picture), tray.tsx, state.ts (K, what they keep). Pure: cooldown.ts, cost.ts, place-tray.ts
    gif-search/                 # the KLIPY search, in the emote picker and the sticker tray: search.ts (what it asks, and
                                #   what there is to show), klipy.ts (its answers)
    picker/                     # what the chat's emote picker and the sticker tray both draw: picker.tsx, cells.tsx,
                                #   gif-search.tsx, over model.ts (a store of what shows), sections.ts (what there is to
                                #   pick, and what a search finds) and walk-cells.ts (the arrow keys)
    gifs/                       # the GIFs people add, the room's and their own (room/parts/gifs.tsx): sets.ts (the two sets), names.ts, form.ts and gif-form.tsx (add one),
                                #   list.ts and gif-list.tsx (Settings')
    telemetry/                  # telemetry's: what a stall was, the start-up trace, the rows, window.__wpPlayHealth
  chat-overlay.css              # panel + button styles
  help.html, help.css           # the viewers' guide (served at /help.html; linked from the homepage and rooms)
  admin.css                     # /admin's palette, Jellyfin's, and the page itself
  room.html, room.css           # the party room page
  rnnoise-worklet.js, rnnoise*.wasm      # vendored RNNoise, voice isolation (rnnoise-NOTICE.txt)
  hls.min.js                    # vendored hls.js 1.7.4 (hls-NOTICE.txt)
  subtitles-octopus*.js/.wasm   # vendored @jellyfin/libass-wasm 4.2.4, ASS/SSA renderer (libass-wasm-NOTICE.txt)
  libpgs.js, libpgs.worker.js   # vendored libpgs 0.9.0, PGS renderer (libpgs-NOTICE.txt)
  material-icons.woff2          # vendored icon font: the room page's and the overlay's (material-icons-NOTICE.txt)
tests/
  server/                       # pytest: test_*.py, helpers.py (shared plumbing), conftest.py (no git hook variables)
  toolchain.ts                  # where Python, Chrome, Playwright and the packages are; builds web/dist/ first
  on-commit.ts                  # runs a command on another commit's code, in a throwaway worktree
  tsconfig.json                 # types of what runs in Node; tsconfig.pages.json: web/src/'s, for it to see
  pages.d.ts                    # what the pages put on `window`, for scripts that run code in one
  web/                          # Node unit tests of the browser modules' pure helpers: test-<module>-logic.ts
  harness/                      # browser harnesses, loaded from file:// against ../../web/dist
    render-*.html               #   headless Chrome, one per behaviour (its title ends _OK or _FAIL)
    no-motion.css, render-*.css #   the harness pages' own styles
    admin-page.js               #   /admin's page without a server, for render-test-admin.html
    room-host-stub.js           #   what the pages load first: the stub window.__wpHost, no server, callStub()
    room-page.js                #   for a page with the real room.js: it draws, and doesn't start by itself
    realtime-test-call.html     #   REAL-TIME: a 3-peer mesh through a fake relay (run-realtime.ts)
    call-peer-fixture.html      #   one peer for realtime-test-call.html (not a harness itself)
    realtime-test-copies.html   #   REAL-TIME: a downloaded movie of several files, from the browser's real storage
    run-realtime.ts             #   Playwright runner for realtime-*.html
    pw-dock-hover.html, run-dock-hover.ts   # the auto-hidden dock under a real mouse, its menu by keyboard
    pw-chat.html, run-chat.ts   #   the chat with a real keyboard and mouse, and pictures that come late
    run-room.ts                 #   the real room.html and help.html, with a server played to them
    run-safari.ts               #   the render-*.html in the Mac's own Safari, through safaridriver
    serve.ts                    #   the server of all of these, and the browser they ask for
  fixtures/                     # frag.mp4 (a real fMP4 fragment); black-60s.mp4 and make_black_movie.sh
  e2e_call/                     # the call end to end: real server + overlay + call.js, Chrome + WebKit (e2e_*: e2e.yml)
  e2e_hls/                      # a Jellyfin stream across encode restarts, against a stand-in server
  e2e_room/                     # the party room end to end against a throwaway Jellyfin (lib.ts: what its scripts share)
  e2e_jellyfin/                 # the throwaway Jellyfin (throwaway_jellyfin.sh, instance.ts) + /admin's sign-in against it
  e2e_sim/                      # real incidents replayed with plain headless Chrome over raw CDP
  deploy_smoke.py               # manual post-deploy check against a LIVE server (test_deploy_smoke.py runs it too)
  gen_protocol.py               # writes web/src/shared/protocol.gen.ts and limits.gen.ts from watchparty/
run-tests.sh                    # every automated check (see above); --browsers, --coverage
pyproject.toml, uv.lock         # aiohttp; the dev group (pytest, pytest-cov, websockets, ruff, ty, pre-commit); pytest, coverage + ty config
.python-version                 # 3.13, as in the Docker image
build-web.ts                    # the build: web/ -> web/dist/ (Vite, Tailwind)
package.json                    # dependencies: what the pages are built with; devDependencies: the tests' tools
tsconfig.json, eslint.config.ts # type and lint rules: web/src/, and what runs in Node (with tests/tsconfig.json)
.c8rc.json                      # c8: the Node tests' coverage of web/src/ (--coverage)
ruff.toml, .prettierrc.json, .prettierignore   # lint + format config
.pre-commit-config.yaml         # the commit hooks: file hygiene, ruff, prettier, the fast tests
.git-blame-ignore-revs          # the one-time reformat commit, hidden from git blame
Dockerfile, docker-compose.yml
AGENTS.md, CLAUDE.md            # agent-agnostic contributor/agent rules (CLAUDE.md imports AGENTS.md)
.github/                        # workflows (ci.yml, release.yml) and issue / PR templates
docs/                           # architecture, development, and telemetry docs; screenshots/ is the README's pictures
docs/screenshots/staging/       # retakes those pictures in the real app (run.sh; its README.md)
```
