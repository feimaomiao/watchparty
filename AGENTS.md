# AGENTS.md

Guidance for contributors and coding agents working in this repository.

## Overview

**watchparty** is a standalone synced player, chat, and WebRTC voice/video call app that runs
beside Jellyfin (Python `aiohttp` server on `:8770`, Docker). Jellyfin is the media library,
streams, and sign-in; nothing is installed into `jellyfin-web`.

Documentation map (keep each fact in its home doc and link rather than duplicate):

- [docs/architecture.md](docs/architecture.md) — system topology, `/ws` wire protocol, HTTP routes
  and auth, browser build and boot chain, `window.__wpHost` contract, and design rationale.
- [docs/development.md](docs/development.md) — local dev loop (with and without Jellyfin),
  pre-commit hooks, test layers, end-to-end scripts, writing tests, CI, and what each folder is for.
- [docs/telemetry.md](docs/telemetry.md) — telemetry rows, access/server logs, relay probe, server
  emote polling, and party-copy server internals.
- [README.md](README.md) — host-facing features, Docker quickstart, self-hosting, settings,
  security model, and privacy disclosure.
- [web/help.html](web/help.html) — viewers' guide served at `/help.html`.

## Commands

```bash
uv sync                                        # .venv (Python 3.13) from uv.lock: aiohttp + dev group
npm install                                    # React; Vite and Tailwind for the build; Playwright, tsc, eslint, prettier, c8
npm run build                                  # web/ -> web/dist/, what the server serves (npm run watch: at every change)
.venv/bin/pre-commit install                   # commit + merge hooks
git config blame.ignoreRevsFile .git-blame-ignore-revs

./run-tests.sh                                 # build + ty + tsc + eslint + pytest + Node + headless Chrome + real-time harnesses
./run-tests.sh --no-browser                    # fast layers only (no Chrome)
./run-tests.sh --no-realtime                   # all but the real-time harnesses (over a minute); --realtime: the build and only those
./run-tests.sh --browsers                      # the build and the harnesses in Firefox, WebKit and the Mac's own Safari (opens a window, ~5 min)
./run-tests.sh --coverage --no-browser         # same, with pytest-cov + c8 summaries (htmlcov/, coverage/)
.venv/bin/ty check                             # type check every Python file, the tests too
.venv/bin/pytest -q                            # all server tests (-n 4: side by side, as run-tests.sh does)
.venv/bin/pytest tests/server/test_call.py -k name   # one server test
node tests/web/test-overlay-logic.ts           # one Node helper suite
node tests/harness/run-realtime.ts [file]      # real-time WebRTC harnesses (needs Playwright)
node tests/toolchain.ts run tests/gen_protocol.py   # after a change to messages.py or a constant in its table: web/src/shared/*.gen.ts
node tests/toolchain.ts run <script> [args]    # any .ts/.js/.py, scratch ones too, with Playwright and the .venv

.venv/bin/python watchparty_server.py --config <dir>/config.json   # run server locally
```

Add Python packages with `uv add <pkg>` (or `uv add --dev <pkg>`) and commit both `pyproject.toml`
and `uv.lock` (the Docker image installs from `uv.lock`). An npm package that ends up in the pages, or builds
them, goes in `dependencies` (the image installs those); anything else in `devDependencies`. Run `npm install <pkg>`
in a worktree of your own, never in the main checkout. Each worktree has its own `node_modules`: run `npm ci` in a new one.

## Finding your way

About half of what agents spend here goes on finding and reading code, so ask for less of it at a time.

- **Where is it, who uses it**: `node tests/map.ts` lists every source folder with its files. With a folder it says what
  each file exports and who imports it, with a file its functions and types by line, with a name where that is
  (`node tests/map.ts web/src/copies`). It needs `npm ci`, no build. Then read those lines, not the file.
- **Text**: `git grep -n 'seek' -- web/src 'tests/*.ts'`, or `rg`. Both leave out vendored code, `web/dist/` and
  `node_modules/`; `grep -r` doesn't. Quote a pattern with a `*`: at an unquoted `--include=*.ts` zsh stops before
  grep starts.
- **A doc**: `grep -n '^#' docs/development.md`, then the section.
- **A diff**: `git diff --stat` first, then the files that matter. **A long log**: into a file, then its `tail`.
- **Several look-ups** that don't wait for each other's answer: in one step. Each step pays for the whole conversation again.

## Rules and what enforces them

Every rule names the check that catches a break. "You" means nothing does: a review is the only thing
between the mistake and `main`. When a "You" rule gets broken, fix it and give it a check in the same
change, and when a mistake can't happen any more, drop its row. An exception goes on the offending line
with the reason, a date it ends, and who approved it.

