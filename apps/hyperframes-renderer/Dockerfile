FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install --ignore-scripts --no-audit --no-fund puppeteer-core@25.10.0 esbuild@0.21.5
RUN mkdir -p /vendor/fonts /tmp/hyperframes /tmp/player \
    && npm pack --ignore-scripts hyperframes@0.10.35 --pack-destination /tmp/hyperframes \
    && tar -xzf /tmp/hyperframes/hyperframes-0.10.35.tgz -C /tmp/hyperframes \
    && cp /tmp/hyperframes/package/dist/hyperframe.runtime.iife.js /vendor/hyperframes.js \
    && cp /tmp/hyperframes/package/dist/vendor/npm/gsap@3.14.2/dist/gsap.min.js /vendor/gsap.js \
    && cp /tmp/hyperframes/package/dist/skills/hyperframes/assets/frame-presets/code-editorial/fonts/* /vendor/fonts/ \
    && npm pack --ignore-scripts @hyperframes/player@0.10.35 --pack-destination /tmp/player \
    && tar -xzf /tmp/player/hyperframes-player-0.10.35.tgz -C /tmp/player \
    && cp /tmp/player/package/dist/hyperframes-player.global.js /vendor/player.js
COPY packages/hyperframes packages/hyperframes
COPY packages/shared/src/workerEvents.ts packages/shared/src/workerEvents.ts
COPY tsconfig.base.json tsconfig.base.json
COPY apps/hyperframes-renderer apps/hyperframes-renderer
RUN ./node_modules/.bin/esbuild apps/hyperframes-renderer/src/server.ts --bundle --platform=node --format=esm --outfile=dist/server.mjs --external:puppeteer-core

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium ffmpeg ca-certificates fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/dist /app/dist
COPY --from=build /vendor /app/vendor
COPY packages/hyperframes/assets/fonts /app/fonts
USER 65532:65532
ENV NODE_ENV=production PORT=9020 HYPERFRAMES_VENDOR_DIR=/app/vendor HYPERFRAMES_FONT_DIR=/app/fonts
EXPOSE 9020
CMD ["node", "dist/server.mjs"]
