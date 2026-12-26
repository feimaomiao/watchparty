#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"
unset $(git rev-parse --local-env-vars) # a commit hook's GIT_DIR: a test's `git init` would change this repository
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
npm run -s prebuild || exit 1
PY=$(node tests/toolchain.ts python) && [ -x "$PY" ] || { echo "no .venv: run uv sync"; exit 1; }
export NODE_PATH=${NODE_PATH:-$(node tests/toolchain.ts modules)}
node tests/toolchain.ts build || exit 1
if [ -n "$fast" ]; then
  node tests/toolchain.ts tsc -b tests || { echo "FAIL tsc"; fail=1; }
  node tests/toolchain.ts eslint web/src tests build-web.ts eslint.config.ts .claude/hooks docs/screenshots/staging || { echo "FAIL eslint"; fail=1; }
  "$PY" -m ty check --no-progress --python "$PY" || { echo "FAIL ty check"; fail=1; }
  workers=()
  "$PY" -c 'import xdist' 2>/dev/null && workers=(-n 4 --dist loadfile)
  if [ -n "$coverage" ]; then
    "$PY" -c 'import pytest_cov' 2>/dev/null || { echo "no pytest-cov in $PY: run uv sync"; exit 1; }
    C8=$NODE_PATH/.bin/c8
    [ -x "$C8" ] || { echo "no c8: run npm install"; exit 1; }
    "$PY" -m pytest -q ${workers[@]+"${workers[@]}"} --cov --cov-report=term --cov-report=html || fail=1
    rm -rf coverage
    export NODE_V8_COVERAGE="$PWD/coverage/tmp"
  else
    "$PY" -m pytest -q ${workers[@]+"${workers[@]}"} || fail=1
  fi
  for t in tests/web/test-*.ts; do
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
  # --virtual-time-budget: the harnesses wait out the overlay's timers in compressed time. --use-mock-keychain: on a
  # Mac, Chrome reads its cookie key from the login keychain, and a page that reads document.cookie hangs for as long
  # as the keychain doesn't answer. (No --user-data-dir: headless Chrome measures text a little differently in a
  # profile it is given.) What nobody caught is only in Chrome's own log.
  page() {
    "$CHROME" --headless --mute-audio --disable-gpu --no-sandbox --use-mock-keychain --enable-logging=stderr \
      --virtual-time-budget="$1" --dump-dom "$2" 2>"$3" | grep -oE "<title>[^<]*</title>" | head -1
  }
  uncaught() { grep -oE 'CONSOLE.*"Uncaught.*' "$1" | sed 's/^[^"]*//' | sort | uniq -c; }
  render() {
    local t=$1 log=$2/${1##*/}.log budget title errors bad=0
    budget=$(grep -o 'name="virtual-time-budget" content="[0-9]*' "$t" | grep -o '[0-9]*$')
    title=$(page "${budget:-15000}" "$HERE/$t" "$log")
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
  for t in dock-hover chat room; do
    node tests/harness/run-$t.ts; rc=$?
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
  other() {
    node "$@" | tee "$said"
    case ${PIPESTATUS[0]} in 0) ;; 2) skipped="${skipped:+$skipped; }$(sed -n 's/^SKIP //p' "$said" | grep . || echo "$*")" ;; *) fail=1 ;; esac
  }
  for b in firefox webkit; do
    for t in chat dock-hover room; do other tests/harness/run-$t.ts $b; done
  done
  other tests/harness/run-realtime.ts firefox realtime-test-copies.html
  other tests/harness/run-safari.ts
  rm -f "$said"
  if [ $fail = 0 ] && [ -n "$skipped" ]; then echo "NOT ALL OF IT RAN — SKIPPED: $skipped"; exit 2; fi
fi
if [ $fail = 0 ]; then echo "ALL TESTS PASSED${skipped:+ — SKIPPED: $skipped}"; else echo "SOME TESTS FAILED"; fi
exit $fail
