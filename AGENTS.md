# AGENTS.md

Guidance for contributors and coding agents working in this repository.

## Overview

**watchparty** is a standalone synced player, chat, and WebRTC voice/video call app that runs
beside Jellyfin (Python `aiohttp` server on `:8770`, Docker). Jellyfin is the media library,
streams, and sign-in; nothing is installed into `jellyfin-web`.

Documentation map (keep each fact in its home doc and link rather than duplicate):

- [docs/architecture.md](docs/architecture.md) — system topology, `/ws` wire protocol, HTTP routes
  and auth, browser ES5 boot chain, `window.__wpHost` contract, and design rationale.
- [docs/development.md](docs/development.md) — local dev loop (with and without Jellyfin),
  pre-commit hooks, test layers, writing tests, manual e2e checks, CI, and the full file layout.
- [docs/telemetry.md](docs/telemetry.md) — telemetry rows, access/server logs, relay probe, server
  emote polling, and party-copy server internals.
- [README.md](README.md) — host-facing features, Docker quickstart, self-hosting, settings,
  security model, and privacy disclosure.
- [web/help.html](web/help.html) — viewers' guide served at `/help.html`.

## Commands

```bash
uv sync                                        # .venv (Python 3.13) from uv.lock: aiohttp + dev group
npm install                                    # dev-only: Playwright, prettier, c8
.venv/bin/pre-commit install                   # commit + merge hooks
git config blame.ignoreRevsFile .git-blame-ignore-revs

./run-tests.sh                                 # ty + pytest + Node + headless Chrome + real-time harnesses
./run-tests.sh --no-browser                    # fast layers only (ty + pytest + Node)
./run-tests.sh --coverage --no-browser         # same, with pytest-cov + c8 summaries (htmlcov/, coverage/)
.venv/bin/ty check                             # type check watchparty/ and watchparty_server.py
.venv/bin/pytest -q                            # all server tests
.venv/bin/pytest tests/server/test_call.py -k name   # one server test
node tests/web/test-overlay-logic.js           # one Node helper suite
node tests/harness/run-realtime.js [file]      # real-time WebRTC harnesses (needs Playwright)
node tests/toolchain.js run <script> [args]    # any .js/.py, scratch ones too, with Playwright and the .venv

.venv/bin/python watchparty_server.py --config <dir>/config.json   # run server locally
```

Add Python packages with `uv add <pkg>` (or `uv add --dev <pkg>`) and commit both `pyproject.toml`
and `uv.lock` (the Docker image installs from `uv.lock`).

## Rules and invariants

**Git, lint, and formatting**
- Several agents share these checkouts. Work in a worktree of your own (`git worktree add`), stage files
  by name, and never `git stash`: run a test on older code with
  `node tests/on-commit.js <commit> [--with <new test>] -- <command>`. Claude Code refuses the commands
  that take other agents' files (`.claude/hooks/git-guard.js`); with any other agent this is on you.
- Never commit with `--no-verify`. Never weaken `ruff.toml`, `.prettierrc.json`, `.prettierignore`,
  or `.pre-commit-config.yaml` (including `&vendored`), and never add `# noqa` or blanket type
  ignores to get a commit through—fix the code. If a rule is genuinely wrong, change it in its own
  commit explaining why.
- Pre-commit fixers (`ruff`, `prettier`, whitespace) edit staged files in place and fail the
  commit: review the diff, re-stage, and commit again. Because pre-commit stashes unstaged edits to
  tracked files while running, avoid committing in a checkout another process is actively editing.
- Keep `ruff` and `prettier` hook versions in `.pre-commit-config.yaml` aligned with `uv.lock` and
  `package-lock.json` (`tests/server/test_precommit.py` enforces this).

**Server (`watchparty/`)**
- Read values that tests monkeypatch through their home module at call time
  (`identity.JELLYFIN_URL`, `settings.WEB_DIR`, `wire.now_ms()`), never `from x import` by value.
- Declare module globals that a function reassigns (`global X`) with their type at module level so
  `ty check` stays clean.
