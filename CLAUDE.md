# watchparty

SyncPlay chat + voice/video call overlay for Jellyfin (aiohttp server on :8770, Docker).
Standalone repo since 2026-10-10 (previously nested at `~/ops/watchparty`).
Durable project knowledge lives in this project's auto-memory (`MEMORY.md`).

## Tests

`./run-tests.sh` (pytest + node helper tests + headless Chrome harnesses; `--no-browser` to skip
those). Call changes: also `node tests/e2e_call/e2e_call.js` before deploying.