**Git and shared checkouts** (several agents work in the same checkouts)

| Rule | Enforced by |
| --- | --- |
| Work in a worktree of your own (`git worktree add`) and stage files by name. No `git stash`, `add -A`/`-u`, or checkout over uncommitted files: they take other agents' work | `.claude/hooks/git-guard.ts` in Claude Code; you in any other agent |
| Run a test on older code with `node tests/on-commit.ts <commit> [--with <new test>] -- <command>` | the guard names it when it refuses a stash |
| Know which machine you are on: notes say `ssh <machine>` as seen from another one. On that machine, run the command itself | the guard; you in any other agent |
| Never commit with `--no-verify`, never push a branch that was not made from `origin/main` | the guard; you in any other agent |
| Once your pull request is merged, its worktree and local branch go: `git worktree remove`, `git branch -d`, without force. When one refuses, something isn't saved or merged: ask. Other agents' stay | You (GitHub deletes its own branch) |
| Never weaken `ruff.toml`, `.prettierrc.json`, `.prettierignore` or `.pre-commit-config.yaml` (`&vendored` included), or add `# noqa` or a blanket type ignore, to get a commit through. A wrong rule changes in a commit of its own that says why | You |
| `ruff` and `prettier` hook versions match `uv.lock` and `package-lock.json` | `test_precommit.py` |
| No home folders, private addresses, host names or remarks about people in files or commit messages. Host notes go in `AGENTS.local.md` (gitignored) | `tests/private_details.py` (commit hook, CI). It knows shapes; names only from your own `git config watchparty.privateWords` |

The fixer hooks (`ruff`, `prettier`, whitespace) edit staged files and fail the commit: review the diff,
stage again, commit again. They set unstaged edits aside while they run, so don't commit in a checkout
another process is editing.

**Scripts and tests**

