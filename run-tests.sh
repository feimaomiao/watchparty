#!/bin/bash
# Every automated check: pytest, the node helper tests, and the headless browser harnesses.
# Usage: ./run-tests.sh [--no-browser]
set -u
cd "$(dirname "$0")"
fail=0
skipped=
# a worktree has no .venv of its own: use the main checkout's
PY=${PY:-.venv/bin/python}
[ -x "$PY" ] || PY="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)/../.venv/bin/python"
[ -x "$PY" ] || PY=python3
"$PY" -m pytest -q || fail=1
for t in tests/web/test-*.js; do
  node "$t" >/dev/null || { echo "FAIL $t"; fail=1; }
done
if [ "${1:-}" != "--no-browser" ]; then
  CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
  # Each harness sets document.title to *_OK or *_FAIL. --virtual-time-budget is required:
  # render-test-playback.html replays ~10 s of <video> events in compressed virtual time.
  # render-test-theme.html runs against real third-party theme CSS, fetched rather than committed
  if [ ! -s tests/fixtures/themes/dark.css ] && ! tests/fixtures/fetch-themes.sh >/dev/null 2>&1; then
    skipped="${skipped:+$skipped, }theme harness (JELLYFIN_URL=… tests/fixtures/fetch-themes.sh)"
  fi
  for t in tests/harness/render-*.html; do
    case "$t" in *render-test-theme.html) [ -s tests/fixtures/themes/dark.css ] || continue ;; esac
    # a harness can ask for more virtual time: <meta name="virtual-time-budget" content="ms">
    budget=$(grep -o 'name="virtual-time-budget" content="[0-9]*' "$t" | grep -o '[0-9]*$')
    title=$("$CHROME" --headless --disable-gpu --no-sandbox --virtual-time-budget="${budget:-15000}" \
      --dump-dom "$t" 2>/dev/null | grep -oE "<title>[^<]*</title>" | head -1)
    # the whole title: a failing harness lists its reasons there (X_FAIL: a; b; ...)
    case "$title" in *_OK\</title\>) ;; *) echo "FAIL $t ${title:-(no title)}"; fail=1 ;; esac
  done
  # Real-time harnesses (real WebRTC; can't run under virtual time) need playwright.
  node tests/harness/run-realtime.js; rc=$?
  if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }realtime harnesses (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
  # The auto-hidden dock under a real mouse (hover can't be faked with synthetic events).
  node tests/harness/run-dock-hover.js; rc=$?
  if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }dock hover (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
fi
if [ $fail = 0 ]; then echo "ALL TESTS PASSED${skipped:+ — SKIPPED: $skipped}"; else echo "SOME TESTS FAILED"; fi
exit $fail
