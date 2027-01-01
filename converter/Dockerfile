FROM oven/bun:1-slim AS bun-bin

FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-impress \
    libreoffice-l10n-ja \
    fonts-noto-cjk \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun

WORKDIR /app
COPY local_server.ts /app/local_server.ts

ENV HOST=0.0.0.0
ENV PORT=8787
ENV CONVERTER_ENGINE=soffice

EXPOSE 8787

CMD ["bun", "run", "/app/local_server.ts"]
