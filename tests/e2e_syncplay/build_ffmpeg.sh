#!/bin/bash
# Production's ffmpeg for the e2e tests, built on this machine: the Dockerfile's ffmpeg stage (the
# version, sha256 and configure flags are read from the Dockerfile, so it can't drift from the
# image), then the Dockerfile's check that the build runs the live-audio command. localcopy.js
# runs the real watchparty app, which spawns WATCHPARTY_FFMPEG for live audio. Use this, not
# Homebrew's ffmpeg: that one links ~200 shared libraries and is ~20-25 ms slower to its first
# byte (66 ms median vs 41-45 ms, 2026-10-18); the old live-audio start (4b7dcf8) failed 3b with
# it and passed with this. The version (7.1.5 vs 9.0.2, both built this way) made no difference.
# Needs a C compiler, make and python3 (macOS: the Xcode command line tools; x86 needs nasm too).
# ~30 s on the laptop; nothing outside $DIR is touched.
#   bash tests/e2e_syncplay/build_ffmpeg.sh   prints the binary's path (built once per change to
#                                            the Dockerfile's stage)
#   WATCHPARTY_FFMPEG=$(bash tests/e2e_syncplay/build_ffmpeg.sh) node tests/e2e_syncplay/localcopy.js
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DF=$ROOT/Dockerfile
DIR=${WP_FFMPEG_DIR:-$HOME/.cache/wp-ffmpeg}
die() { echo "build_ffmpeg: $*" >&2; exit 1; }

V=$(sed -n 's/^ARG FFMPEG_VERSION=//p' "$DF")
SUM=$(sed -n 's/^ARG FFMPEG_SHA256=//p' "$DF")
# the configure flags: "RUN ./configure" up to "&& make", the line continuations joined
FLAGS=$(awk '/^RUN \.\/configure/ {p = 1} p {print} p && /&& make/ {exit}' "$DF" |
  sed -e 's/^RUN \.\/configure//' -e 's/&& make.*//' -e 's/\\$//' | tr -s ' \n' ' ')
case "$V" in [0-9]*.[0-9]*) ;; *) die "no FFMPEG_VERSION in $DF" ;; esac
[ ${#SUM} = 64 ] || die "no FFMPEG_SHA256 in $DF"
case "$FLAGS" in *--disable-everything*--enable-muxer=adts*) ;; *) die "can't read the configure flags in $DF" ;; esac
OUT=$DIR/$V
STAMP="$V $SUM $FLAGS"
if [ -x "$OUT/ffmpeg" ] && [ "$(cat "$OUT/stamp" 2>/dev/null)" = "$STAMP" ]; then echo "$OUT/ffmpeg"; exit 0; fi

rm -rf "$OUT" && mkdir -p "$OUT/src" && cd "$OUT/src"
echo "build_ffmpeg: ffmpeg $V into $OUT" >&2
curl -fsSLo ffmpeg.tar.xz "https://ffmpeg.org/releases/ffmpeg-$V.tar.xz"
if command -v sha256sum >/dev/null; then echo "$SUM  ffmpeg.tar.xz" | sha256sum -c - >&2
else echo "$SUM  ffmpeg.tar.xz" | shasum -a 256 -c - >&2; fi
tar -xJf ffmpeg.tar.xz --strip-components=1 && rm ffmpeg.tar.xz
./configure --cc="${CC:-cc}" $FLAGS > configure.log 2>&1 || die "configure failed: $OUT/src/configure.log"
make -j"$(sysctl -n hw.ncpu 2>/dev/null || nproc)" ffmpeg > make.log 2>&1 || die "make failed: $OUT/src/make.log"
# the Dockerfile's check: the live command's shape on a 5.1 wav (seek, downmix, aac, adts)
python3 -c "import wave; w = wave.open('t.wav', 'wb'); w.setnchannels(6); w.setsampwidth(2); w.setframerate(48000); w.writeframes(bytes(12 * 48000 * 3))"
./ffmpeg -nostdin -hide_banner -loglevel error -readrate 1.25 -readrate_initial_burst 10 -ss 1 -i t.wav \
  -map 0:a:0 -vn -ac 2 -c:a aac -b:a 160k -f adts t.aac
test -s t.aac && ./ffmpeg -hide_banner -h full | grep -q readrate_initial_burst || die "the build can't run the live command"
mv ffmpeg "$OUT/ffmpeg" && cd "$OUT" && rm -rf src
echo "$STAMP" > stamp
echo "$OUT/ffmpeg"
