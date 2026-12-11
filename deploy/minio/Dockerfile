ARG GO_IMAGE=golang:1.24-bookworm@sha256:1a6d4452c65dea36aac2e2d606b01b4a029ec90cc1ae53890540ce6173ea77ac

FROM ${GO_IMAGE} AS server-build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOMAXPROCS=2 GOBIN=/out
# MinIO RELEASE.2025-10-15T17-29-55Z (official source-only release).
ARG MINIO_COMMIT=9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a
RUN go install -p=2 -ldflags='-s -w' github.com/minio/minio@${MINIO_COMMIT} \
    && cp "$(go list -m -f '{{.Dir}}' github.com/minio/minio@${MINIO_COMMIT})/LICENSE" /out/LICENSE \
    && go clean -cache -modcache

FROM ${GO_IMAGE} AS client-build
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOMAXPROCS=2 GOBIN=/out
# MinIO Client RELEASE.2025-08-13T08-35-41Z.
ARG MC_COMMIT=7394ce0dd2a80935aded936b09fa12cbb3cb8096
RUN go install -p=2 -ldflags='-s -w' github.com/minio/mc@${MC_COMMIT} \
    && cp "$(go list -m -f '{{.Dir}}' github.com/minio/mc@${MC_COMMIT})/LICENSE" /out/LICENSE \
    && go clean -cache -modcache

FROM debian:bookworm-slim AS runtime
RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

FROM runtime AS server
COPY --from=server-build /out/minio /usr/local/bin/minio
COPY --from=server-build /out/LICENSE /usr/share/licenses/minio/LICENSE
LABEL org.opencontainers.image.source="https://github.com/minio/minio" \
      org.opencontainers.image.revision="9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a"
WORKDIR /data
ENTRYPOINT ["/usr/local/bin/minio"]

FROM runtime AS client
COPY --from=client-build /out/mc /usr/local/bin/mc
COPY --from=client-build /out/LICENSE /usr/share/licenses/mc/LICENSE
LABEL org.opencontainers.image.source="https://github.com/minio/mc" \
      org.opencontainers.image.revision="7394ce0dd2a80935aded936b09fa12cbb3cb8096"
ENTRYPOINT ["/usr/local/bin/mc"]
