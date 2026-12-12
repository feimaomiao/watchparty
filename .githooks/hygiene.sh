#!/bin/bash
# File hygiene, from pre-commit-hooks (the package, pinned in uv.lock; not the pre-commit framework,
# which would stash unstaged edits and fix files in the working tree): trailing whitespace, the final
# newline, line endings, byte order marks, conflict markers, YAML/TOML/JSON/XML syntax, private keys,
# large added files, case-only name clashes, shebangs on executables.
#
# It checks the files named, under the current directory:
#   - .githooks/pre-commit runs it inside its copy of the staged tree, on the staged files, with
#     GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE pointing the scripts' own git calls (the index, the
#     attributes) at the commit being made; they only read. The fixers can only change that copy, so
#     there they are checks: the hook fails and says what to run.
#   - CI runs it on every tracked file with --all (large files: every file, not only added ones).
#
# Usage: .githooks/hygiene.sh [--all] FILE...    HOOKS_BIN: the scripts' folder (default .venv/bin)
set -u
bin=${HOOKS_BIN:-.venv/bin}
all=0
[ "${1:-}" = --all ] && { all=1; shift; }
[ $# -gt 0 ] || exit 0
[ -x "$bin/check-yaml" ] || { echo "hygiene: pre-commit-hooks not found in $bin (uv sync)"; exit 1; }

# Vendored files stay byte for byte as upstream ships them, so they get no whitespace or newline
# checks (.prettierignore lists the same JS; rnnoise-NOTICE.txt pins rnnoise-worklet.js's sha256).
# libass-wasm-NOTICE.txt carries upstream's license text as shipped.
vendored='^web/(hls\.min\.js|subtitles-octopus(-worker)?\.js|libpgs(\.worker)?\.js|rnnoise-worklet\.js|libass-wasm-NOTICE\.txt)$'
maxkb=4096 # above the largest vendored file (subtitles-octopus-worker.wasm, ~2.2 MB)

text=() own=() execs=() yaml=() toml=() json=() xml=()
while IFS= read -r f; do # text files only: grep -I skips binaries (and empty files)
  text+=("$f")
  printf '%s\n' "$f" | grep -qE "$vendored" || own+=("$f")
  [ -x "$f" ] && execs+=("$f")
  case $f in
    *.yml | *.yaml) yaml+=("$f") ;;
    *.toml) toml+=("$f") ;;
    *.json) json+=("$f") ;;
    *.xml | *.svg) xml+=("$f") ;;
  esac
done < <(grep -Il '' -- "$@" 2>/dev/null)

fail=0
# run SCRIPT [ARGS...] -- FILE...: runs it when there are files
run() {
  local script=$1 args=()
  shift
  while [ "$1" != -- ]; do args+=("$1"); shift; done
  shift
  [ $# -gt 0 ] || return 0
  "$bin/$script" ${args[@]+"${args[@]}"} "$@" && return 0
  fail=1
  case $script in # the fixers' fix, for the files they named, in your checkout
    *-fixer | fix-byte-order-marker) echo "hygiene: $script failed (fix: .venv/bin/$script FILE...)" ;;
    mixed-line-ending) echo "hygiene: $script failed (fix: .venv/bin/$script --fix=lf FILE...)" ;;
    *) echo "hygiene: $script failed" ;;
  esac
}

run trailing-whitespace-fixer -- ${own[@]+"${own[@]}"}
run end-of-file-fixer -- ${own[@]+"${own[@]}"}
run mixed-line-ending --fix=no -- ${own[@]+"${own[@]}"}
run fix-byte-order-marker -- ${own[@]+"${own[@]}"}
run check-merge-conflict --assume-in-merge -- ${text[@]+"${text[@]}"}
run check-yaml -- ${yaml[@]+"${yaml[@]}"}
run check-toml -- ${toml[@]+"${toml[@]}"}
run check-json -- ${json[@]+"${json[@]}"}
run check-xml -- ${xml[@]+"${xml[@]}"}
run check-executables-have-shebangs -- ${execs[@]+"${execs[@]}"}
run detect-private-key -- "$@"
run check-case-conflict -- "$@"
if [ $all = 1 ]; then
  run check-added-large-files --maxkb=$maxkb --enforce-all -- "$@"
else
  run check-added-large-files --maxkb=$maxkb -- "$@"
fi

exit $fail
