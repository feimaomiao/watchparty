#!/bin/bash
# A throwaway Jellyfin for rejoin.js: the stock jellyfin/jellyfin image (the version production
# runs) on 127.0.0.1:18096 of the docker host, two generated 10-minute test movies, and two test
# accounts (wp-alice, an admin, and wp-bob) that exist only inside this container.
# Run it ON the docker host as a file (scp it to server, then ssh user@server bash wp-sptest.sh;
# NOT `bash -s < file`: docker run would eat the rest of the script from stdin), then tunnel
# 18096 to the laptop. Nothing outside $DIR and the container "wp-sptest" is touched.
# On an Apple M4 host whose VM advertises SME the arm64 image died with SIGILL (exit 132)
# at random moments, later at every start, with .NET's hardware intrinsics off too (2026-10-11):
# it runs as linux/amd64 under Rosetta instead (WP_SPTEST_PLATFORM), intrinsics still off. No
# images are made for the movies either: nothing a sync test needs.
#   up   (default)  create and configure it        down  remove the container and $DIR
set -eu
DIR=${WP_SPTEST_DIR:-$HOME/wp-sptest}
IMAGE=${WP_SPTEST_IMAGE:-jellyfin/jellyfin:10.11.11}
PLATFORM=${WP_SPTEST_PLATFORM:-linux/amd64}
PW=${WP_E2E_JF_PW:-wp-e2e-test}       # throwaway accounts on a loopback-only server
URL=http://127.0.0.1:18096
AUTH='MediaBrowser Client="wp-e2e", Device="setup", DeviceId="wp-e2e-setup", Version="1.0"'

if [ "${1:-up}" = down ]; then
  docker rm -f wp-sptest >/dev/null 2>&1 || true
  rm -rf "$DIR"
  echo "removed wp-sptest and $DIR"
  exit 0
fi

mkdir -p "$DIR/config" "$DIR/cache" "$DIR/media"
for spec in "A (2001)|440" "B (2002)|660"; do
  name=${spec%%|*}; hz=${spec##*|}
  f="$DIR/media/WP Test $name.mp4"
  [ -s "$f" ] && continue
  docker run --rm --platform "$PLATFORM" -v "$DIR/media:/media" --entrypoint /usr/lib/jellyfin-ffmpeg/ffmpeg "$IMAGE" \
    -nostdin -hide_banner -loglevel error -f lavfi -i "testsrc2=size=640x360:rate=25" \
    -f lavfi -i "sine=frequency=$hz:sample_rate=48000" -t 600 -c:v libx264 -preset veryfast \
    -pix_fmt yuv420p -g 50 -c:a aac -b:a 96k -movflags +faststart "/media/WP Test $name.mp4" </dev/null
done

docker rm -f wp-sptest >/dev/null 2>&1 || true
docker run -d --name wp-sptest --platform "$PLATFORM" -p 127.0.0.1:18096:8096 -e DOTNET_EnableHWIntrinsic=0 \
  -v "$DIR/config:/config" -v "$DIR/cache:/cache" -v "$DIR/media:/media:ro" "$IMAGE" >/dev/null </dev/null
# /health answers 200 before the server is done loading: wait for the public info instead
info=
for i in $(seq 1 120); do
  info=$(curl -s "$URL/System/Info/Public" || true)
  case "$info" in *StartupWizardCompleted*) break ;; esac
  sleep 1
done

j() { curl -sSf -H "Content-Type: application/json" -H "Authorization: $AUTH${TOKEN:+, Token=\"$TOKEN\"}" "$@"; }
TOKEN=
case "$info" in *'"StartupWizardCompleted":false'*)
  j -X POST "$URL/Startup/Configuration" -d '{"UICulture":"en-US","MetadataCountryCode":"US","PreferredMetadataLanguage":"en"}'
  j "$URL/Startup/User" >/dev/null
  j -X POST "$URL/Startup/User" -d "{\"Name\":\"wp-alice\",\"Password\":\"$PW\"}"
  j -X POST "$URL/Startup/RemoteAccess" -d '{"EnableRemoteAccess":true,"EnableAutomaticPortMapping":false}'
  j -X POST "$URL/Startup/Complete" ;;
esac
TOKEN=$(j -X POST "$URL/Users/AuthenticateByName" -d "{\"Username\":\"wp-alice\",\"Pw\":\"$PW\"}" |
        python3 -c 'import json,sys; print(json.load(sys.stdin)["AccessToken"])')
j "$URL/Users" | grep -q '"Name":"wp-bob"' ||
  j -X POST "$URL/Users/New" -d "{\"Name\":\"wp-bob\",\"Password\":\"$PW\"}" >/dev/null
j "$URL/Library/VirtualFolders" | grep -q '"Name":"Movies"' ||
  j -X POST "$URL/Library/VirtualFolders?name=Movies&collectionType=movies&refreshLibrary=true&paths=%2Fmedia" \
    -d '{"LibraryOptions":{"EnableChapterImageExtraction":false,"ExtractChapterImagesDuringLibraryScan":false,
         "EnableTrickplayImageExtraction":false,"ExtractTrickplayImagesDuringLibraryScan":false,
         "TypeOptions":[{"Type":"Movie","MetadataFetchers":[],"ImageFetchers":[]}]}}'
n=0
for i in $(seq 1 120); do
  n=$(j "$URL/Items?Recursive=true&IncludeItemTypes=Movie" | python3 -c 'import json,sys; print(json.load(sys.stdin)["TotalRecordCount"])')
  [ "$n" -ge 2 ] && break
  sleep 1
done
echo "wp-sptest up on $URL with $n movies (accounts wp-alice, wp-bob)"