| Rule | Enforced by |
| --- | --- |
| Python, Chrome, Playwright, Vite, `tsc` and `eslint` come from `tests/toolchain.ts`, never from a path of your own. `build-web.ts` and `eslint.config.ts` name their packages, and are started through it | `test_toolchain.py` |
| Tests in two worktrees never meet: a server's port comes from `freePort()`, never a number. It builds `web/dist/` first, as `CHROME`, `playwright` and `WEB_DIST` do, so no check runs on old pages; no script names that folder itself | `test_toolchain.py` |
| The throwaway Jellyfin's address and container come from `tests/e2e_jellyfin/instance.ts`: each worktree has its own. `throwaway_jellyfin.sh down` when done, two is all there are | `test_throwaway_jellyfin.py`; you for the `down` |
| A script that runs in Node is a `.ts` file, an ES module as strict as `web/src/` (the rows on `any`, on what can be erased and on maps below), checked with `tests/tsconfig.json`: [how](docs/development.md#writing-a-script-that-runs-in-node). Only three that harness pages load are `.js` | `tsc` and `eslint`; `test_web_lint.py` that none is a `.js` |
| `pytest` runs on a `web/dist/` built from `web/` as it is now | `conftest.py` stops it |
| A search prints nothing that isn't ours: a vendored or minified file is `-diff` in `.gitattributes` and listed in `.ignore` | `test_search.py` |
| What is in a file is written down nowhere (`tests/map.ts` reads it from the code). Each source folder has its line in [File layout](docs/development.md#file-layout) | `test_search.py` for the folders; you for the rest |
| A test that runs `git init` or `git config` does it to its own folder, also while a commit hook's `GIT_DIR` names this repository | `run-tests.sh` unsets it (`test_precommit.py`), `conftest.py` for pytest |
| A container gets named volumes, never a folder of the host: files go in with `docker exec` or `docker cp` | `test_docker_mounts.py` for scripts; you for a `docker run` typed by hand |
| `open()`, `read_text()` and `write_text()` name their encoding | `ruff` (PLW1514); CI's Windows job |
| Every Python function has types, in the tests too, and none is `typing.Any`: use a `TypedDict`, `jsonfile.Json`, or `object` for what is only passed on | `ruff` (ANN, TID251); `ty check` |
| A Python docstring is one summary line that ends in a period, then an empty line and the details | `ruff` (D) |
| The end-to-end scripts still match the UI they drive | `e2e.yml` (what needs a Jellyfin: not while the pull request is a draft); you for `voicegate_check.ts` and WebKit's part of `e2e_call.ts` |
| Every file of `tests/e2e_*/` has a job in `e2e.yml`, a reason in `MANUAL` why it can't, or is in `PARTS` | `test_workflows.py` |
| An error nobody caught on a page fails the script or the harness, and so does a script, stylesheet or font its server doesn't have. It is fixed in the page, never ignored in the script | `tests/toolchain.ts` (`playwright`) and `tests/e2e_sim/cdp.ts`, for every script and the Playwright harnesses; `run-tests.sh` for the errors of `render-*.html` |
| The end-to-end scripts click as a person does (`page.click`, `tab.click`): a scripted click presses hidden buttons too | `test_real_clicks.py`; you for a value set by script (a select, a slider) |
| The pages keep the ids, `wp-` classes, `data-*` attributes, `window.__wp*` hooks with their members, and storage keys the browser tests use (see [docs/development.md](docs/development.md#the-names-tests-hold-on-to)) | `test_page_names.py` for a name that is in no source any more (stylesheets don't count); `e2e.yml` for one on the wrong thing, and with `tsc` for a hook's members |
| Wait for the thing itself, not a fixed time. A test that fails now and then is broken: find out why | You |
| A new check is seen failing on the bug it is for, and a check that couldn't run never says OK | You; `test_deploy_smoke.py` for the deploy check |
| A new test catches a break that no other test does: look for one to extend first | You |
| A workflow job after a skipped one says when it runs. The check main requires, `test` in `ci.yml`, waits for every job that must pass | `test_workflows.py` |

**Server (`watchparty/`)**

| Rule | Enforced by |
| --- | --- |
| Read values that tests monkeypatch through their home module at call time (`identity.JELLYFIN_URL`, `settings.WEB_DIR`, `wire.now_ms()`), never `from x import` by value | You |
| Module globals a function reassigns (`global X`) are declared with their type at module level | `ty check` |
| Shared state has a typed key in `watchparty/keys.py`: `app[keys.HUB]`, never `app["hub"]` | `ty check` for its type; `pytest` fails on a string key |
| A message on `/ws` has its shape in `watchparty/messages.py`, its `case` in `Hub._handle_message` and its name in [docs/architecture.md](docs/architecture.md); the page's types are made from it | `ty check` for the shape and the `case`; `test_messages.py` for the docs; `test_protocol.py` for the page's types |
| Mutate the containers in `app[...]`; don't assign new keys after startup (`aiohttp` freezes `Application`) | You |
| JSON state files live beside `config.json`, are written by `jsonfile.write_json` (atomic), and have a type that says what is in them | You |
| The server reads no environment variables of its own: every setting is a `config.json` key validated in `watchparty/config.py` | You |
| A new subpackage has an `__init__.py` | `test_manifest.py` |

**Browser (`web/`)**

| Rule | Enforced by |
| --- | --- |
| Code of ours is TypeScript in `web/src/`: a `.js` in `web/` is somebody else's | `test_manifest.py` |
| `web/src/<name>.ts` or `.tsx` is an entry, built into the classic script `<name>.js`. What entries import goes in a folder of `web/src/`, as `.ts`, `.tsx` or `.css` | the build stops at any other file |
| What a page has to have before its first paint is a script of `web/src/inline/`, which the build puts into the page (`<script data-inline="<name>.ts"></script>`): no script is written in the HTML | `test_ui_base.py`; `run-room.ts` for what is there at the first paint |
| No `any`, no cast (`as X`, `x!`, `let x!: T`, `declare x: T` in a class) and no `@ts-` comment in `web/src/`, nor in a `.ts` that runs in Node: what comes from outside is checked where it enters | `eslint` (`eslint.config.ts`); `tsc` (`tsconfig.json`, `tests/tsconfig.json`); `test_web_lint.py` that no comment turns a rule off for a whole file |
| Only syntax that can be erased, and imports that name the file as it is (`./part/x.ts`, not `x.js`): Node runs the `.ts` files in the tests | `tsc`; `eslint` |
| The served code is not minified and its functions keep their names (error reports carry stacks); `ui-base.js` alone is, as nothing in it is ours. File names carry no hash | `test_build_web.py` for the minifying; you for the rest |
| A React view draws with the components of `web/src/ui/`: Base UI and `createRoot` are used there alone, and an npm package a page has once is a line of `web/src/ui-base.ts` ([how to write a view](docs/development.md#writing-a-react-view)). It imports what it uses of React by name, never `React`, and no package with `import()`. It writes no bare `<button>`, `<select>`, checkbox, radio or slider, and nothing in `web/src/` calls `confirm()` or `alert()` | `eslint`; `tsc` that no view takes `window.__wpUiBase`; the build stops at a second copy, however it got there, and at an `import()` of one; `test_ui_base.py` that a page loads `ui-base.js` first and `ui-base.css` last |
| What a view does (players, sockets, timers, requests) is in `.ts` modules over a store (`ui/store.ts`); an effect is for the page alone (focus, scroll, title), and its arrow has braces | `eslint` for a `createStore()` in a `.tsx`, and for the braces of an arrow written in the call; you for the rest |
| A color in a `.tsx` is a token of `web/src/ui/base.css`, and a new shade a variable of `room.css`'s palette first. Tailwind makes no class an older view has, and a view names none that Tailwind doesn't make | `test-view-classes.ts` for the last; `eslint` for numbers, functions and `style={{ ... }}`; `test_ui_base.py` for the colors in `ui-base.css`, by whatever class, and for the older views' classes, where a script names them as it sets them; `render-test-ui.html` for the tokens; you for the rest |
| A popup's `Portal` has `{...usePopupPlace(anchor)}`: it lies over the whole window, in fullscreen too, and is dark over the picture | `eslint` that there is one, and that no `Portal` goes by another name; `render-test-ui.html` for the place |
| A popup that takes the focus keeps the keys pressed in it, or with the focus nowhere: the room's player hears every other one, and Escape leaves the party | `render-test-ui.html` for `Dialog`, `run-dock-hover.ts` for `Menu`; you for a new one |
| A component of `web/src/ui/` keeps nothing outside of itself, no context or store either: every entry has its own copy | `eslint` for `createContext`; `test_web_lint.py` for a `let`, a container or a `createStore()`; you for the rest |
| Every npm package in what is served has its license in `packages-NOTICE.txt`. The build writes it | the build |
| Two entries that import one module each hold a copy of it: share only what keeps no state. State goes on the namespace they share on `window`; modules bound to one entry's state go in its own folder (every folder of `room/`: `room.ts`; `overlay/page/`, `callview/` and `stickers/`: `chat-overlay.ts`; `call/`: `call.ts`; `copies/`: `local-copy.ts`), which no other entry imports | `test_web_lint.py` for those folders (`OWNERS`), and anywhere for a `let`, a `createStore()` or a container that isn't typed `Readonly`; you for the rest |
| Read `window.__wpHost` at call time, never at module load. | You |
| Modules import in one direction, never in a circle. A lower one that needs something of an upper one asks through a module both know (`overlay/page/asks.ts`), or what they share moves into a third | `test_web_lint.py` |
| `room.js` is one script: its modules import `R` (`room/page/core.ts`) and read it at call time, and `room.ts` alone puts it together and starts what draws or listens. `chat-overlay.js`, `call.js` and `local-copy.js` are one each too: their modules import each other, and the entry alone starts things, in the order written there | the page stops at an `R` read too early; you for the rest |
| What a script puts on `window` for the tests alone (`__wpRoomApp`, `__WATCHPARTY_TEST__`, `__WP_CALL_TEST__`, `__WP_LC_TEST__`) is read by nothing in `web/src/` | `test_web_lint.py` |
| Maps are a `Map`, never `{}`, above all when people choose the keys (usernames, call ids, emote and show names) | `eslint` |
| `room.css` and `chat-overlay.css` take colors from the palette's variables, never written out, so light mode works. What lies over the picture is in a `.wp-dark` area (see [docs/architecture.md](docs/architecture.md#light-and-dark)) | `test-room-logic.ts`; `render-test-layout.html` for which areas are dark |
| Something redrawn by a timer or a poll leaves alone what is in use: an open select, focus, scroll, a button being clicked | `render-test-downloads.html`, `render-test-layout.html`, `render-test-room-home.html` and `render-test-room-info.html` for what they cover; you for the rest |
| A helper several scripts use has one source, in `web/src/shared/`. JavaScript and Python each have `replyExcerpt` and `mayRemove`: the two change together, with their cases in `tests/fixtures/*.json` | the Node tests and `pytest`, which read the same cases |
| JSON from outside (a server, another browser, `localStorage`) is `unknown` until a reader of `web/src/shared/` has looked at it | `eslint` (nothing is `any`, no cast) |
| `web/src/shared/protocol.gen.ts` (the messages) and `limits.gen.ts` (the server's constants that pages use too, from the table in the generator: no copy in a page) are written by `tests/gen_protocol.py`, never by hand; a `switch` over a message's `type`, or any other union, has a `case` for every member | `test_protocol.py` for the two files; you for a new copy; `eslint` for the `switch` |
| Every served file is listed in `WEB_ASSETS` (`watchparty/assets.py`) and has one source, `web/<name>` or `web/src/<name>.ts(x)`. `web/` holds nothing else but `*-NOTICE.txt`, `src/` and `dist/` | `test_manifest.py` |
| `web/dist/` is made by the build and never edited or committed | `.gitignore`; the next build writes over it |
| What the image is built from is in `ci.yml`'s two path lists | `test_workflows.py` |
| Never reformat or edit vendored files: they stay byte-for-byte upstream (`rnnoise-NOTICE.txt` pins a SHA-256). A new one needs a `<name>-NOTICE.txt` with version, source and license | `.prettierignore` and `&vendored` keep the formatters off, `test_search.py` that searches do too; you for the rest |

**Product, privacy, and infrastructure**

| Rule | Enforced by |
| --- | --- |
| Call media is browser-to-browser (WebRTC mesh); the server only relays signaling. No server-side media relay or SFU (see [docs/architecture.md](docs/architecture.md)) | You |
| Never log or store a Jellyfin access token. `watchparty.log` and `telemetry.jsonl` hold usernames, IPs and watch history: never paste them unredacted into issues, PRs or tests | You |
| [web/help.html](web/help.html) follows any change viewers see, [README.md](README.md) any setting or security change | You |
| A new setting is one of three: everyone's in a room, a person's in one room, or a person's in every room. One room's never reach another. Ask when the request doesn't say which | You |
| Nobody deploys to a host or restarts its server unasked, or while somebody is watching | You |
| Never register a self-hosted GitHub Actions runner here (see [docs/development.md](docs/development.md#ci)) | You |

## Agent skills

The design skill [impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0, v4.13.14; `LICENSE` and `NOTICE.md` inside it) is vendored so
every machine and every agent gets it from git:

- `.claude/skills/impeccable/`: the real skill (Claude Code and OpenCode read `.claude/skills/`).
- `.agents/skills/impeccable/SKILL.md`: a pointer to it for agents that read only `.agents/skills/`
  (Antigravity, Codex, Gemini CLI). No symlinks: Windows checkouts turn them into text files.
- Claude-only extras: `.claude/agents/impeccable-*.md` (helper subagents) and the design plugins in
  `.claude/settings.json` (frontend-design, ui-ux-pro-max).

To update, replace `.claude/skills/impeccable/` with the new release and keep the pointer's
`description` in step with its `SKILL.md`.

## Verification guide

The pre-commit hook runs only `--no-browser` (the build, `ty`, `tsc`, `eslint`, `pytest`, Node). Headless Chrome harnesses
require `--virtual-time-budget` (handled by `./run-tests.sh`). Real-time harnesses that cannot run
report `SKIPPED`, never passed (CI treats `SKIPPED` as failure). Playwright pages are always
"visible" and allow autoplay, so background-tab and autoplay regressions must use the raw-CDP
scripts in `tests/e2e_sim/`. A pull request that touches `web/` or `watchparty/` runs every end-to-end script
below (`e2e.yml`), those that need a Jellyfin only once it is no longer a draft: run the relevant ones here before
you push. Each script of `tests/e2e_room/` wants a new
throwaway Jellyfin (`up` makes one), and only one runs at a time in a worktree
([several worktrees](docs/development.md#testing-in-several-worktrees-at-once)).

| If you change | Run before merging |
| --- | --- |
| Anything under `web/`, or the build | Full `./run-tests.sh` (browser harnesses included), and on a Mac `./run-tests.sh --browsers`: CI runs neither Firefox nor Safari |
| Call logic, signaling, or call UI | `node tests/e2e_call/e2e_call.ts` (and `relayprobe_check.ts` / `devices_check.ts` if touched) |
| Stream timing/seeking (`trueTimeLoader`, `farSeek`, `atHole`) or `hls.js` | `node tests/e2e_hls/stream_restart.ts` |
| `/admin`'s page or its sign-in page | `node tests/e2e_call/admin_check.ts` |
| Admin sign-in (`identity.jellyfin_admin_login`, `admin.py`) | `.venv/bin/python tests/e2e_jellyfin/admin_login.py` |
| Party room, profiles, downloads ahead, or movies in pieces | Relevant `tests/e2e_room/*.ts` against `tests/e2e_jellyfin/throwaway_jellyfin.sh` |
| Background-tab, reconnect, autoplay, or flaky-link handling | Relevant `tests/e2e_sim/*.ts` (or `bash tests/e2e_sim/run.sh`) |
