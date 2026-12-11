FROM oven/bun:1.3.13 AS build
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/hyperframes-renderer/package.json apps/hyperframes-renderer/package.json
COPY apps/hyperframes-worker/package.json apps/hyperframes-worker/package.json
COPY apps/youtube-adapter/package.json apps/youtube-adapter/package.json
COPY packages packages
RUN bun install --production --frozen-lockfile --filter @klipmatic/hyperframes-worker --filter @klipmatic/hyperframes-renderer --network-concurrency 4
COPY apps/hyperframes-renderer/src apps/hyperframes-renderer/src
COPY apps/hyperframes-worker apps/hyperframes-worker
RUN bun build apps/hyperframes-worker/src/main.ts --target=node --outfile=dist/main.mjs
RUN mkdir /vendor && cp apps/hyperframes-renderer/node_modules/hyperframes/dist/hyperframe.runtime.iife.js /vendor/hyperframes.js \
    && cp apps/hyperframes-renderer/node_modules/hyperframes/dist/vendor/npm/gsap@3.14.2/dist/gsap.min.js /vendor/gsap.js \
    && cp apps/hyperframes-renderer/node_modules/@hyperframes/player/dist/hyperframes-player.global.js /vendor/player.js

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/dist /app/dist
COPY --from=build /vendor /app/vendor
COPY packages/hyperframes/assets/fonts /app/fonts
USER 65532:65532
ENV NODE_ENV=production HYPERFRAMES_VENDOR_DIR=/app/vendor HYPERFRAMES_FONT_DIR=/app/fonts
EXPOSE 9021
CMD ["node", "dist/main.mjs"]
