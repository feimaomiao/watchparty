#!/bin/bash
# Adds "WP Plain" to the throwaway Jellyfin (tests/e2e_jellyfin/throwaway_jellyfin.sh, already up): a
# show of two 10-minute mp4 episodes (H.264 + AAC), so a party copy of one is the ORIGINAL straight
# from Jellyfin -- the stock throwaway's show is mkv + AC3, whose copies are conversions.
# For downloads_bad_link.js plain. Same environment as the throwaway (WP_SPTEST_DIR, WP_SPTEST_IMAGE).
set -eu
DIR=${WP_SPTEST_DIR:-$HOME/wp-sptest}
IMAGE=${WP_SPTEST_IMAGE:-jellyfin/jellyfin:10.11.11}
NATIVE=linux/$(docker version -f '{{.Server.Arch}}') # as the throwaway makes its movies
PW=${WP_E2E_JF_PW:-wp-e2e-test}
URL=http://127.0.0.1:18096
AUTH='MediaBrowser Client="wp-e2e", Device="setup", DeviceId="wp-e2e-plain", Version="1.0"'
mkdir -p "$DIR/tv/WP Plain/Season 01"
for n in 1 2; do
  f="$DIR/tv/WP Plain/Season 01/WP Plain - S01E0$n.mp4"
  [ -s "$f" ] && continue
  docker run --rm --platform "$NATIVE" -v "$DIR/tv:/tv" --entrypoint /usr/lib/jellyfin-ffmpeg/ffmpeg "$IMAGE" \
    -nostdin -hide_banner -loglevel error -f lavfi -i "testsrc2=size=640x360:rate=25" \
    -f lavfi -i "sine=frequency=$((500 + n * 111)):sample_rate=48000" -t 600 -c:v libx264 -preset veryfast \
    -pix_fmt yuv420p -g 50 -c:a aac -b:a 96k -movflags +faststart "/tv/WP Plain/Season 01/WP Plain - S01E0$n.mp4" </dev/null
done
TOKEN=$(curl -sSf -X POST "$URL/Users/AuthenticateByName" -H 'Content-Type: application/json' -H "Authorization: $AUTH" \
  -d "{\"Username\":\"wp-alice\",\"Pw\":\"$PW\"}" | python3 -c 'import sys, json; print(json.load(sys.stdin)["AccessToken"])')
curl -sSf -o /dev/null -X POST "$URL/Library/Refresh" -H "X-Emby-Token: $TOKEN"
n=0
for i in $(seq 1 60); do
  n=$(curl -sSf "$URL/Items?Recursive=true&IncludeItemTypes=Episode&searchTerm=WP%20Plain" -H "X-Emby-Token: $TOKEN" |
    python3 -c 'import sys, json; print(len(json.load(sys.stdin)["Items"]))')
  [ "$n" -ge 2 ] && break
  sleep 2
done
[ "$n" -ge 2 ] || { echo "WP Plain did not show up in the library" >&2; exit 1; }
echo "WP Plain is in the library ($n episodes)"
