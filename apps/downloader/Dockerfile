ARG WORKER_BASE=ghcr.io/astral-sh/uv:python3.12-bookworm-slim
FROM denoland/deno:bin-2.9.4 AS deno

FROM oven/bun:1.3.13 AS reference-player
WORKDIR /build
COPY packages/hyperframes/src packages/hyperframes/src
COPY packages/hyperframes/assets/*.json packages/hyperframes/assets/
COPY packages/hyperframes/scripts/style-examples/render-take.ts \
     packages/hyperframes/scripts/style-examples/review-pixels.ts packages/hyperframes/scripts/style-examples/
RUN bun build packages/hyperframes/scripts/style-examples/render-take.ts --target browser --outfile /reference-player.js

FROM node:24.23.0-bookworm-slim AS browser-runtime
WORKDIR /opt/browser-runtime
COPY apps/downloader/browser-runtime/package.json apps/downloader/browser-runtime/package-lock.json apps/downloader/browser-runtime/runtime-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund \
    && npm cache clean --force
RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends ca-certificates curl unzip \
    && chrome_url=$(node -p 'require("./runtime-lock.json").chrome.url') \
    && chrome_sha=$(node -p 'require("./runtime-lock.json").chrome.sha256') \
    && curl --fail --location --retry 0 "$chrome_url" -o /tmp/chrome.zip \
    && echo "$chrome_sha  /tmp/chrome.zip" | sha256sum --check - \
    && unzip -q /tmp/chrome.zip -d /opt/chrome \
    && rm -f /tmp/chrome.zip \
    && rm -rf /var/lib/apt/lists/*

FROM ${WORKER_BASE}

COPY --from=deno /deno /usr/local/bin/deno
COPY --from=browser-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=browser-runtime /opt/chrome /opt/chrome

RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates libegl1 libgles2 \
       libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libdbus-1-3 \
       libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 \
       libpango-1.0-0 libcairo2 fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && deno --version \
    && ffmpeg -version >/dev/null

WORKDIR /work/apps/downloader

COPY apps/downloader/pyproject.toml apps/downloader/uv.lock ./
RUN uv sync --locked --no-dev --no-cache

COPY apps/downloader/app ./app
COPY --from=reference-player /reference-player.js /opt/klipmatic/reference-player.js
ENV KLIPMATIC_REFERENCE_PLAYER=/opt/klipmatic/reference-player.js
COPY apps/downloader/scripts ./scripts
ARG SOURCE_REVISION=unknown
ENV SOURCE_REVISION=${SOURCE_REVISION}
COPY --from=browser-runtime /opt/browser-runtime/node_modules ./browser-runtime/node_modules
COPY apps/downloader/browser-runtime/*.mjs apps/downloader/browser-runtime/runtime-lock.json ./browser-runtime/
ENV BROWSER_EXECUTABLE=/opt/chrome/chrome-linux64/chrome
COPY packages/hyperframes/assets/fonts.json /work/packages/hyperframes/assets/fonts.json
COPY packages/hyperframes/assets/original-sounds.json /work/packages/hyperframes/assets/original-sounds.json
COPY packages/hyperframes/assets/kenney-sounds.json /work/packages/hyperframes/assets/kenney-sounds.json
COPY packages/hyperframes/assets/luna-profiles.json /work/packages/hyperframes/assets/luna-profiles.json
COPY packages/hyperframes/assets/graphic-accents.json /work/packages/hyperframes/assets/graphic-accents.json
COPY packages/hyperframes/assets/fonts /work/packages/hyperframes/assets/fonts
COPY packages/hyperframes/assets/generation-references /work/packages/hyperframes/assets/generation-references
RUN uv run --no-sync python -c "from app.face_focus import _create_detector; _create_detector().close()"
ENV LOCAL_WHISPER_FALLBACK_PATH=/opt/klipmatic/whisper-tiny
RUN uv run --no-sync python -c "import os; from app.providers.local_transcription import provision_fallback_model; provision_fallback_model(os.environ['LOCAL_WHISPER_FALLBACK_PATH'])"

CMD ["uv", "run", "--no-sync", "python", "-m", "app.worker"]
