FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY config.py emotes.py profiles.py calltel.py watchparty_server.py ./
COPY web ./web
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
