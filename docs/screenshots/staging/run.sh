#!/bin/bash
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
W=${WP_SHOTS_DIR:-$HOME/wp-shots}
IMAGE=${WP_SHOTS_IMAGE:-jellyfin/jellyfin:10.11.11}
PW=wp-shots-only
JF=http://127.0.0.1:18097
WP=http://127.0.0.1:8799
AUTH='MediaBrowser Client="wp-shots", Device="setup", DeviceId="wp-shots-setup", Version="1.0"'

if [ "${1:-}" = down ]; then
  docker rm -fv wp-shots >/dev/null 2>&1 || true
  echo "removed wp-shots"
  exit 0
fi

"$HERE/prepare.sh"

docker rm -fv wp-shots >/dev/null 2>&1 || true
PLATFORM=${WP_SHOTS_PLATFORM:-$(WP_SPTEST_IMAGE=$IMAGE bash "$REPO/tests/e2e_jellyfin/throwaway_jellyfin.sh" platform)}
docker create --name wp-shots --platform "$PLATFORM" -p 127.0.0.1:18097:8096 -e DOTNET_EnableHWIntrinsic=0 "$IMAGE" >/dev/null
# copied in, not mounted: Docker Desktop on Windows asks about every host folder a container mounts
for d in media tv; do docker cp -q "$W/jf/$d" wp-shots:/; done
docker start wp-shots >/dev/null
info=
for _ in $(seq 1 180); do
  info=$(curl -s "$JF/System/Info/Public" || true)
  case "$info" in *StartupWizardCompleted*) break ;; esac
  sleep 1
done
j() { curl -sSf -H "Content-Type: application/json" -H "Authorization: $AUTH${TOKEN:+, Token=\"$TOKEN\"}" "$@"; }
count() { j "$JF/Items?Recursive=true&IncludeItemTypes=$1" | python3 -c 'import json,sys; print(json.load(sys.stdin)["TotalRecordCount"])'; }
TOKEN=
j -X POST "$JF/Startup/Configuration" -d '{"UICulture":"en-US","MetadataCountryCode":"US","PreferredMetadataLanguage":"en"}'
j "$JF/Startup/User" >/dev/null
j -X POST "$JF/Startup/User" -d "{\"Name\":\"sam\",\"Password\":\"$PW\"}"
j -X POST "$JF/Startup/RemoteAccess" -d '{"EnableRemoteAccess":true,"EnableAutomaticPortMapping":false}'
j -X POST "$JF/Startup/Complete"
TOKEN=$(j -X POST "$JF/Users/AuthenticateByName" -d "{\"Username\":\"sam\",\"Pw\":\"$PW\"}" |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["AccessToken"])')
for u in june theo; do
  j -X POST "$JF/Users/New" -d "{\"Name\":\"$u\",\"Password\":\"$PW\"}" >/dev/null
done
NONE='"MetadataFetchers":[],"ImageFetchers":[]'
OPTS='"EnableChapterImageExtraction":false,"ExtractChapterImagesDuringLibraryScan":false,"EnableTrickplayImageExtraction":false,"ExtractTrickplayImagesDuringLibraryScan":false,"SaveLocalMetadata":false'
j -X POST "$JF/Library/VirtualFolders?name=Movies&collectionType=movies&refreshLibrary=true&paths=%2Fmedia" \
  -d "{\"LibraryOptions\":{$OPTS,\"TypeOptions\":[{\"Type\":\"Movie\",$NONE}]}}"
j -X POST "$JF/Library/VirtualFolders?name=Shows&collectionType=tvshows&refreshLibrary=true&paths=%2Ftv" \
  -d "{\"LibraryOptions\":{$OPTS,\"TypeOptions\":[{\"Type\":\"Series\",$NONE},{\"Type\":\"Season\",$NONE},{\"Type\":\"Episode\",$NONE}]}}"
j -X POST "$JF/Library/Refresh" >/dev/null
for _ in $(seq 1 180); do
  [ "$(count Movie)" -ge 1 ] && [ "$(count Episode)" -ge 3 ] && break
  sleep 1
done
echo "Jellyfin up on $JF"

rm -rf "$W/wp" "$W/shots" "$W/browsers"
mkdir -p "$W/wp" "$W/shots"
cat >"$W/wp/config.json" <<EOF
{"jellyfinPublicUrl": "$JF", "jellyfinServerUrl": "$JF", "ffmpeg": "",
 "sevenTv": {"enabled": false, "setIds": ["global"]}, "callStun": [], "emotePollMin": 1440}
EOF
node "$REPO/tests/toolchain.ts" build
"$(node "$REPO/tests/toolchain.ts" python)" "$REPO/watchparty_server.py" --config "$W/wp/config.json" --port 8799 >"$W/wp/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do curl -sf -o /dev/null "$WP/healthz" && break || sleep 1; done

WP_SHOTS_DIR=$W WP_SHOTS_PW=$PW JF=$JF WP=$WP node "$HERE/take.ts"

cd "$W/shots"
for n in home lobby watching call; do
  ffmpeg -loglevel error -y -i "$n.png" -vf "scale=1920:1080:flags=lanczos" -q:v 4 "$REPO/docs/screenshots/$n.jpg" </dev/null
done
ffmpeg -loglevel error -y -i downloads.png -vf "crop=1376:774:0:0" -q:v 4 "$REPO/docs/screenshots/downloads.jpg" </dev/null
echo "done: look at docs/screenshots/*.jpg (git diff --stat), then ./run.sh down"
