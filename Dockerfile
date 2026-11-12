# ffmpeg for party copies' live audio, built to just what audio_cmd() runs: the original over http
# from Jellyfin, the library's containers and audio codecs in, AAC stereo out as ADTS; and for the
# party room's subtitle sync (subsync.py): one track out as 16 kHz mono WAV, which ffsubsync reads
# back as raw s16le. Debian's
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
      --enable-encoder=aac,pcm_s16le --enable-muxer=adts,wav,pcm_s16le --enable-filter=aresample,aformat,anull,atrim \
    && make -j"$(nproc)" ffmpeg
# the live command's shape on a 5.1 wav (seek, downmix, aac, adts): a build that can't run it fails here
RUN python3 -c "import wave; w = wave.open('t.wav', 'wb'); w.setnchannels(6); w.setsampwidth(2); w.setframerate(48000); w.writeframes(bytes(12 * 48000 * 3))" \
    && ./ffmpeg -nostdin -hide_banner -loglevel error -readrate 1.25 -readrate_initial_burst 10 -ss 1 -i t.wav \
         -map 0:a:0 -vn -ac 2 -c:a aac -b:a 160k -f adts t.aac \
    && test -s t.aac && ./ffmpeg -hide_banner -h full | grep -q readrate_initial_burst \
    && ./ffmpeg -nostdin -hide_banner -loglevel error -t 5 -i t.wav -map 0:a:0 -vn -ac 1 -ar 16000 -c:a pcm_s16le -f wav t16.wav \
    && ./ffmpeg -nostdin -loglevel fatal -i t16.wav -f s16le -ac 1 -acodec pcm_s16le -af aresample=async=1 -ar 48000 - | wc -c | grep -qv '^0$'

# Pre-compressed copies of what the pages load: aiohttp's FileResponse serves the .br sibling to a
# browser that accepts Brotli, else the .gz one (chat-overlay.js 140 KB -> 40 KB gzip, ~18% less again
# as Brotli; the subtitle wasm 943 KB -> 733 KB). Built from the files in this image, so they can never
# go stale against the originals; both keep the original's mtime, which the ETag is made from.
FROM python:3.13-slim AS compressed
RUN apt-get update && apt-get install -y --no-install-recommends brotli && rm -rf /var/lib/apt/lists/*
WORKDIR /web
COPY web ./
RUN gzip -k -9 -n chat-overlay.js overlay-call.js overlay-stickers.js chat-overlay.css \
      stall-telemetry.js dash-live.js abr-lite.js \
      call.js call-sfu.js call-photos.js local-copy.js local-copy-dialog.js local-copy-roll.js rnnoise-worklet.js rnnoise.wasm rnnoise_simd.wasm \
      livekit-client.umd.js \
      room.html room.js room-sync.js room-shows.js room-home.js room-player.js room-info.js room.css hls.min.js \
      subtitles-octopus.js subtitles-octopus-worker.js \
      subtitles-octopus-worker.wasm libpgs.js libpgs.worker.js \
    && for f in *.gz; do brotli -k -q 11 "${f%.gz}"; done \
    && mkdir /out && mv *.gz *.br /out/

FROM python:3.13-slim
WORKDIR /app
# ffmpeg: party copies' live audio (/copies/audio, another track of the original beside a copy);
# without it the server just doesn't offer that (config.json liveAudio false)
COPY --from=ffmpeg /build/ffmpeg /usr/local/bin/ffmpeg
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# ffsubsync for the party room's subtitle sync (subsync.py runs its command as a subprocess, never imports it;
# the tests don't need it). Pinned to the set measured with it; all wheels or pure Python, no compiler.
# --no-deps: ffsubsync asks for rich (+ pygments, markdown-it-py, mdurl: ~13 MB) but only tries it for a
# coloured log, and chardet / charset_normalizer (~7 MB) only when faust-cchardet is missing; a sync was
# checked to give the same answer without them (2026-11-12). Every package it does import is listed.
RUN pip install --no-cache-dir --no-deps ffsubsync==0.5.1 numpy==2.5.4 webrtcvad-wheels==2.0.14.post1 auditok==0.1.5 \
      pysubs2==1.9.1 srt==3.5.3 ffmpeg-python==0.2.0 faust-cchardet==3.2.0 \
      tqdm==4.70.1 typing_extensions==4.16.0 future==1.0.0 \
    && ffsubsync --version
# every top-level module: a new one can't be left out of the image (tests/test_manifest.py)
COPY *.py ./
COPY web ./web
COPY --from=compressed /out/ ./web/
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
