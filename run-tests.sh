#!/usr/bin/env bash
# Every automated check: the type check, pytest, the node helper tests, and the headless browser harnesses.
# Usage: ./run-tests.sh [--no-browser | --no-realtime | --realtime] [--coverage]
#   --no-browser  skip the headless browser harnesses (the pre-commit hook runs this)
#   --no-realtime skip only the real-time ones, and --realtime runs only those: over a minute of real calls that
#                 other work on the machine would disturb, so CI gives them a machine of their own
#   --coverage    run pytest and the node helper tests under coverage (pytest-cov, c8) and print both
#                 summaries; HTML in htmlcov/ and coverage/ (docs/development.md -> Coverage)
set -u
cd "$(dirname "$0")"
fast=1
browser=1
realtime=1
coverage=
for arg in "$@"; do
  case "$arg" in
    --no-browser) browser= realtime= ;;
    --no-realtime) realtime= ;;
    --realtime) fast= browser= ;;
    --coverage) coverage=1 ;;
    *) echo "usage: ./run-tests.sh [--no-browser | --no-realtime | --realtime] [--coverage]"; exit 1 ;;
  esac
done
fail=0
skipped=
# the uv environment (uv sync); a worktree has no .venv of its own: use the main checkout's
PY=$(node tests/toolchain.js python) && [ -x "$PY" ] || { echo "no .venv: run uv sync"; exit 1; }
export NODE_PATH=${NODE_PATH:-$(node tests/toolchain.js modules)}
if [ -n "$fast" ]; then
  "$PY" -m ty check --no-progress --python "$PY" || { echo "FAIL ty check"; fail=1; }
  # most of a server test is waiting: four at a time. (A .venv from before pytest-xdist runs them in turn)
  workers=()
  "$PY" -c 'import xdist' 2>/dev/null && workers=(-n 4 --dist loadfile)
  if [ -n "$coverage" ]; then
    "$PY" -c 'import pytest_cov' 2>/dev/null || { echo "no pytest-cov in $PY: run uv sync"; exit 1; }
    C8=$NODE_PATH/.bin/c8
    [ -x "$C8" ] || { echo "no c8: run npm install"; exit 1; }
    # [tool.coverage] in pyproject.toml: a total under fail_under fails pytest
    "$PY" -m pytest -q ${workers[@]+"${workers[@]}"} --cov --cov-report=term --cov-report=html || fail=1
    # node writes raw V8 coverage there; c8 (.c8rc.json) reads it back, and keeps no old runs' files
    rm -rf coverage
    export NODE_V8_COVERAGE="$PWD/coverage/tmp"
  else
    "$PY" -m pytest -q ${workers[@]+"${workers[@]}"} || fail=1
  fi
  for t in tests/web/test-*.js; do
    node "$t" >/dev/null || { echo "FAIL $t"; fail=1; }
  done
  if [ -n "$coverage" ]; then
    unset NODE_V8_COVERAGE
    echo "Node helper tests' coverage of web/*.js (lines only; the browser harnesses are not measured):"
    "$C8" report || fail=1
  fi
fi
if [ -n "$browser$realtime" ]; then
  export CHROME; CHROME=$(node tests/toolchain.js chrome) || { echo "no Google Chrome: install it, or set CHROME to its path"; exit 1; }
fi
if [ -n "$browser" ]; then
  export HERE; HERE=$(node -p 'require("url").pathToFileURL(process.cwd()).href') # Chrome on Windows takes no relative path
  # Each harness sets document.title to *_OK or *_FAIL. --virtual-time-budget is required:
  # the harnesses wait out the overlay's timers (render-test-layout.html: the floating chat fading
  # after 8 s) in compressed virtual time. --use-mock-keychain: on a Mac, Chrome reads its cookie key from
  # the login keychain, and a page that reads document.cookie hangs for as long as the keychain doesn't answer.
  # Four Chromes at a time. (No --user-data-dir: headless Chrome makes each a profile of its own, and measures
  # text a little differently in one it is given, which render-test-room-home.html notices.)
  render() {
    local t=$1 budget title
    # a harness can ask for more virtual time: <meta name="virtual-time-budget" content="ms">
    budget=$(grep -o 'name="virtual-time-budget" content="[0-9]*' "$t" | grep -o '[0-9]*$')
    title=$("$CHROME" --headless --disable-gpu --no-sandbox --use-mock-keychain \
      --virtual-time-budget="${budget:-15000}" --dump-dom "$HERE/$t" 2>/dev/null |
      grep -oE "<title>[^<]*</title>" | head -1)
    # the whole title: a failing harness lists its reasons there (X_FAIL: a; b; ...)
    case "$title" in *_OK\</title\>) ;; *) echo "FAIL $t ${title:-(no title)}"; return 1 ;; esac
  }
  export -f render
  printf '%s\n' tests/harness/render-*.html |
    xargs -P 4 -I{} bash -c 'render "$1"' _ {} || fail=1
  # The auto-hidden dock under a real mouse (hover can't be faked with synthetic events).
  node tests/harness/run-dock-hover.js; rc=$?
  if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }dock hover (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
fi
if [ -n "$realtime" ]; then
  # Real-time harnesses (real WebRTC; can't run under virtual time) need playwright.
  node tests/harness/run-realtime.js; rc=$?
  if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }realtime harnesses (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
fi
if [ $fail = 0 ]; then echo "ALL TESTS PASSED${skipped:+ — SKIPPED: $skipped}"; else echo "SOME TESTS FAILED"; fi
exit $fail
