#!/bin/sh
cd "$(dirname "$0")" &&
  ffmpeg -y -f lavfi -i color=black:s=16x16:r=1/5:d=60 -c:v libx264 -g 1 \
    -movflags frag_keyframe+empty_moov+default_base_moof black-60s.mp4
