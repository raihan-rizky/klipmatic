# Coolify deployment

## Hyperframes

Production includes the generation worker, render coordinator and isolated renderer. The web service uses the public app origin for generation requests. `HYPERFRAMES_ENABLED=false` pauses new generations.

During rollout, configure the host Nginx listener using `deploy/hyperframes-9router-nginx.conf` and the gateway address of the application's Docker subnet. Put the 9Router client key and base URL in `/etc/klipmatic/hyperframes-9router.env` on the host with mode `0600`. Set the Coolify variable `HYPERFRAMES_9ROUTER_ENV_FILE` to that absolute path. Coolify filters external Compose env files, so Docker mounts this file read-only in the Python worker and `uv run` loads it at startup. An unset path selects `/dev/null` for this mount. Verify `cx/gpt-6-luna` through the private `/v1/models` endpoint from the worker. [9Router worker configuration](../docs/hyperframes.md#shared-9router-credential)

The production stack is `docker-compose.production.yml`. It contains the web app,
worker, PostgreSQL, Supabase Auth/PostgREST/Realtime, private media storage, and
YouTube download helpers. Database, media, and transcription models use persistent
Docker volumes. Sample-video fallback is disabled.

MinIO server and client images are built from pinned official source commits in
`deploy/minio/Dockerfile`. The old public `minio/minio:latest` and `minio/mc:latest`
images are unavailable. The build includes the upstream licenses and removes Go
compiler/module caches before saving each build layer. CI builds both targets
and runs the existing storage tests against the resulting server.

The Dahono HTTPS endpoints are:

| Service | URL | Target port |
| --- | --- | --- |
| Klipmatic, Supabase, and media uploads | https://klipmatic-199.abyte.my.id | 29906 |
| Coolify, live logs, and terminal | https://coolify-klipmatic-199.abyte.my.id | 29907 |

The original IP endpoints remain available:

| Service | URL |
| --- | --- |
| Klipmatic | http://143.20.199.50:29903 |
| Coolify | http://143.20.199.50:29900 |
| Media upload endpoint | http://143.20.199.50:29904 |
| Supabase gateway | http://143.20.199.50:29905 |

The VPS provider forwards ports 29900–29999. Coolify realtime and terminal use
29901 and 29902. Keep SSH inside the VPS on port 22 (public port 29922).
Use HTTPS for the browser editor and export APIs. Dahono terminates TLS and
forwards to the target ports above. The application's `edge` service routes
`/auth/v1`, `/rest/v1`, and `/realtime/v1` to Supabase and `/klipmatic/` to MinIO,
preserving the original Host and path for signed uploads. All other paths go to
the web application. Set all three public URL variables below to the Klipmatic
HTTPS origin.

Coolify's separate host Nginx listener is installed from `coolify-nginx.conf` as
`/etc/nginx/conf.d/klipmatic-coolify.conf`. It routes the dashboard, realtime
WebSocket, and terminal WebSocket through one HTTPS hostname. Validate with
`nginx -t` before reloading Nginx.
The `source` Compose project uses `docker-compose.custom.yml` for Coolify's
public websocket host and port: the Coolify HTTPS hostname on port 443. Reverb's
backend remains `127.0.0.1:6001`; the published VPS ports remain 29900–29902.

Set the interpolation variables in the application's Coolify environment settings.
`APP_URL`, `SUPABASE_PUBLIC_URL`, and `R2_PUBLIC_ENDPOINT` are the external URLs.
Generate unique values for `POSTGRES_PASSWORD`, `JWT_SECRET`, `MINIO_ACCESS_KEY`,
`MINIO_SECRET_KEY`, `REALTIME_DB_ENC_KEY` (16 characters),
`REALTIME_SECRET_KEY_BASE`, and `REALTIME_RELEASE_COOKIE`. `BYOK_MASTER_KEY` must
be 32 random bytes encoded as base64. Generate `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` as HS256 JWTs signed with `JWT_SECRET`, with the
`anon` and `service_role` roles respectively. Keep service credentials private.

