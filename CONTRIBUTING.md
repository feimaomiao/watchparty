# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first. Security problems
go through [SECURITY.md](SECURITY.md), never a public issue.

1. Read [docs/architecture.md](docs/architecture.md) for how the server, WebSocket protocol, and
   ES5 browser modules fit together, and set up as in [docs/development.md](docs/development.md):
   `uv sync`, `npm install`, then `.venv/bin/pre-commit install`. If you are using a coding agent,
   point it at [AGENTS.md](AGENTS.md).
2. Run `./run-tests.sh` before opening the pull request (Chrome is needed; on Linux set `CHROME`, e.g.
   `CHROME=/usr/bin/google-chrome`). CI runs the same checks. The end-to-end checks that need a real
   Jellyfin are manual: say which you ran.
3. A change viewers can see also updates `web/help.html`; a setting or a security promise, `README.md`.
4. A library vendored into `web/` keeps its upstream bytes and needs a `<name>-NOTICE.txt` beside it
   with its version, source and license text.

Leave personal details out of bug reports: `watchparty.log` and `telemetry.jsonl` hold names, IP
addresses and what was watched.

Contributions are under the project's [MIT license](LICENSE).
