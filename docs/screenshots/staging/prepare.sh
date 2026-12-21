#!/bin/bash
# Downloads what the README screenshots show and lays it out for Jellyfin, all under $WP_SHOTS_DIR
# (default ~/wp-shots). Safe to run again: whatever is already there is kept.
#   films   Sintel and Caminandes 1-3 (Blender open movies, CC BY; credited in the README)
#   photos  the three stock photos the call's cameras show (Unsplash and Pexels licences)
#   library Jellyfin's folders: our own NFO text, posters and backgrounds cut from film frames (no
#           online metadata and no logos), Sintel's English subtitles beside it
#   cams    each photo cropped to 16:9 as a y4m file Chrome plays as a fake camera, and a square
#           avatar for each person's profile
# Needs curl, ffmpeg and about 1 GB of disk.
set -eu
W=${WP_SHOTS_DIR:-$HOME/wp-shots}
SRC=$W/src
LIB=$W/jf
mkdir -p "$SRC" "$W/people"

get() { # get <file> <url>: resumes a cut-off download, and checks a video decodes
  local f=$SRC/$1
  if [ -s "$f.ok" ]; then return; fi
  echo "downloading $1"
  for _ in 1 2 3 4 5; do curl -sfL -C - -o "$f" "$2" && break || sleep 3; done
  case "$f" in *.mp4) ffmpeg -v error -i "$f" -map 0:v:0 -f null - </dev/null ;; esac
  date >"$f.ok"
}
BV=https://video.blender.org/download/web-videos
get sintel.mp4 "$BV/0eb052d0-fd51-43e6-aa33-ecdbf77a5d40-818.mp4"
get sintel_en.srt https://durian.blender.org/wp-content/content/subtitles/sintel_en.srt
get cam1.mp4 https://archive.org/download/Caminandes1LlamaDrama/01_llama_drama_1080p.mp4
get cam2.mp4 "$BV/fb70d459-48d2-4db5-adba-813c84f9200a-1080.mp4"
get cam3.mp4 "$BV/23f3ef79-15dc-44c5-aa45-cf92e78a4509-1080.mp4"
get june.jpg 'https://images.pexels.com/photos/4126695/pexels-photo-4126695.jpeg?auto=compress&w=1600'
get theo.jpg 'https://unsplash.com/photos/rxv21vABFVU/download?w=1600'
get sam.jpg 'https://unsplash.com/photos/LSsFXnlAY5Y/download?w=1600'

ff() { ffmpeg -loglevel error -y "$@" </dev/null; }
grab() { ff -ss "$2" -i "$1" -frames:v 1 -q:v 2 ${4:+-vf "$4"} "$3"; } # grab <video> <second> <jpg> [filter]

# the people: a 16:9 camera picture with no laptop in it, then an avatar from it
cd "$W/people"
person() { # person <who> <16:9 crop of the 1600-wide photo, or null> <square crop of that tile>
  ff -i "$SRC/$1.jpg" -vf "$2,scale=1600:900" -q:v 3 "$1-tile.jpg"
  ff -i "$1-tile.jpg" -vf "$3,scale=256:256" -q:v 2 "$1-avatar.jpg"
  ff -loop 1 -i "$1-tile.jpg" -t 2 -r 15 -vf "scale=1280:720,format=yuv420p" -f yuv4mpegpipe "$1-cam.y4m"
}
person june "crop=1600:900:0:560" "crop=450:450:590:160"
person theo "crop=1300:731:230:20" "crop=400:400:430:20"
person sam "null" "crop=420:420:570:230"

# the library
mkdir -p "$LIB/media/Sintel (2010)" "$LIB/tv/Caminandes/Season 01"
cd "$LIB/media/Sintel (2010)"
ln -f "$SRC/sintel.mp4" "Sintel (2010).mp4"
cp "$SRC/sintel_en.srt" "Sintel (2010).en.srt"
grab "$SRC/sintel.mp4" 690 backdrop.jpg
grab "$SRC/sintel.mp4" 300 landscape.jpg
grab "$SRC/sintel.mp4" 345 poster.jpg "crop=546:818:700:0"
cat >movie.nfo <<'EOF'
<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<movie>
  <title>Sintel</title>
  <year>2010</year>
  <premiered>2010-09-27</premiered>
  <runtime>15</runtime>
  <genre>Fantasy</genre>
  <genre>Animation</genre>
  <plot>A young woman crosses snow, desert and old cities looking for the baby dragon she raised and lost.</plot>
  <lockdata>true</lockdata>
</movie>
EOF

cd "$LIB/tv/Caminandes"
grab "$SRC/cam2.mp4" 14 backdrop.jpg
grab "$SRC/cam2.mp4" 14 landscape.jpg
grab "$SRC/cam3.mp4" 40 poster.jpg "crop=720:1080:600:0"
cat >tvshow.nfo <<'EOF'
<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<tvshow>
  <title>Caminandes</title>
  <year>2013</year>
  <premiered>2013-01-01</premiered>
  <genre>Animation</genre>
  <genre>Comedy</genre>
  <plot>Koro, a young llama in Patagonia, keeps trying to get to the other side of things.</plot>
  <lockdata>true</lockdata>
</tvshow>
EOF

cd "Season 01"
episode() { # episode <n> <title> <video> <thumbnail second> <aired> <plot>
  local b="Caminandes - S01E0$1 - $2"
  ln -f "$SRC/$3" "$b.mp4"
  grab "$SRC/$3" "$4" "$b-thumb.jpg"
  cat >"$b.nfo" <<EOF
<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<episodedetails>
  <title>$2</title>
  <season>1</season>
  <episode>$1</episode>
  <aired>$5</aired>
  <plot>$6</plot>
  <lockdata>true</lockdata>
</episodedetails>
EOF
}
episode 1 "Llama Drama" cam1.mp4 20 2013-01-01 "Koro wants to cross the road. The road has other ideas."
episode 2 "Gran Dillama" cam2.mp4 30 2013-11-22 "The grass is greener on the other side of the electric fence."
episode 3 "Llamigos" cam3.mp4 20 2016-01-29 "Winter in Patagonia, and Koro and Oti the penguin both want the last berry."
echo "ready in $W"
