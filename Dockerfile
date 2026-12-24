# ffmpeg for the party room's subtitle sync (watchparty/media/subsync.py), built to just what it runs:
# the original over http from Jellyfin, the library's containers and audio codecs in, one track out
# as 16 kHz mono WAV, which ffsubsync reads back as raw s16le. Debian's
# ffmpeg package links 212 libraries (LLVM alone 118 MB): image 580 MB with it, ~175 MB with this.
# A container or audio codec not listed here = that file's sync fails (the room offers none).
# 7.1.5 = the version this was measured on; the tarball's signature (FFmpeg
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
      --enable-encoder=pcm_s16le --enable-muxer=wav,pcm_s16le --enable-filter=aresample,aformat,anull,atrim \
    && make -j"$(nproc)" ffmpeg
# the sync's two commands on a 5.1 wav (downmix to 16 kHz mono, read back as s16le): a build that can't
# run them fails here
RUN python3 -c "import wave; w = wave.open('t.wav', 'wb'); w.setnchannels(6); w.setsampwidth(2); w.setframerate(48000); w.writeframes(bytes(12 * 48000 * 3))" \
    && ./ffmpeg -nostdin -hide_banner -loglevel error -t 5 -i t.wav -map 0:a:0 -vn -ac 1 -ar 16000 -c:a pcm_s16le -f wav t16.wav \
    && ./ffmpeg -nostdin -loglevel fatal -i t16.wav -f s16le -ac 1 -acodec pcm_s16le -af aresample=async=1 -ar 48000 - | wc -c | grep -qv '^0$'

# web/dist/, everything that is served, out of web/ (build-web.js). It is the same for every platform, so it is
# built on the builder's own and never emulated. Only package.json's `dependencies`: the tests' tools stay out.
FROM --platform=$BUILDPLATFORM node:22-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY build-web.js tsconfig.json ./
COPY web ./web
RUN node build-web.js

# Pre-compressed copies of what the pages load: aiohttp's FileResponse serves the .br sibling to a
# browser that accepts Brotli, else the .gz one (chat-overlay.js 140 KB -> 40 KB gzip, ~18% less again
# as Brotli; the subtitle wasm 943 KB -> 733 KB). Built from the files in this image, so they can never
# go stale against the originals; both keep the original's mtime, which the ETag is made from.
# web/dist/ holds only what is served and its notices (tests/server/test_manifest.py), so every script,
# stylesheet, page and wasm in it is taken; fonts are compressed already and the NOTICE files are small.
FROM python:3.13-slim AS compressed
RUN apt-get update && apt-get install -y --no-install-recommends brotli && rm -rf /var/lib/apt/lists/*
# Pre-compress the large vendored bundles in their own cached layer so routine JS/CSS edits don't
# re-run brotli -q 11 on multi-megabyte wasm/js files.
COPY web/*.wasm web/hls.min.js web/subtitles-octopus*.js web/libpgs*.js web/rnnoise-worklet.js /vendor/
RUN cd /vendor && printf '%s\0' * | xargs -0 -n 1 -P "$(nproc)" brotli -k -q 11 \
    && mkdir /out && mv *.br /out/
WORKDIR /web
COPY --from=web /src/web/dist ./
RUN gzip -k -9 -n *.js *.css *.html *.wasm \
    && for f in *.gz; do b="${f%.gz}"; [ -f "/out/$b.br" ] || printf '%s\0' "$b"; done \
       | xargs -0 -r -n 1 -P "$(nproc)" brotli -k -q 11 \
    && mv *.gz /out/ && find . -maxdepth 1 -name '*.br' -exec mv -t /out/ {} +

FROM python:3.13-slim
WORKDIR /app
# ffmpeg: the subtitle sync's (without it the room offers none: config.json subsync false)
COPY --from=ffmpeg /build/ffmpeg /usr/local/bin/ffmpeg
# The server's dependencies, exactly as uv.lock pins them, in /app/.venv (first on PATH), with the image's
# Python (no download). uv itself is only in this build step's mount, not in the image.
ENV UV_PROJECT_ENVIRONMENT=/app/.venv UV_PYTHON_DOWNLOADS=never UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy \
    PATH=/app/.venv/bin:$PATH
COPY pyproject.toml uv.lock ./
RUN --mount=from=ghcr.io/astral-sh/uv:0.12.17,source=/uv,target=/bin/uv \
    uv sync --frozen --no-dev --no-cache
# ffsubsync for the party room's subtitle sync (subsync.py runs its command as a subprocess, never imports it;
# the tests don't need it). Pinned to the set measured with it; all wheels or pure Python, no compiler.
# --no-deps: ffsubsync asks for rich (+ pygments, markdown-it-py, mdurl: ~13 MB) but only tries it for a
# coloured log, and chardet / charset_normalizer (~7 MB) only when faust-cchardet is missing; a sync was
# checked to give the same answer without them (2026-11-12). Every package it does import is listed.
RUN --mount=from=ghcr.io/astral-sh/uv:0.12.17,source=/uv,target=/bin/uv \
    uv pip install --python /app/.venv/bin/python --no-cache --no-deps ffsubsync==0.5.1 numpy==2.5.4 webrtcvad-wheels==2.0.14.post1 auditok==0.1.5 \
      pysubs2==1.9.1 srt==3.5.3 ffmpeg-python==0.2.0 faust-cchardet==3.2.0 \
      tqdm==4.70.1 typing_extensions==4.16.0 future==1.0.0 \
    && ffsubsync --version
# the whole package: a new module can't be left out of the image (tests/server/test_manifest.py)
COPY watchparty_server.py ./
COPY watchparty ./watchparty
COPY --from=web /src/web/dist ./web/dist
COPY --from=compressed /out/ ./web/dist/
RUN adduser --system --no-create-home --uid 1000 watchparty \
    && mkdir -p /config && chown watchparty /config
EXPOSE 8770
VOLUME ["/config"]
USER watchparty
# Where the state lives and where to listen are the command line's; every other setting is in
# /config/config.json, edited in /admin (no environment variable is read).
CMD ["python", "watchparty_server.py", "--config", "/config/config.json", "--host", "0.0.0.0", "--port", "8770"]
