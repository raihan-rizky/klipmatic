ARG DEV_WEB_BASE_IMAGE=oven/bun:1.3.13

FROM oven/bun:1.3.13 AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/package.json
COPY apps/hyperframes-renderer/package.json apps/hyperframes-renderer/package.json
COPY apps/hyperframes-worker/package.json apps/hyperframes-worker/package.json
COPY apps/youtube-adapter/package.json apps/youtube-adapter/package.json
COPY packages packages
RUN bun install --frozen-lockfile
COPY . .
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL
ENV NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATABASE_URL=postgresql://postgres:postgres@localhost:5432/klipmatic
RUN bun run --cwd=apps/web build

# Share the installed release's layers and write only files that changed.
FROM ${DEV_WEB_BASE_IMAGE} AS dev-runtime
USER root
RUN --mount=type=bind,from=build,source=/app/apps/web,target=/dev-build,ro \
    test -f /app/apps/web/server.js \
    && apt-get update \
    && apt-get install -y --no-install-recommends rsync \
    && rsync -rlpogc --delete --chown=bun:bun \
      --exclude=/apps/web/.next/static/ --exclude=/apps/web/public/ \
      /dev-build/.next/standalone/ /app/ \
    && rsync -rlpogc --delete --chown=bun:bun /dev-build/.next/static/ /app/apps/web/.next/static/ \
    && rsync -rlpogc --delete --chown=bun:bun /dev-build/public/ /app/apps/web/public/ \
    && apt-get purge -y --auto-remove rsync \
    && rm -rf /var/lib/apt/lists/*
USER bun

FROM oven/bun:1.3.13 AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=bun:bun /app/apps/web/.next/standalone ./
COPY --from=build --chown=bun:bun /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=bun:bun /app/apps/web/public ./apps/web/public
USER bun
EXPOSE 3000
CMD ["bun", "apps/web/server.js"]
