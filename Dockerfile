FROM python:3.13-slim
WORKDIR /app
# ffmpeg: party copies' live audio (/copies/audio, another track of the original beside a copy);
# without it the server just doesn't offer that (config.json liveAudio false)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY config.py emotes.py profiles.py calltel.py watchparty_server.py ./
COPY web ./web
# Pre-compressed copies of what the Jellyfin page loads: aiohttp's FileResponse serves the .gz
# sibling to any browser that accepts gzip (~70% smaller: chat-overlay.js 140 KB -> 40 KB).
# Built here, so they can never go stale against the originals.
RUN cd web && gzip -k -9 -n chat-overlay.js chat-overlay.css stall-telemetry.js dash-live.js abr-lite.js \
      call.js local-copy.js rnnoise-worklet.js rnnoise.wasm rnnoise_simd.wasm livekit-client.umd.js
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
