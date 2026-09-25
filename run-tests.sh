#!/bin/bash
# Every automated check: pytest, the node helper tests, and the headless browser harnesses.
# Usage: ./run-tests.sh [--no-browser]
set -u
cd "$(dirname "$0")"
fail=0
PY=.venv/bin/python; [ -x "$PY" ] || PY=python3
"$PY" -m pytest -q || fail=1
for t in web/test-*.js; do
  node "$t" >/dev/null || { echo "FAIL $t"; fail=1; }
done
if [ "${1:-}" != "--no-browser" ]; then
  CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
  # Each harness sets document.title to *_OK or *_FAIL. --virtual-time-budget is required:
  # render-test-playback.html replays ~10 s of <video> events in compressed virtual time.
  for t in web/render-*.html; do
    title=$("$CHROME" --headless --disable-gpu --no-sandbox --virtual-time-budget=15000 \
      --dump-dom "$t" 2>/dev/null | grep -oE "<title>[A-Z_]+</title>" | head -1)
    case "$title" in *_OK*) ;; *) echo "FAIL $t ${title:-(no title)}"; fail=1 ;; esac
  done
fi
[ $fail = 0 ] && echo "ALL TESTS PASSED" || echo "SOME TESTS FAILED"
exit $fail
