#!/bin/bash
# No folder of the host is mounted: for each one, Docker Desktop on Windows asks the person at the screen, and won't
# start again once it is gone; and Jellyfin's database dies on one (exit 135).
# Where the docker host is arm64 and the Linux VM advertises SME, the arm64 image died with SIGILL (exit 132) at random
# moments (Apple M4, 2026-10-11), so there it runs as linux/amd64.
set -eu
IMAGE=${WP_SPTEST_IMAGE:-jellyfin/jellyfin:12.4}
PW=${WP_E2E_JF_PW:-wp-e2e-test}
MAX=${WP_SPTEST_MAX:-2}
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=${WP_SPTEST_CHECKOUT:-$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null || echo "$HERE")}
LABEL=wp-sptest.checkout
AUTH='MediaBrowser Client="wp-e2e", Device="setup", DeviceId="wp-e2e-setup", Version="1.0"'

docker version >/dev/null

use() {
  S=
  [ "$1" = 0 ] || S=-$1
  NAME=wp-sptest$S
  PORT=$((18096 + 100 * $1))
  URL=http://127.0.0.1:$PORT
}
mine() {
  local name
  name=$(docker ps -a --filter "label=$LABEL=$CHECKOUT" --format '{{.Names}}' | head -n 1)
  case "$name" in '') return 1 ;; wp-sptest) use 0 ;; *) use "${name##*-}" ;; esac
}
volumes_gone() { docker volume rm -f "$NAME-config" "$NAME-cache" "$NAME-media" "$NAME-tv" >/dev/null; }

case "${1:-up}" in
up | platform) ;;
down)
  mine || { echo "this checkout has no throwaway Jellyfin ($CHECKOUT)"; exit 0; }
  docker rm -fv "$NAME" "$NAME-make" >/dev/null 2>&1 || true
  volumes_gone
  echo "removed $NAME and its volumes"
  exit 0
  ;;
url)
  mine || { echo "this checkout has no throwaway Jellyfin: bash tests/e2e_jellyfin/throwaway_jellyfin.sh" >&2; exit 1; }
  echo "$URL"
  exit 0
  ;;
*)
  echo "usage: throwaway_jellyfin.sh [up|down|url|platform]" >&2
  exit 2
  ;;
esac

NATIVE=linux/$(docker version -f '{{.Server.Arch}}')
PLATFORM=${WP_SPTEST_PLATFORM:-}
if [ -z "$PLATFORM" ]; then
  PLATFORM=$NATIVE
  if [ "$NATIVE" = linux/arm64 ] &&
    docker run --rm --platform "$NATIVE" --entrypoint grep "$IMAGE" -qw sme /proc/cpuinfo </dev/null; then
    PLATFORM=linux/amd64
  fi
fi
if [ "${1:-up}" = platform ]; then
  echo "$PLATFORM"
  exit 0
fi

make() {
  docker rm -fv "$NAME-make" >/dev/null 2>&1 || true
  { cat <<'FILM'; cat; } |
film() {
  local f=$1 made="/tmp/made.${1##*.}"
  shift
  /usr/lib/jellyfin-ffmpeg/ffmpeg -nostdin -hide_banner -loglevel error -y "$@" "$made" </dev/null
  mv "$made" "$f.part"
  mv "$f.part" "$f"
}
FILM
    docker run --rm -i --name "$NAME-make" --init -e TINI_KILL_PROCESS_GROUP=1 --platform "$NATIVE" \
      -v "wp-sptest$S-media:/media" -v "wp-sptest$S-tv:/tv" --entrypoint bash "$IMAGE" -eu -s
}

create() {
  docker create --name "$NAME" --label "$LABEL=$CHECKOUT" --platform "$PLATFORM" -p "127.0.0.1:$PORT:8096" \
    -e DOTNET_EnableHWIntrinsic=0 -v "wp-sptest$S-config:/config" -v "wp-sptest$S-cache:/cache" \
    -v "wp-sptest$S-media:/media" -v "wp-sptest$S-tv:/tv" "$IMAGE" >/dev/null </dev/null
}
lost() { # was it for the name, taken just now? Docker keeps a name a moment before it knows the container
  for _ in 1 2 3 4 5; do
    ! docker container inspect "$NAME" >/dev/null 2>&1 || return 0
    sleep 1
  done
  return 1
}
claim() {
  local n seen id status owner held=
  if mine; then
    docker rm -fv "$NAME" >/dev/null
    docker volume rm -f "$NAME-config" "$NAME-cache" >/dev/null
    create
    return
  fi
  for ((n = 0; n < MAX; n++)); do
    use "$n"
    seen=$(docker container inspect -f "{{.Id}}|{{.State.Status}}|{{index .Config.Labels \"$LABEL\"}}" "$NAME" 2>/dev/null || true)
    if [ -n "$seen" ]; then
      IFS='|' read -r id status owner <<<"$seen"
      if [ "$status" != exited ] && { [ -z "$owner" ] || [ -e "$owner" ]; }; then
        held+="  $NAME: ${owner:-made by an older copy of this script; docker rm -fv $NAME removes it}"$'\n'
        continue
      fi
      docker rm -fv "$id" "$NAME-make" >/dev/null 2>&1 || true
    fi
    volumes_gone || { held+="  $NAME: its volumes are in use"$'\n'; continue; }
    if create; then return; fi
    lost || exit 1
    held+="  $NAME: another checkout, just now"$'\n'
  done
  printf 'no throwaway Jellyfin to spare, all %s are taken:\n%s' "$MAX" "$held" >&2
  echo 'Wait, or if nobody is testing there run its own "tests/e2e_jellyfin/throwaway_jellyfin.sh down".' >&2
  exit 1
}
claim

