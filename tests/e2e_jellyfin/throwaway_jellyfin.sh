#!/bin/bash
# A throwaway Jellyfin for the manual e2e tests (tests/e2e_room/*.js, admin_login.py): the stock
# jellyfin/jellyfin image (the version production runs) on 127.0.0.1:18096 of the docker host,
# generated test movies (three 10-minute ones and a 1-minute one) and a five-episode show, and two test
# accounts (wp-alice, an admin, and wp-bob) that exist only inside this container.
# Run it ON the docker host as a file: this machine's own docker (what tests/e2e_room/room.js wants,
# see there), or another host's (scp it there, then ssh <host> bash
# wp-sptest.sh; NOT `bash -s < file`: docker run would eat the rest of the script from stdin),
# then tunnel 18096 back here. Nothing outside $DIR, the container "wp-sptest" and its two volumes is
# touched. Jellyfin's own files are in the volumes: on a Windows folder its database kills it (exit 135).
# On Windows run it in Git Bash, with Docker Desktop.
# It runs on the docker host's own platform, except where that is arm64 and the Linux VM advertises SME:
# there the arm64 image died with SIGILL (exit 132) at random moments, later at every start, with .NET's
# hardware intrinsics off too (Apple M4, 2026-10-11), so it runs as linux/amd64, emulated. The same
# host was fine once its VM stopped advertising SME (2026-12-21). WP_SPTEST_PLATFORM overrides the
# choice. The movies are always made on the host's own platform: emulated, one took 117 s instead of 8.
# No images are made for the movies: nothing a test needs.
#   up   (default)  create and configure it        down  remove the container, its volumes and $DIR
#   platform        print the platform it would run on
set -eu
DIR=${WP_SPTEST_DIR:-$HOME/wp-sptest}
IMAGE=${WP_SPTEST_IMAGE:-jellyfin/jellyfin:10.11.11}
PW=${WP_E2E_JF_PW:-wp-e2e-test}       # throwaway accounts on a loopback-only server
URL=http://127.0.0.1:18096
case "$(uname -s)" in
  MINGW* | MSYS*) # Git Bash: the paths below are the container's, not to be made into Windows ones
    export MSYS_NO_PATHCONV=1
    DIR=$(cygpath -m "$DIR") ;;
esac
AUTH='MediaBrowser Client="wp-e2e", Device="setup", DeviceId="wp-e2e-setup", Version="1.0"'

if [ "${1:-up}" = down ]; then
  docker rm -f wp-sptest >/dev/null 2>&1 || true
  docker volume rm wp-sptest-config wp-sptest-cache >/dev/null 2>&1 || true
  if [ -n "${MSYS_NO_PATHCONV:-}" ]; then
    # Docker Desktop keeps a list of the folders it has shared and won't start again with one missing
    [ ! -d "$DIR" ] || find "$DIR" -type f -delete
    echo "removed wp-sptest and emptied $DIR"
  else
    rm -rf "$DIR"
    echo "removed wp-sptest and $DIR"
  fi
  exit 0
fi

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

