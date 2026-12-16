#!/bin/bash
# Every simulation in this folder, one after another (never side by side: see lib.js), against the
# throwaway Jellyfin that is already up. ~20 min. Prints each one's last line and exits 1 if any failed.
#   bash tests/e2e_sim/run.sh        (WP_SIM_ROOT=<checkout> to run another checkout's server and pages)
cd "$(dirname "$0")/../.." || exit 1
bash tests/e2e_sim/plain_show.sh || exit 1
out=$(mktemp -d)
fail=0
run() {
  name=$(echo "$*" | tr ' /' '__')
  if node "tests/e2e_sim/$1" "${@:2}" > "$out/$name.txt" 2>&1; then echo "ok    $*"; else fail=1; echo "FAIL  $*   ($out/$name.txt)"; grep -E "FAIL|ERROR" "$out/$name.txt" | cut -c1-300; fi
}
run start_hidden_tab.js
run start_hidden_tab.js solo
run hidden_next.js
run hidden_next.js off
run hidden_next.js real
run copies_hidden_tab.js
run copies_hidden_tab.js nocache
run downloads_bad_link.js cuts conv
run downloads_bad_link.js hangs conv
run downloads_bad_link.js night conv
run downloads_bad_link.js cuts plain
run downloads_bad_link.js hangs plain
run socket_drops.js
run socket_drops.js late
run reload.js
run reload.js real
run camera_glide.js
run camera_glide.js float
run pure_popout.js pop-first
run pure_popout.js pure-first
run pure_popout.js night
echo "output: $out"
exit $fail
