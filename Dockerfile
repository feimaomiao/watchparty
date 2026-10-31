# ffmpeg for party copies' live audio, built to just what audio_cmd() runs: the original over http
# from Jellyfin, the library's containers and audio codecs in, AAC stereo out as ADTS. Debian's
# ffmpeg package links 212 libraries (LLVM alone 118 MB): image 580 MB with it, ~175 MB with this.
# A container or audio codec not listed here = that file's live track fails (the copy's own sound
# plays on). 7.1.5 = the version live audio was measured on; the tarball's signature (FFmpeg
# release key FCF986EA15E6E293A5644F10B4322F04D67658D8) was checked when this sha256 was pinned.
FROM python:3.13-slim AS ffmpeg
ARG FFMPEG_VERSION=7.1.5
ARG FFMPEG_SHA256=de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f
RUN apt-get update && apt-get install -y --no-install-recommends \
      gcc libc6-dev make nasm zlib1g-dev curl ca-certificates xz-utils && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN curl -fsSLo ffmpeg.tar.xz https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz \
    && echo "$FFMPEG_SHA256  ffmpeg.tar.xz" | sha256sum -c - \
    && tar -xJf ffmpeg.tar.xz --strip-components=1 && rm ffmpeg.tar.xz
RUN ./configure --disable-everything --disable-autodetect --enable-zlib --disable-doc --disable-debug \
      --disable-ffplay --disable-ffprobe --disable-avdevice --enable-static --disable-shared \
      --enable-network --enable-protocol=http,tcp,pipe,file \
      --enable-demuxer=matroska,mov,mpegts,mpegps,rm,avi,flac,ogg,wav \
      --enable-decoder=aac,aac_latm,ac3,eac3,dca,truehd,mlp,flac,opus,vorbis,mp3,mp3float,mp2,mp2float,cook,alac,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_f32le,pcm_f64le,pcm_u8,pcm_bluray,pcm_dvd \
      --enable-parser=aac,aac_latm,ac3,dca,mlp,flac,opus,vorbis,mpegaudio,h264,hevc,mpegvideo,av1 \
      --enable-encoder=aac --enable-muxer=adts --enable-filter=aresample,aformat,anull,atrim \
    && make -j"$(nproc)" ffmpeg
# the live command's shape on a 5.1 wav (seek, downmix, aac, adts): a build that can't run it fails here
RUN python3 -c "import wave; w = wave.open('t.wav', 'wb'); w.setnchannels(6); w.setsampwidth(2); w.setframerate(48000); w.writeframes(bytes(12 * 48000 * 3))" \
    && ./ffmpeg -nostdin -hide_banner -loglevel error -readrate 1.25 -readrate_initial_burst 10 -ss 1 -i t.wav \
         -map 0:a:0 -vn -ac 2 -c:a aac -b:a 160k -f adts t.aac \
    && test -s t.aac && ./ffmpeg -hide_banner -h full | grep -q readrate_initial_burst

FROM python:3.13-slim
WORKDIR /app
# ffmpeg: party copies' live audio (/copies/audio, another track of the original beside a copy);
# without it the server just doesn't offer that (config.json liveAudio false)
COPY --from=ffmpeg /build/ffmpeg /usr/local/bin/ffmpeg
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# every top-level module: a new one can't be left out of the image (tests/test_manifest.py)
COPY *.py ./
COPY web ./web
# Pre-compressed copies of what the Jellyfin page loads: aiohttp's FileResponse serves the .gz
# sibling to any browser that accepts gzip (~70% smaller: chat-overlay.js 140 KB -> 40 KB).
# Built here, so they can never go stale against the originals.
RUN cd web && gzip -k -9 -n chat-overlay.js overlay-call.js overlay-stickers.js chat-overlay.css \
      stall-telemetry.js dash-live.js abr-lite.js \
      call.js call-sfu.js call-photos.js local-copy.js local-copy-dialog.js rnnoise-worklet.js rnnoise.wasm rnnoise_simd.wasm \
      livekit-client.umd.js \
      room.html room.js room-sync.js room-shows.js room-home.js room-player.js room.css hls.min.js \
      subtitles-octopus.js subtitles-octopus-worker.js \
      subtitles-octopus-worker.wasm libpgs.js libpgs.worker.js
ENV WATCHPARTY_HOST=0.0.0.0 \
    WATCHPARTY_PORT=8770 \
    WATCHPARTY_CONFIG=/config/config.json \
    WATCHPARTY_PROFILES=/config/profiles.json
RUN adduser --system --no-create-home --uid 1000 watchparty \
    && mkdir -p /config && chown watchparty /config
EXPOSE 8770
VOLUME ["/config"]
USER watchparty
CMD ["python", "watchparty_server.py"]
