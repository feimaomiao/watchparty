#!/bin/bash
# Retakes the five README screenshots (docs/screenshots/*.jpg) in the real app. See README.md here.
#   ./run.sh          prepare.sh, a throwaway Jellyfin, a local watchparty, take.js, then copy the
#                     JPGs into docs/screenshots/ and stop the watchparty (Jellyfin stays up for a retake)
#   ./run.sh down     remove the Jellyfin container with all it holds (the downloads stay)
# Nothing outside $WP_SHOTS_DIR (default ~/wp-shots) and the container "wp-shots" is touched. Jellyfin
# listens on 127.0.0.1:18097 and watchparty on 127.0.0.1:8799, so neither clashes with the e2e tests'
# Jellyfin (18096) or a watchparty on 8770.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
W=${WP_SHOTS_DIR:-$HOME/wp-shots}
IMAGE=${WP_SHOTS_IMAGE:-jellyfin/jellyfin:10.11.11}
PW=wp-shots-only                           # throwaway accounts on a loopback-only server
JF=http://127.0.0.1:18097
WP=http://127.0.0.1:8799
AUTH='MediaBrowser Client="wp-shots", Device="setup", DeviceId="wp-shots-setup", Version="1.0"'

if [ "${1:-}" = down ]; then
  docker rm -fv wp-shots >/dev/null 2>&1 || true
  echo "removed wp-shots"
  exit 0
fi

"$HERE/prepare.sh"

# Jellyfin: our library only (no metadata or image fetchers), and one account per person
if ! docker ps --format '{{.Names}}' | grep -qx wp-shots; then
  docker rm -fv wp-shots >/dev/null 2>&1 || true
  PLATFORM=${WP_SHOTS_PLATFORM:-$(WP_SPTEST_IMAGE=$IMAGE bash "$REPO/tests/e2e_jellyfin/throwaway_jellyfin.sh" platform)}
  docker create --name wp-shots --platform "$PLATFORM" -p 127.0.0.1:18097:8096 -e DOTNET_EnableHWIntrinsic=0 "$IMAGE" >/dev/null
fi
# copied in, not mounted: Docker Desktop on Windows asks about every host folder a container mounts
for d in media tv; do (cd "$W/jf" && MSYS_NO_PATHCONV=1 docker cp -q "$d" wp-shots:/); done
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
case "$info" in *'"StartupWizardCompleted":false'*)
  j -X POST "$JF/Startup/Configuration" -d '{"UICulture":"en-US","MetadataCountryCode":"US","PreferredMetadataLanguage":"en"}'
  j "$JF/Startup/User" >/dev/null
  j -X POST "$JF/Startup/User" -d "{\"Name\":\"sam\",\"Password\":\"$PW\"}"
  j -X POST "$JF/Startup/RemoteAccess" -d '{"EnableRemoteAccess":true,"EnableAutomaticPortMapping":false}'
  j -X POST "$JF/Startup/Complete"
  ;;
esac
TOKEN=$(j -X POST "$JF/Users/AuthenticateByName" -d "{\"Username\":\"sam\",\"Pw\":\"$PW\"}" |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["AccessToken"])')
for u in june theo; do
  j "$JF/Users" | grep -q "\"Name\":\"$u\"" ||
    j -X POST "$JF/Users/New" -d "{\"Name\":\"$u\",\"Password\":\"$PW\"}" >/dev/null
done
NONE='"MetadataFetchers":[],"ImageFetchers":[]'
OPTS='"EnableChapterImageExtraction":false,"ExtractChapterImagesDuringLibraryScan":false,"EnableTrickplayImageExtraction":false,"ExtractTrickplayImagesDuringLibraryScan":false,"SaveLocalMetadata":false'
j "$JF/Library/VirtualFolders" | grep -q '"Name":"Movies"' ||
  j -X POST "$JF/Library/VirtualFolders?name=Movies&collectionType=movies&refreshLibrary=true&paths=%2Fmedia" \
    -d "{\"LibraryOptions\":{$OPTS,\"TypeOptions\":[{\"Type\":\"Movie\",$NONE}]}}"
j "$JF/Library/VirtualFolders" | grep -q '"Name":"Shows"' ||
  j -X POST "$JF/Library/VirtualFolders?name=Shows&collectionType=tvshows&refreshLibrary=true&paths=%2Ftv" \
    -d "{\"LibraryOptions\":{$OPTS,\"TypeOptions\":[{\"Type\":\"Series\",$NONE},{\"Type\":\"Season\",$NONE},{\"Type\":\"Episode\",$NONE}]}}"
j -X POST "$JF/Library/Refresh" >/dev/null
for _ in $(seq 1 180); do
  [ "$(count Movie)" -ge 1 ] && [ "$(count Episode)" -ge 3 ] && break
  sleep 1
done
echo "Jellyfin up on $JF"

# watchparty: this checkout, fresh state each run, nothing fetched from outside (no 7TV, no STUN)
rm -rf "$W/wp" "$W/shots" "$W/browsers"
mkdir -p "$W/wp" "$W/shots"
cat >"$W/wp/config.json" <<EOF
{"jellyfinPublicUrl": "$JF", "jellyfinServerUrl": "$JF", "ffmpeg": "",
 "sevenTv": {"enabled": false, "setIds": ["global"]}, "callStun": [], "emotePollMin": 1440}
EOF
"$(node "$REPO/tests/toolchain.js" python)" "$REPO/watchparty_server.py" --config "$W/wp/config.json" --port 8799 >"$W/wp/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do curl -sf -o /dev/null "$WP/healthz" && break || sleep 1; done

WP_SHOTS_DIR=$W WP_SHOTS_PW=$PW JF=$JF WP=$WP node "$HERE/take.js"

# 1440x810 pages drawn at 1.5x: four frames scaled to 1920x1080, and the Shows panel cut out at 1152x648
cd "$W/shots"
for n in home lobby watching call; do
  ffmpeg -loglevel error -y -i "$n.png" -vf "scale=1920:1080:flags=lanczos" -q:v 4 "$REPO/docs/screenshots/$n.jpg" </dev/null
done
ffmpeg -loglevel error -y -i downloads.png -vf "crop=1152:648:440:0" -q:v 4 "$REPO/docs/screenshots/downloads.jpg" </dev/null
echo "done: look at docs/screenshots/*.jpg (git diff --stat), then ./run.sh down"