make <<'MAKE'
picture=/tmp/picture.mp4
drawn() {
  [ -s "$picture" ] || film "$picture" -f lavfi -i "testsrc2=size=640x360:rate=25" -t 600 \
    -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 50
}
for spec in "A (2001)|440" "B (2002)|660"; do
  name=${spec%%|*}; hz=${spec##*|}
  f="/media/WP Test $name.mp4"
  [ -s "$f" ] && continue
  drawn
  film "$f" -i "$picture" -f lavfi -i "sine=frequency=$hz:sample_rate=48000" -t 600 \
    -c:v copy -c:a aac -b:a 96k -movflags +faststart
done
for i in $(seq 0 59); do
  printf '%d\n00:%02d:%02d,000 --> 00:%02d:%02d,000\nline %d at %d:%02d\n\n' $((i + 1)) \
    $((i * 10 / 60)) $((i * 10 % 60 + 1)) $((i * 10 / 60)) $((i * 10 % 60 + 8)) $((i + 1)) $((i * 10 / 60)) $((i * 10 % 60))
done >/tmp/c.srt
like_production() {
  [ -s "$1" ] && return
  drawn
  film "$1" -i "$picture" -f lavfi -i "sine=frequency=$3:sample_rate=48000" \
    -f lavfi -i "sine=frequency=330:sample_rate=48000" -i /tmp/c.srt -t "$2" \
    -map 0:v -map 1:a -map 2:a -map 3:s -c:v copy \
    -c:a:0 ac3 -ac:a:0 6 -b:a:0 384k -c:a:1 aac -ac:a:1 2 -b:a:1 96k -c:s srt \
    -metadata:s:a:0 language=eng -metadata:s:a:0 title=Surround -metadata:s:a:1 language=jpn \
    -metadata:s:s:0 language=eng -disposition:a:0 default
}
like_production "/media/WP Test C (2003).mkv" 600 550
f="/media/WP Test D (2006).mkv"
if [ ! -s "$f" ]; then
  {
    printf '[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\n'
    printf 'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BorderStyle, Outline, Alignment, MarginV\n'
    printf 'Style: Main,DejaVu Sans Mono,28,&H0000FFFF,&H00000000,1,2,2,20\n\n[Events]\nFormat: Layer, Start, End, Style, Text\n'
    for i in $(seq 0 59); do
      printf 'Dialogue: 0,0:00:%02d.00,0:00:%02d.99,Main,ass line %d\n' $i $i $i
      printf 'Dialogue: 0,0:00:%02d.00,0:00:%02d.99,Main,{\\pos(160,60)\\frz10}SIGN %d\n' $i $i $i
    done
  } >/tmp/d.ass
  drawn
  film "$f" -i "$picture" -f lavfi -i "sine=frequency=770:sample_rate=48000" -i /tmp/d.ass \
    -t 60 -map 0:v -map 1:a -map 2:s \
    -c:v copy -c:a aac -b:a 96k -c:s ass -metadata:s:s:0 language=eng \
    -attach /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf -metadata:s:t:0 mimetype=application/x-truetype-font
fi
# AC3 alone is NOT enough: Chrome direct-played those episodes as originals (2026-10-16).
mkdir -p "/tv/WP Show/Season 01"
for n in 1 2 3 4 5; do
  like_production "/tv/WP Show/Season 01/WP Show - S01E0$n.mkv" 120 $((300 + n * 100))
done
mkdir -p "/tv/WP Plain/Season 01"
for n in 1 2; do
  f="/tv/WP Plain/Season 01/WP Plain - S01E0$n.mp4"
  [ -s "$f" ] && continue
  drawn
  film "$f" -i "$picture" -f lavfi -i "sine=frequency=$((500 + n * 111)):sample_rate=48000" -t 600 \
    -c:v copy -c:a aac -b:a 96k -movflags +faststart
done
MAKE

docker start "$NAME" >/dev/null
failed() {
  [ $? -ne 0 ] || return 0
  echo "setup failed; $NAME ($PLATFORM): $(docker inspect -f '{{.State.Status}}, exit code {{.State.ExitCode}}' "$NAME"). Its last lines:" >&2
  docker logs --tail 15 "$NAME" >&2
}
trap failed EXIT
# /health answers 200 before the server is done loading: wait for the public info instead
info=
for i in $(seq 1 120); do
  info=$(curl -s "$URL/System/Info/Public" || true)
  case "$info" in *StartupWizardCompleted*) break ;; esac
  [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || break
  sleep 1
done
case "$info" in *StartupWizardCompleted*) ;; *) exit 1 ;; esac

