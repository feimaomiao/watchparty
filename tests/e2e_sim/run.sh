#!/bin/bash
# The simulations in this folder, one after another (never side by side: see lib.ts), against the
# throwaway Jellyfin that is already up. ~30 min for all. A failed one's output is printed whole; exits 1 if any did.
#   bash tests/e2e_sim/run.sh                                        all of them
#   bash tests/e2e_sim/run.sh reload.ts 'downloads_bad_link.ts .* conv'   only the runs below that begin like this
# WP_SIM_ROOT=<checkout> runs another checkout's server and pages.
# .github/workflows/e2e.yml shares these runs out over its jobs; tests/server/test_workflows.py checks that none is
# left out.
cd "$(dirname "$0")/../.." || exit 1
runs='start_hidden_tab.ts
start_hidden_tab.ts solo
hidden_next.ts
hidden_next.ts off
hidden_next.ts real
copies_hidden_tab.ts
copies_hidden_tab.ts nocache
downloads_bad_link.ts cuts conv
downloads_bad_link.ts hangs conv
downloads_bad_link.ts night conv
downloads_bad_link.ts cuts plain
downloads_bad_link.ts hangs plain
socket_drops.ts
socket_drops.ts late
reload.ts
reload.ts real
camera_glide.ts
camera_glide.ts float
pure_popout.ts pop-first
pure_popout.ts pure-first
pure_popout.ts night'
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