mkdir -p "$DIR/media" "$DIR/tv"
for spec in "A (2001)|440" "B (2002)|660"; do
  name=${spec%%|*}; hz=${spec##*|}
  f="$DIR/media/WP Test $name.mp4"
  [ -s "$f" ] && continue
  docker run --rm --platform "$NATIVE" -v "$DIR/media:/media" --entrypoint /usr/lib/jellyfin-ffmpeg/ffmpeg "$IMAGE" \
    -nostdin -hide_banner -loglevel error -f lavfi -i "testsrc2=size=640x360:rate=25" \
    -f lavfi -i "sine=frequency=$hz:sample_rate=48000" -t 600 -c:v libx264 -preset veryfast \
    -pix_fmt yuv420p -g 50 -c:a aac -b:a 96k -movflags +faststart "/media/WP Test $name.mp4" </dev/null
done
# a movie shaped like most of production's (2026-10-13: 39 of 43 movies are mkv with
# AC3/EAC3/DTS/TrueHD first, which no browser plays, so a party copy has to be converted): mkv,
# AC3 5.1 first, an AAC stereo second track, embedded English subtitles that say where they are
f="$DIR/media/WP Test C (2003).mkv"
if [ ! -s "$f" ]; then
  mkdir -p "$DIR/gen"
  for i in $(seq 0 59); do
    printf '%d\n00:%02d:%02d,000 --> 00:%02d:%02d,000\nline %d at %d:%02d\n\n' $((i + 1)) \
      $((i * 10 / 60)) $((i * 10 % 60 + 1)) $((i * 10 / 60)) $((i * 10 % 60 + 8)) $((i + 1)) $((i * 10 / 60)) $((i * 10 % 60))
  done > "$DIR/gen/c.srt"
  docker run --rm --platform "$NATIVE" -v "$DIR/media:/media" -v "$DIR/gen:/gen" \
    --entrypoint /usr/lib/jellyfin-ffmpeg/ffmpeg "$IMAGE" -nostdin -hide_banner -loglevel error \
    -f lavfi -i "testsrc2=size=640x360:rate=25" -f lavfi -i "sine=frequency=550:sample_rate=48000" \
    -f lavfi -i "sine=frequency=330:sample_rate=48000" -i /gen/c.srt -t 600 \
    -map 0:v -map 1:a -map 2:a -map 3:s -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 50 \
    -c:a:0 ac3 -ac:a:0 6 -b:a:0 384k -c:a:1 aac -ac:a:1 2 -b:a:1 96k -c:s srt \
    -metadata:s:a:0 language=eng -metadata:s:a:0 title=Surround -metadata:s:a:1 language=jpn \
    -metadata:s:s:0 language=eng -disposition:a:0 default "/media/WP Test C (2003).mkv" </dev/null
fi
# tests/e2e_room/room.js: styled subtitles the room draws itself (libass): mp4-compatible streams in
# mkv (direct play in Chrome), an ASS track with a dialogue line and a positioned sign each second,
# and the font it names attached to the file (as anime releases do)
f="$DIR/media/WP Test D (2006).mkv"
if [ ! -s "$f" ]; then
  mkdir -p "$DIR/gen"
  {
    printf '[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\n'
    printf 'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BorderStyle, Outline, Alignment, MarginV\n'
    printf 'Style: Main,DejaVu Sans Mono,28,&H0000FFFF,&H00000000,1,2,2,20\n\n[Events]\nFormat: Layer, Start, End, Style, Text\n'
    for i in $(seq 0 59); do
      printf 'Dialogue: 0,0:00:%02d.00,0:00:%02d.99,Main,ass line %d\n' $i $i $i
      printf 'Dialogue: 0,0:00:%02d.00,0:00:%02d.99,Main,{\\pos(160,60)\\frz10}SIGN %d\n' $i $i $i
    done
  } > "$DIR/gen/d.ass"
  docker run --rm --platform "$NATIVE" -v "$DIR/media:/media" -v "$DIR/gen:/gen" --entrypoint /usr/lib/jellyfin-ffmpeg/ffmpeg "$IMAGE" \
    -nostdin -hide_banner -loglevel error -f lavfi -i "testsrc2=size=640x360:rate=25" \
    -f lavfi -i "sine=frequency=770:sample_rate=48000" -i /gen/d.ass -t 60 -map 0:v -map 1:a -map 2:s \
    -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 50 -c:a aac -b:a 96k -c:s ass -metadata:s:s:0 language=eng \
    -attach /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf -metadata:s:t:0 mimetype=application/x-truetype-font \
    "/media/WP Test D (2006).mkv" </dev/null
fi
# the room's shows (tests/e2e_room/room.js: an episode moving on, episodes downloading ahead): five 2-minute
# episodes in C's exact shape, so each copy is a conversion (AC3 alone was NOT enough: Chrome
# direct-played those as originals, 2026-10-16); its own library at /tv
mkdir -p "$DIR/tv/WP Show/Season 01"
for n in 1 2 3 4 5; do
  f="$DIR/tv/WP Show/Season 01/WP Show - S01E0$n.mkv"
  [ -s "$f" ] && continue
  docker run --rm --platform "$NATIVE" -v "$DIR/tv:/tv" -v "$DIR/gen:/gen" --entrypoint /usr/lib/jellyfin-ffmpeg/ffmpeg "$IMAGE" \
    -nostdin -hide_banner -loglevel error -f lavfi -i "testsrc2=size=640x360:rate=25" \
    -f lavfi -i "sine=frequency=$((300 + n * 100)):sample_rate=48000" -f lavfi -i "sine=frequency=330:sample_rate=48000" \
    -i /gen/c.srt -t 120 -map 0:v -map 1:a -map 2:a -map 3:s -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 50 \
    -c:a:0 ac3 -ac:a:0 6 -b:a:0 384k -c:a:1 aac -ac:a:1 2 -b:a:1 96k -c:s srt \
    -metadata:s:a:0 language=eng -metadata:s:a:0 title=Surround -metadata:s:a:1 language=jpn \
    -metadata:s:s:0 language=eng -disposition:a:0 default "/tv/WP Show/Season 01/WP Show - S01E0$n.mkv" </dev/null
done

docker rm -f wp-sptest >/dev/null 2>&1 || true
docker run -d --name wp-sptest --platform "$PLATFORM" -p 127.0.0.1:18096:8096 -e DOTNET_EnableHWIntrinsic=0 \
  -v wp-sptest-config:/config -v wp-sptest-cache:/cache -v "$DIR/media:/media:ro" -v "$DIR/tv:/tv:ro" "$IMAGE" >/dev/null </dev/null
# from here on a failure says what became of Jellyfin, not only which request got no answer
failed() {
  [ $? -ne 0 ] || return 0
  echo "setup failed; wp-sptest ($PLATFORM): $(docker inspect -f '{{.State.Status}}, exit code {{.State.ExitCode}}' wp-sptest). Its last lines:" >&2
  docker logs --tail 15 wp-sptest >&2
}
trap failed EXIT
# /health answers 200 before the server is done loading: wait for the public info instead
info=
for i in $(seq 1 120); do
  info=$(curl -s "$URL/System/Info/Public" || true)
  case "$info" in *StartupWizardCompleted*) break ;; esac
  [ "$(docker inspect -f '{{.State.Running}}' wp-sptest)" = true ] || break
  sleep 1
