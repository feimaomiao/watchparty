#!/usr/bin/env bash
# Every automated check: the build, the type checks and lint, pytest, the node helper tests, and the headless
# browser harnesses.
# Usage: ./run-tests.sh [--no-browser | --no-realtime | --realtime | --browsers] [--coverage]
#   --no-browser  skip the headless browser harnesses (the pre-commit hook runs this)
#   --no-realtime skip only the real-time ones, and --realtime runs only those: over a minute of real calls that
#                 other work on the machine would disturb, so CI gives them a machine of their own
#   --browsers    run only the harnesses in the other browsers, one after another: the ones with a real mouse in
#                 Playwright's Firefox and WebKit, and on a Mac the pages in its own Safari. Nothing else runs it
#                 (not the hook, not CI): it opens a Safari window on the screen, for a few minutes
#   --coverage    run pytest and the node helper tests under coverage (pytest-cov, c8) and print both
#                 summaries; HTML in htmlcov/ and coverage/ (docs/development.md -> Coverage)
set -u
cd "$(dirname "$0")"
fast=1
browser=1
realtime=1
coverage=
others=
for arg in "$@"; do
  case "$arg" in
    --no-browser) browser= realtime= ;;
    --no-realtime) realtime= ;;
    --realtime) fast= browser= ;;
    --browsers) fast= browser= realtime= others=1 ;;
    --coverage) coverage=1 ;;
    *) echo "usage: ./run-tests.sh [--no-browser | --no-realtime | --realtime | --browsers] [--coverage]"; exit 1 ;;
  esac
done
fail=0
skipped=
npm run -s prebuild || exit 1 # a Node that runs .ts files
# (Node's word that package.json has no "type": it can't say "module" while there are .js files that require())
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--disable-warning=MODULE_TYPELESS_PACKAGE_JSON"
# the uv environment (uv sync); a worktree has no .venv of its own: use the main checkout's
PY=$(node tests/toolchain.ts python) && [ -x "$PY" ] || { echo "no .venv: run uv sync"; exit 1; }
export NODE_PATH=${NODE_PATH:-$(node tests/toolchain.ts modules)}
# web/dist/, which the server, its tests and the harnesses use
node tests/toolchain.ts build || exit 1
if [ -n "$fast" ]; then
  node tests/toolchain.ts tsc -b tests || { echo "FAIL tsc"; fail=1; } # web/src/ too: tests/tsconfig.pages.json
  node tests/toolchain.ts eslint web/src tests build-web.ts eslint.config.ts .claude/hooks docs/screenshots/staging || { echo "FAIL eslint"; fail=1; }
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
  for t in tests/web/test-*.[jt]s; do
    node "$t" >/dev/null || { echo "FAIL $t"; fail=1; }
  done
  if [ -n "$coverage" ]; then
    unset NODE_V8_COVERAGE
    echo "Node helper tests' coverage of web/src/ (lines only; the browser harnesses are not measured):"
    "$C8" report || fail=1
  fi
fi
if [ -n "$browser$realtime" ]; then
  export CHROME; CHROME=$(node tests/toolchain.ts chrome) || { echo "no Google Chrome: install it, or set CHROME to its path"; exit 1; }
fi
if [ -n "$browser" ]; then
  export HERE; HERE=$(node -p 'require("url").pathToFileURL(process.cwd()).href') # Chrome on Windows takes no relative path
  # Each harness sets document.title to *_OK or *_FAIL. --virtual-time-budget is required:
  # the harnesses wait out the overlay's timers (render-test-layout.html: the floating chat fading
  # after 8 s) in compressed virtual time. --use-mock-keychain: on a Mac, Chrome reads its cookie key from
  # the login keychain, and a page that reads document.cookie hangs for as long as the keychain doesn't answer.
  # What nobody caught, on the page or in its frames, windows and workers, is only in Chrome's own log, and fails a
  # harness that ends in _OK too.
  # Four Chromes at a time, each with a log of its own. (No --user-data-dir: headless Chrome makes each a profile of
  # its own, and measures text a little differently in one it is given, which render-test-room-home.html notices.)
  page() { # <virtual ms> <address> <log>: the page's title; the log has what Chrome said
    "$CHROME" --headless --mute-audio --disable-gpu --no-sandbox --use-mock-keychain --enable-logging=stderr \
      --virtual-time-budget="$1" --dump-dom "$2" 2>"$3" | grep -oE "<title>[^<]*</title>" | head -1
  }
  uncaught() { grep -oE 'CONSOLE.*"Uncaught.*' "$1" | sed 's/^[^"]*//' | sort | uniq -c; }
  render() {
    local t=$1 log=$2/${1##*/}.log budget title errors bad=0
    # a harness can ask for more virtual time: <meta name="virtual-time-budget" content="ms">
    budget=$(grep -o 'name="virtual-time-budget" content="[0-9]*' "$t" | grep -o '[0-9]*$')
    title=$(page "${budget:-15000}" "$HERE/$t" "$log")
    # the whole title: a failing harness lists its reasons there (X_FAIL: a; b; ...)
    case "$title" in *_OK\</title\>) ;; *) echo "FAIL $t ${title:-(no title)}"; bad=1 ;; esac
    errors=$(uncaught "$log")
    [ -z "$errors" ] || { printf 'FAIL %s: errors nobody caught:\n%s\n' "$t" "$errors"; bad=1; }
    return $bad
  }
  export -f page uncaught render
  logs=$(mktemp -d)
  # (a Chrome that writes its log another way would have us hear nothing)
  page 100 'data:text/html,<script>Promise.reject(1); throw 2</script>' "$logs/heard" >/dev/null
  [ "$(uncaught "$logs/heard" | wc -l)" -eq 2 ] || { echo "FAIL Chrome's log doesn't say what nobody caught on a page"; fail=1; }
  printf '%s\n' tests/harness/render-*.html |
    xargs -P 4 -I{} bash -c 'render "$1" "$2"' _ {} "$logs" || fail=1
  rm -rf "$logs"
  # The auto-hidden dock under a real mouse (hover can't be faked with synthetic events), the chat in real time, and
  # the real room page.
  for t in dock-hover chat room; do
    node tests/harness/run-$t.[jt]s; rc=$?
    if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }$t (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
  done
fi
if [ -n "$realtime" ]; then
  # Real-time harnesses (real WebRTC; can't run under virtual time) need playwright.
  node tests/harness/run-realtime.ts; rc=$?
  if [ $rc = 2 ]; then skipped="${skipped:+$skipped, }realtime harnesses (npm install)"; elif [ $rc != 0 ]; then fail=1; fi
fi
if [ -n "$others" ]; then
  said=$(mktemp)
  other() { # <node arguments>: one that can't run says "SKIP <what>: <what to do about it>"
    node "$@" | tee "$said"
    case ${PIPESTATUS[0]} in 0) ;; 2) skipped="${skipped:+$skipped; }$(sed -n 's/^SKIP //p' "$said" | grep . || echo "$*")" ;; *) fail=1 ;; esac
  }
  for b in firefox webkit; do
    for t in chat dock-hover room; do other tests/harness/run-$t.[jt]s $b; done
  done
  other tests/harness/run-realtime.ts firefox realtime-test-copies.html
  other tests/harness/run-safari.[jt]s
  rm -f "$said"
  if [ $fail = 0 ] && [ -n "$skipped" ]; then echo "NOT ALL OF IT RAN — SKIPPED: $skipped"; exit 2; fi
fi
if [ $fail = 0 ]; then echo "ALL TESTS PASSED${skipped:+ — SKIPPED: $skipped}"; else echo "SOME TESTS FAILED"; fi
exit $fail