j() { curl -sSf -H "Content-Type: application/json" -H "Authorization: $AUTH${TOKEN:+, Token=\"$TOKEN\"}" "$@"; }
TOKEN=
j -X POST "$URL/Startup/Configuration" -d '{"UICulture":"en-US","MetadataCountryCode":"US","PreferredMetadataLanguage":"en"}'
j "$URL/Startup/User" >/dev/null
j -X POST "$URL/Startup/User" -d "{\"Name\":\"wp-alice\",\"Password\":\"$PW\"}"
j -X POST "$URL/Startup/RemoteAccess" -d '{"EnableRemoteAccess":true,"EnableAutomaticPortMapping":false}'
j -X POST "$URL/Startup/Complete"
TOKEN=$(j -X POST "$URL/Users/AuthenticateByName" -d "{\"Username\":\"wp-alice\",\"Pw\":\"$PW\"}" |
        python3 -c 'import json,sys; print(json.load(sys.stdin)["AccessToken"])')
j -X POST "$URL/Users/New" -d "{\"Name\":\"wp-bob\",\"Password\":\"$PW\"}" >/dev/null
j -X POST "$URL/Library/VirtualFolders?name=Movies&collectionType=movies&refreshLibrary=true&paths=%2Fmedia" \
    -d '{"LibraryOptions":{"EnableChapterImageExtraction":false,"ExtractChapterImagesDuringLibraryScan":false,
         "EnableTrickplayImageExtraction":false,"ExtractTrickplayImagesDuringLibraryScan":false,
         "TypeOptions":[{"Type":"Movie","MetadataFetchers":[],"ImageFetchers":[]}]}}'
j -X POST "$URL/Library/VirtualFolders?name=Shows&collectionType=tvshows&refreshLibrary=true&paths=%2Ftv" \
    -d '{"LibraryOptions":{"EnableChapterImageExtraction":false,"ExtractChapterImagesDuringLibraryScan":false,
         "EnableTrickplayImageExtraction":false,"ExtractTrickplayImagesDuringLibraryScan":false,
         "TypeOptions":[{"Type":"Series","MetadataFetchers":[],"ImageFetchers":[]},
                        {"Type":"Season","MetadataFetchers":[],"ImageFetchers":[]},
                        {"Type":"Episode","MetadataFetchers":[],"ImageFetchers":[]}]}}'
# ready once every file is in the library with its streams read: an item is listed before that, and a page that
# opens it then finds no sound and no subtitles in it
want=$(MSYS_NO_PATHCONV=1 docker exec "$NAME" find /media /tv '(' -name '*.mp4' -o -name '*.mkv' ')' | wc -l)
[ "$want" -gt 0 ] || { echo "found no movies in the container" >&2; exit 1; }
scanning() {
  j "$URL/ScheduledTasks" | python3 -c 'import json,sys; sys.exit(all(t["State"] == "Idle" for t in json.load(sys.stdin) if t["Key"] == "RefreshLibrary"))'
}
# A new library is scanned by itself. A scan that ended without all of it is asked for again, but never during one:
# Jellyfin 12.4 can then cancel that one and find nothing (2026-12-24).
got=0
for i in $(seq 1 120); do
  got=$(j "$URL/Items?Recursive=true&IncludeItemTypes=Movie,Episode&Fields=MediaStreams" |
        python3 -c 'import json,sys; print(sum(bool(i.get("MediaStreams")) for i in json.load(sys.stdin)["Items"]))')
  [ "$got" -ge "$want" ] && break
  scanning || j -X POST "$URL/Library/Refresh" >/dev/null
  sleep 1
done
[ "$got" -ge "$want" ] || { echo "only $got of the $want movies and episodes are in the library after 2 minutes" >&2; exit 1; }
echo "$NAME up on $URL with $got movies and episodes (accounts wp-alice, wp-bob)"