- Mutate container dicts inside `app[...]` rather than assigning new keys after startup (`aiohttp`
  freezes `Application`).
- Persist JSON state files beside `config.json` via `jsonfile.write_json` (atomic writes).
- The server reads no environment variables of its own; every runtime setting is a `config.json`
  key validated in `watchparty/config.py`.
- A new Python subpackage needs an `__init__.py` (`tests/server/test_manifest.py` checks this).

**Browser (`web/`)**
- Browser code is plain ES5-style IIFEs with no build step, no bundler, and no runtime npm
  dependencies. Do not introduce a build pipeline or UI framework.
- Read `window.__wpHost` at call time, never at module load. Split modules share one namespace on
  `window` (`__wpRoomApp`, `__wpOverlayApp`, `__wpCallApp`, `__wpLocalCopyApp`), and load order
  matters.
- Use prototype-free maps (`Object.create(null)`, `dict()`/`own()`) for any key chosen by users or
  peers (usernames, call IDs, emote names).
- Some pure helpers are deliberately duplicated across standalone modules (e.g., `softClipCurve`,
  `connKind`, `ahead`, `fallbackProfile`, `directSound`, and JS/Python `replyExcerpt`). When you
  change one copy, update every copy—the Node tests assert they agree.
- `web/` is flat and holds **only** served files and their `*-NOTICE.txt` files. Register every new
  served file in `WEB_ASSETS` in `watchparty/assets.py` (`tests/server/test_manifest.py` fails
  otherwise).
- Never reformat or edit vendored files in `web/` (`.prettierignore` / `&vendored`):
  `web/rnnoise-NOTICE.txt` pins `rnnoise-worklet.js`'s SHA-256, and all vendored files stay
  byte-for-byte upstream. Any new vendored library needs a `<name>-NOTICE.txt` beside it with
  version, source, and license text.

**Product, privacy, and infrastructure**
- Call media is browser-to-browser (WebRTC mesh); the server only relays signaling. Do not add a
  server-side media relay or SFU (see [docs/architecture.md](docs/architecture.md)).
- Never log or store a Jellyfin access token. `watchparty.log` and `telemetry.jsonl` contain
  usernames, IPs, and watch history—never paste them unredacted into issues, PRs, or tests.
- Update [web/help.html](web/help.html) for any viewer-visible behavior change, and
  [README.md](README.md) for any setting or security-model change.
- Never register a self-hosted GitHub Actions runner on this repository (see
  [docs/development.md](docs/development.md#ci)).
- Keep private, host-specific notes out of tracked files (`AGENTS.local.md` is gitignored).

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

The pre-commit hook runs only `--no-browser` (`ty` + `pytest` + Node). Headless Chrome harnesses
require `--virtual-time-budget` (handled by `./run-tests.sh`). Real-time harnesses that cannot run
report `SKIPPED`, never passed (CI treats `SKIPPED` as failure). Playwright pages are always
"visible" and allow autoplay, so background-tab and autoplay regressions must use the raw-CDP
scripts in `tests/e2e_sim/`.

| If you change | Run before merging |
| --- | --- |
| Anything under `web/` | Full `./run-tests.sh` (browser harnesses included) |
| Call logic, signaling, or call UI | `node tests/e2e_call/e2e_call.js` (and `relayprobe_check.js` / `devices_check.js` if touched) |
| Stream timing/seeking (`trueTimeLoader`, `farSeek`, `atHole`) or `hls.js` | `node tests/e2e_hls/stream_restart.js` |
| Admin sign-in (`identity.jellyfin_admin_login`, `admin.py`) | `.venv/bin/python tests/e2e_jellyfin/admin_login.py` |
| Party room, profiles, downloads ahead, or movies in pieces | Relevant `tests/e2e_room/*.js` against `tests/e2e_jellyfin/throwaway_jellyfin.sh` |
| Background-tab, reconnect, autoplay, or flaky-link handling | Relevant `tests/e2e_sim/*.js` (or `bash tests/e2e_sim/run.sh`) |
