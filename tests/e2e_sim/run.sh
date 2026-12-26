#!/bin/bash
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
  while read -ra run; do
    if node "tests/e2e_sim/${run[0]}" "${run[@]:1}" > "$out" 2>&1 < /dev/null; then
      echo "ok    ${run[*]}"
    else
      fail=1
      echo "FAIL  ${run[*]}"
      cat "$out"
    fi
  done <<< "$chosen"
done
exit $fail
