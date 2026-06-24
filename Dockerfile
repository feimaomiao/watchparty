FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY config.py watchparty_server.py ./
COPY web ./web
ENV WATCHPARTY_HOST=0.0.0.0 \
    WATCHPARTY_PORT=8770 \
    WATCHPARTY_CONFIG=/config/config.json
EXPOSE 8770
VOLUME ["/config"]
CMD ["python", "watchparty_server.py"]
