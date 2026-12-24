#!/usr/bin/env bash
# Every automated check: the build, the type checks and lint, pytest, the node helper tests, and the headless
# browser harnesses.
# Usage: ./run-tests.sh [--no-browser] [--coverage]
#   --no-browser  skip the headless browser harnesses (the pre-commit hook runs this)
#   --coverage    run pytest and the node helper tests under coverage (pytest-cov, c8) and print both
#                 summaries; HTML in htmlcov/ and coverage/ (docs/development.md -> Coverage)
set -u
cd "$(dirname "$0")"
browser=1
coverage=
for arg in "$@"; do
  case "$arg" in
    --no-browser) browser= ;;
    --coverage) coverage=1 ;;
    *) echo "usage: ./run-tests.sh [--no-browser] [--coverage]"; exit 1 ;;
  esac
done
fail=0
skipped=
# the uv environment (uv sync); a worktree has no .venv of its own: use the main checkout's
PY=$(node tests/toolchain.js python) && [ -x "$PY" ] || { echo "no .venv: run uv sync"; exit 1; }
export NODE_PATH=${NODE_PATH:-$(node tests/toolchain.js modules)}
# web/dist/, which the server, its tests and the harnesses use
node tests/toolchain.js build || exit 1
node tests/toolchain.js tsc -p . || { echo "FAIL tsc"; fail=1; }
node tests/toolchain.js eslint web/src || { echo "FAIL eslint"; fail=1; }
"$PY" -m ty check --no-progress --python "$PY" || { echo "FAIL ty check"; fail=1; }
if [ -n "$coverage" ]; then
  "$PY" -c 'import pytest_cov' 2>/dev/null || { echo "no pytest-cov in $PY: run uv sync"; exit 1; }
  C8=$NODE_PATH/.bin/c8
  [ -x "$C8" ] || { echo "no c8: run npm install"; exit 1; }
  # [tool.coverage] in pyproject.toml: a total under fail_under fails pytest
  "$PY" -m pytest -q --cov --cov-report=term --cov-report=html || fail=1
  # node writes raw V8 coverage there; c8 (.c8rc.json) reads it back, and keeps no old runs' files
  rm -rf coverage
  export NODE_V8_COVERAGE="$PWD/coverage/tmp"
else
  "$PY" -m pytest -q || fail=1
fi
for t in tests/web/test-*.js; do
  node "$t" >/dev/null || { echo "FAIL $t"; fail=1; }
done
if [ -n "$coverage" ]; then
  unset NODE_V8_COVERAGE
  echo "Node helper tests' coverage of web/*.js and web/src/ (lines only; the browser harnesses are not measured):"
  "$C8" report || fail=1
fi
if [ -n "$browser" ]; then
  export CHROME; CHROME=$(node tests/toolchain.js chrome) || { echo "no Google Chrome: install it, or set CHROME to its path"; exit 1; }
  HERE=$(node -p 'require("url").pathToFileURL(process.cwd()).href') # Chrome on Windows takes no relative path
  # Each harness sets document.title to *_OK or *_FAIL. --virtual-time-budget is required:
  # the harnesses wait out the overlay's timers (render-test-layout.html: the floating chat fading
  # after 8 s) in compressed virtual time. --use-mock-keychain: on a Mac, Chrome reads its cookie key from
  # the login keychain, and a page that reads document.cookie hangs for as long as the keychain doesn't answer.
  # What nobody caught, on the page or in its frames, windows and workers, is only in Chrome's own log, and fails a
  # harness that ends in _OK too.
  log=$(mktemp)
  page() { # <virtual ms> <address>: the page's title; $log has what Chrome said
    "$CHROME" --headless --disable-gpu --no-sandbox --use-mock-keychain --enable-logging=stderr \
      --virtual-time-budget="$1" --dump-dom "$2" 2>"$log" | grep -oE "<title>[^<]*</title>" | head -1
  }
  uncaught() { grep -oE 'CONSOLE.*"Uncaught.*' "$log" | sed 's/^[^"]*//' | sort | uniq -c; }
  # (a Chrome that writes its log another way would have us hear nothing)
  page 100 'data:text/html,<script>Promise.reject(1); throw 2</script>' >/dev/null
  [ "$(uncaught | wc -l)" -eq 2 ] || { echo "FAIL Chrome's log doesn't say what nobody caught on a page"; fail=1; }
  for t in tests/harness/render-*.html; do
    # a harness can ask for more virtual time: <meta name="virtual-time-budget" content="ms">
    budget=$(grep -o 'name="virtual-time-budget" content="[0-9]*' "$t" | grep -o '[0-9]*$')
    title=$(page "${budget:-15000}" "$HERE/$t")
    # the whole title: a failing harness lists its reasons there (X_FAIL: a; b; ...)
    case "$title" in *_OK\</title\>) ;; *) echo "FAIL $t ${title:-(no title)}"; fail=1 ;; esac
    if [ -n "$(uncaught)" ]; then echo "FAIL $t: errors nobody caught:"; uncaught; fail=1; fi
  done
  rm -f "$log"
  # Real-time harnesses (real WebRTC; can't run under virtual time) need playwright.
  node tests/harness/run-realtime.js; rc=$?
  if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }realtime harnesses (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
  # The auto-hidden dock under a real mouse (hover can't be faked with synthetic events).
  node tests/harness/run-dock-hover.js; rc=$?
  if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }dock hover (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
fi
if [ $fail = 0 ]; then echo "ALL TESTS PASSED${skipped:+ — SKIPPED: $skipped}"; else echo "SOME TESTS FAILED"; fi
exit $fail