done
case "$info" in *StartupWizardCompleted*) ;; *) exit 1 ;; esac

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
j "$URL/Library/VirtualFolders" | grep -q '"Name":"Shows"' ||
  j -X POST "$URL/Library/VirtualFolders?name=Shows&collectionType=tvshows&refreshLibrary=true&paths=%2Ftv" \
    -d '{"LibraryOptions":{"EnableChapterImageExtraction":false,"ExtractChapterImagesDuringLibraryScan":false,
         "EnableTrickplayImageExtraction":false,"ExtractTrickplayImagesDuringLibraryScan":false,
         "TypeOptions":[{"Type":"Series","MetadataFetchers":[],"ImageFetchers":[]},
                        {"Type":"Season","MetadataFetchers":[],"ImageFetchers":[]},
                        {"Type":"Episode","MetadataFetchers":[],"ImageFetchers":[]}]}}'
# a library made by an earlier run doesn't see files added since without a scan
j -X POST "$URL/Library/Refresh" >/dev/null
n=0; e=0
for i in $(seq 1 120); do
  n=$(j "$URL/Items?Recursive=true&IncludeItemTypes=Movie" | python3 -c 'import json,sys; print(json.load(sys.stdin)["TotalRecordCount"])')
  e=$(j "$URL/Items?Recursive=true&IncludeItemTypes=Episode" | python3 -c 'import json,sys; print(json.load(sys.stdin)["TotalRecordCount"])')
  [ "$n" -ge 4 ] && [ "$e" -ge 5 ] && break
  sleep 1
done
echo "wp-sptest up on $URL with $n movies and $e episodes (accounts wp-alice, wp-bob)"