`HTTP_PROXY` and `HTTPS_PROXY` carry the CLIProxy URL. `NO_PROXY` must include
all internal service names listed in the compose file. Proxy secrets belong in
Coolify environment settings and ignored local files, never in Git or build args.

The browser uses the public Supabase gateway. Server requests use
`SUPABASE_INTERNAL_URL=http://supabase-gateway`; both share the same session cookie.
Media uploads use the public signed URL, while server reads use the private MinIO
endpoint. This also works on hosts without NAT loopback.

Production requires login; the unsigned guest cookie is only enabled by
`ALLOW_GUEST_ACCESS=true` in the development environment.
Initial email/password signup confirms accounts immediately; SMTP is not configured.
Configure an SMTP provider and set `GOTRUE_MAILER_AUTOCONFIRM=false` when email
verification is required. Clipper highlight analysis prefers operator `LLM_*` values when configured. If those are empty, it tries the user's saved API key from Settings. If no usable user key exists, or the selected provider request fails, analysis falls back to the private 9Router GPT-6 Luna configuration described above (`HYPERFRAMES_9ROUTER_*`).

CI runs tests, type checking, the web build, and deployment-command regression
tests on pushes and pull requests. The separate **Klipmatic Coolify** workflow
starts after CI succeeds for a push to `main` in this repository. It builds eleven
production images on GitHub runners from `docker-compose.build.yml`, publishes
them to GHCR with the tested commit as their tag, and deploys that same commit
through Coolify on `pos-vps`. It waits for deployment
completion, then checks the public database health endpoint. Pull requests,
failed CI runs, and CI runs from other branches never deploy.

Deployment retries use **Actions → Klipmatic Coolify → Re-run failed jobs**.
The server rejects a tested commit if `main` has advanced, so retry the latest
eligible run. SSH credentials are written to a private temporary directory and
removed on both success and failure. Repository secrets `VPS_DEPLOY_KEY`,
`VPS_KNOWN_HOSTS`, and `SUPABASE_ANON_KEY`, and variables `VPS_HOST`, `VPS_PORT`, and
`APP_URL` are required. Only the public Supabase anon key and public URL enter
the web image. Runtime secrets and CLIProxy credentials never enter builds.
The SSH key only runs `/usr/local/bin/klipmatic-deploy`, installed from `trigger.py`.
Its private API configuration is `/root/.config/klipmatic-deploy.json` on the VPS.
It does not grant GitHub Actions an interactive shell.

The deploy command receives the tested SHA and a short-lived GitHub Actions
registry token over SSH stdin. It pulls the fixed application image names,
checks their revision labels, removes temporary registry credentials, and sets
Coolify's `IMAGE_TAG`. Production Compose contains image references only. The
trigger sets the custom build command to `true` and the custom start command to
`docker compose --project-name <application-uuid> -f docker-compose.production.yml -f deploy/docker-compose.coolify.yml up -d --no-build --pull never`.
Coolify adds its application bridge when it parses the primary file. The override reuses that bridge for the coordinator and gives the renderer only its internal network. Docker Compose 2.24.4 or newer supports the `!override` tag.
All dependency images are also pulled before deployment. This avoids retaining
compiler layers and build caches on the 25 GB VPS. Keep the trigger's service
and dependency lists in sync with production Compose when adding a service.

`build-production.sh` remains available for local image smoke builds and the CI
storage test. It reads `docker-compose.build.yml`; it is no longer run on the VPS.

The host retains its existing Nginx service. Coolify's automatic reverse proxy is
disabled because services publish their assigned NAT ports directly. Docker keeps
its existing firewall configuration; `klipmatic-docker-egress.service` provides
outbound NAT for the Coolify and application networks. Docker's host gateway is
explicitly set to `172.21.0.1` because the default bridge is disabled.

Before changing migrations or removing the application, back up its PostgreSQL
database, MinIO volume, and the private encryption/signing keys. Redeploying keeps
volumes; deleting volumes destroys that data. The migration container records each
SQL migration and applies it once in a transaction.
