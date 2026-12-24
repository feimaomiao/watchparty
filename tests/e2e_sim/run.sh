#!/bin/bash
# The simulations in this folder, one after another (never side by side: see lib.js), against the
# throwaway Jellyfin that is already up. ~30 min for all. A failed one's output is printed whole; exits 1 if any did.
#   bash tests/e2e_sim/run.sh                                        all of them
#   bash tests/e2e_sim/run.sh reload.js 'downloads_bad_link.js .* conv'   only the runs below that begin like this
# WP_SIM_ROOT=<checkout> runs another checkout's server and pages.
# .github/workflows/e2e.yml shares these runs out over its jobs; tests/server/test_workflows.py checks that none is
# left out.
cd "$(dirname "$0")/../.." || exit 1
runs='start_hidden_tab.js
start_hidden_tab.js solo
hidden_next.js
hidden_next.js off
hidden_next.js real
copies_hidden_tab.js
copies_hidden_tab.js nocache
downloads_bad_link.js cuts conv
downloads_bad_link.js hangs conv
downloads_bad_link.js night conv
downloads_bad_link.js cuts plain
downloads_bad_link.js hangs plain
socket_drops.js
socket_drops.js late
reload.js
reload.js real
camera_glide.js
camera_glide.js float
pure_popout.js pop-first
pure_popout.js pure-first
pure_popout.js night'
out=$(mktemp)
fail=0
[ $# -gt 0 ] || set -- .
for want in "$@"; do
  chosen=$(grep -E "^($want)" <<< "$runs") || { fail=1; echo "FAIL  no run in this file begins with: $want"; continue; }
  while read -r script args; do
    # shellcheck disable=SC2086 # the arguments are words
    if node "tests/e2e_sim/$script" $args > "$out" 2>&1 < /dev/null; then
      echo "ok    $script $args"
    else
      fail=1
      echo "FAIL  $script $args"
      cat "$out"
    fi
  done <<< "$chosen"
done
exit $fail
