#!/bin/bash
# A throwaway Jellyfin for the e2e tests that need one (tests/e2e_room, tests/e2e_sim, admin_login.py): the
# stock jellyfin/jellyfin image (the version production runs) on 127.0.0.1:18096 or :18196 of the docker host,
# generated test movies (three 10-minute ones and a 1-minute one) and two shows (five episodes that are
# converted, two that play as they are), and two test accounts (wp-alice, an admin, and wp-bob) that exist
# only inside this container. .github/workflows/e2e.yml runs those tests with it.
# Each checkout (a worktree is one) gets its own, so two can test at once: the first is wp-sptest on 18096, the
# second wp-sptest-1 on 18196, and the test scripts find theirs by themselves (instance.js). A label on the
# container says whose it is. "up" and "down" never touch another checkout's; when WP_SPTEST_MAX of them (2: they
# convert video, beside whatever else the machine does) are taken, "up" says by whom and stops. One that is
# stopped, or whose checkout is gone, is free to take.
# Run it ON the docker host as a file: this machine's own docker (what tests/e2e_room/room.js wants,
# see there), or another host's (scp it there, then ssh <host> bash wp-sptest.sh), then tunnel its port back
# here and set WP_SPTEST_URL. Nothing outside the containers "wp-sptest" and "wp-sptest-make" and the volumes
# wp-sptest-config, -cache, -media and -tv (or wp-sptest-1's) is touched. No folder of the host is mounted: for
# each one, Docker Desktop on Windows asks the person at the screen, and won't start again once it is gone; and
# Jellyfin's database dies on one (exit 135). A test that needs a film of its own makes, reads and
# removes it with docker exec.
# On Windows run it in Git Bash, with Docker Desktop.
# It runs on the docker host's own platform, except where that is arm64 and the Linux VM advertises SME:
# there the arm64 image died with SIGILL (exit 132) at random moments, later at every start, with .NET's
# hardware intrinsics off too (Apple M4, 2026-10-11), so it runs as linux/amd64, emulated. The same
# host was fine once its VM stopped advertising SME (2026-12-21). WP_SPTEST_PLATFORM overrides the
# choice. The movies are always made on the host's own platform: emulated, one took 117 s instead of 8.
# No images are made for the movies: nothing a test needs. Their picture is one and the same, encoded once.
#   up   (default)  a new Jellyfin, configured: nothing watched, nobody signed in (an earlier one's movies stay,
#                   its accounts and history go: tests that find episodes already played fail for no reason)
#   down            remove this checkout's container and its volumes, the movies too
#   url             print this checkout's address
#   platform        print the platform it would run on
set -eu
IMAGE=${WP_SPTEST_IMAGE:-jellyfin/jellyfin:12.4}
PW=${WP_E2E_JF_PW:-wp-e2e-test}       # throwaway accounts on a loopback-only server
MAX=${WP_SPTEST_MAX:-2}
HERE=$(cd "$(dirname "$0")" && pwd)
# whose it is, written as instance.js writes it (tests/on-commit.js sets it: its worktree is only for the command)
CHECKOUT=${WP_SPTEST_CHECKOUT:-$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null || echo "$HERE")}
LABEL=wp-sptest.checkout
AUTH='MediaBrowser Client="wp-e2e", Device="setup", DeviceId="wp-e2e-setup", Version="1.0"'

docker version >/dev/null # not running: say so, not "no such container"

use() { # <n>: the names and the port of the nth one, counted from 0
  S=
  [ "$1" = 0 ] || S=-$1
  NAME=wp-sptest$S
  PORT=$((18096 + 100 * $1)) # (18097 is docs/screenshots/staging/run.sh's)
  URL=http://127.0.0.1:$PORT
}
mine() { # this checkout's, if it has one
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

make() { # (--init and TINI_...: as the container's first process bash ignores Ctrl-C, and so would its ffmpeg)
  docker rm -fv "$NAME-make" >/dev/null 2>&1 || true # an interrupted run's goes on by itself
  { cat <<'FILM'; cat; } |
film() { # <file> <ffmpeg's arguments>: the file is there whole or not at all (a run may be interrupted)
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

# Made before the movies are, and only then started: Docker gives a name to one container, so of two
# checkouts that start at the same moment one gets it and the other goes on to the next.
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
  if mine; then # its movies stay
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
      docker rm -fv "$id" "$NAME-make" >/dev/null 2>&1 || true # by id: the name may be another's by now
    fi
    # (a volume in use can't be removed: somebody is making movies there)
    volumes_gone || { held+="  $NAME: its volumes are in use"$'\n'; continue; }
    if create; then return; fi
    lost || exit 1 # docker has said what it is
    held+="  $NAME: another checkout, just now"$'\n'
  done
  printf 'no throwaway Jellyfin to spare, all %s are taken:\n%s' "$MAX" "$held" >&2
  echo 'Wait, or if nobody is testing there run its own "tests/e2e_jellyfin/throwaway_jellyfin.sh down".' >&2
  exit 1
}
claim

make <<'MAKE'
picture=/tmp/picture.mp4
drawn() { # the picture of every movie, 10 minutes of it: drawing and encoding it is most of the work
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
like_production() { # <file> <seconds> <Hz of the first sound>
  # a movie shaped like most of production's (2026-10-13: 39 of 43 movies are mkv with
  # AC3/EAC3/DTS/TrueHD first, which no browser plays, so a party copy has to be converted): mkv,
  # AC3 5.1 first, an AAC stereo second track, embedded English subtitles that say where they are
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
# tests/e2e_room/room.js: styled subtitles the room draws itself (libass): mp4-compatible streams in
# mkv (direct play in Chrome), an ASS track with a dialogue line and a positioned sign each second,
# and the font it names attached to the file (as anime releases do)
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
# the room's shows (tests/e2e_room/room.js: an episode moving on, episodes downloading ahead): five 2-minute
# episodes in C's exact shape, so each copy is a conversion (AC3 alone was NOT enough: Chrome
# direct-played those as originals, 2026-10-16); its own library at /tv
mkdir -p "/tv/WP Show/Season 01"
for n in 1 2 3 4 5; do
  like_production "/tv/WP Show/Season 01/WP Show - S01E0$n.mkv" 120 $((300 + n * 100))
done
# a show whose episodes play as they are (H.264 + AAC in mp4), so a party copy of one is the original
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
# from here on a failure says what became of Jellyfin, not only which request got no answer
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
[ "$want" -gt 0 ] || { echo "found no movies in the container" >&2; exit 1; } # (docker exec failed: 0 of 0 is not up)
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
